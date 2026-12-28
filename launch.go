package main

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

const maxBytes = 5_000_000

var location = regexp.MustCompile(`^(.*?):(\d+)(?::(\d+))?$`)

// open shows a file and returns the exit code. cmux hands a file to the system's default app (which
// may well be another editor) when its editor command fails, so once there is a file to show this
// always reports success and falls back to cmux's own viewer itself.
func open(arg string) int {
	path, line, col := arg, 0, 1
	if m := location.FindStringSubmatch(arg); m != nil {
		if _, err := os.Stat(arg); err != nil {
			path = m[1]
			line, _ = strconv.Atoi(m[2])
			if m[3] != "" {
				col, _ = strconv.Atoi(m[3])
			}
		}
	}
	path, err := filepath.Abs(path)
	if err == nil {
		path, err = filepath.EvalSymlinks(path)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "cmux-code:", err)
		return 1
	}
	info, err := os.Stat(path)
	if err == nil && info.IsDir() {
		exec.Command("/usr/bin/open", path).Run()
		return 0
	}
	cmux := dialCmux()
	if err == nil && info.Mode().IsRegular() && isText(path, info.Size()) {
		if err = openEditor(cmux, path, line, col); err == nil {
			return 0
		}
		fmt.Fprintln(os.Stderr, "cmux-code:", err)
		logLine(err.Error())
	}
	params := map[string]any{"path": path, "focus": !noFocus()}
	if ws := os.Getenv("CMUX_CODE_WORKSPACE"); ws != "" {
		params["workspace_id"] = ws
	}
	var tab struct {
		ID string `json:"surface_id"`
	}
	if err := cmux.do(call{"file.open", params, &tab}); err != nil {
		fmt.Fprintln(os.Stderr, "cmux-code:", err)
		logLine(err.Error())
	} else if noFocus() {
		fmt.Println(tab.ID)
	}
	return 0
}

// noFocus is for tests: open in the background and print the tab's id.
func noFocus() bool { return os.Getenv("CMUX_CODE_NO_FOCUS") != "" }

func logLine(s string) {
	if f, err := os.OpenFile(filepath.Join(stateDir, "launcher.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600); err == nil {
		if info, err := f.Stat(); err == nil && info.Size() > 100_000 {
			f.Truncate(0)
		}
		fmt.Fprintln(f, time.Now().Format(time.RFC3339), s)
		f.Close()
	}
}

func isText(path string, size int64) bool {
	if size > maxBytes {
		return false
	}
	data, err := os.ReadFile(path)
	return err == nil && textual(data)
}

func textual(data []byte) bool {
	return bytes.IndexByte(data, 0) < 0 && !bytes.HasPrefix(data, []byte("%PDF")) && utf8.Valid(data)
}

type tab struct {
	workspace, surface, path string
}

// editorTabs finds the open editor tabs in cmux's tree of windows, workspaces, panes and tabs.
func editorTabs(node any, workspace string, found *[]tab) {
	switch n := node.(type) {
	case []any:
		for _, v := range n {
			editorTabs(v, workspace, found)
		}
	case map[string]any:
		if u, _ := n["url"].(string); strings.HasPrefix(u, "http://"+host+"/") {
			if parsed, err := url.Parse(u); err == nil {
				id, _ := n["id"].(string)
				*found = append(*found, tab{workspace, id, parsed.Query().Get("path")})
			}
		}
		for k, v := range n {
			if k == "workspaces" {
				list, _ := v.([]any)
				for _, w := range list {
					if m, ok := w.(map[string]any); ok {
						id, _ := m["id"].(string)
						editorTabs(m, id, found)
					}
				}
			} else {
				editorTabs(v, workspace, found)
			}
		}
	}
}

func openEditor(cmux *cmuxConn, path string, line, col int) error {
	// Start or check the helper while cmux answers.
	type ready struct {
		started bool
		err     error
	}
	helper := make(chan ready, 1)
	go func() {
		started, err := ensureHelper(path, line, col)
		helper <- ready{started, err}
	}()

	var tree any
	var who struct {
		Focused struct {
			Workspace string `json:"workspace_id"`
		} `json:"focused"`
	}
	err := cmux.do(call{"system.identify", nil, &who}, call{"system.tree", map[string]any{"all_windows": true}, &tree})
	h := <-helper
	if h.err != nil {
		return h.err
	}
	if err != nil {
		return err
	}
	workspace := envOr("CMUX_CODE_WORKSPACE", who.Focused.Workspace)
	var tabs []tab
	editorTabs(tree, "", &tabs)
	if h.started { // tabs cmux restored while the helper was down
		for _, t := range tabs {
			cmux.do(call{"browser.reload", map[string]any{"surface_id": t.surface}, nil})
		}
	}
	for _, t := range tabs {
		if t.workspace != workspace || t.path != path {
			continue
		}
		if !noFocus() {
			if err := cmux.do(call{"surface.focus", map[string]any{"surface_id": t.surface, "workspace_id": workspace}, nil}); err != nil {
				return err
			}
		} else {
			fmt.Println(t.surface)
		}
		// The page's security policy forbids running code in it; it watches this attribute instead.
		cmux.do(call{"browser.eval", map[string]any{"surface_id": t.surface,
			"script": fmt.Sprintf("document.documentElement.dataset.go='%d:%d'", line, col)}, nil})
		return nil
	}
	q := url.Values{"t": {readToken()}, "path": {path}}
	if line > 0 {
		q.Set("line", strconv.Itoa(line))
		q.Set("col", strconv.Itoa(col))
	}
	var opened struct {
		ID string `json:"surface_id"`
	}
	err = cmux.do(call{"browser.open_split", map[string]any{"url": "http://" + host + "/open?" + q.Encode(),
		"workspace_id": workspace, "focus": !noFocus(), "show_omnibar": false}, &opened})
	if err == nil && noFocus() {
		fmt.Println(opened.ID)
	}
	return err
}

func tokenPath() string { return filepath.Join(stateDir, "token") }

func readToken() string {
	b, _ := os.ReadFile(tokenPath())
	return strings.TrimSpace(string(b))
}

func ensureToken() error {
	if readToken() != "" {
		return nil
	}
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return err
	}
	b := make([]byte, 24)
	rand.Read(b)
	f, err := os.OpenFile(tokenPath(), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		if readToken() != "" { // another launcher was faster
			return nil
		}
		return err
	}
	defer f.Close()
	_, err = f.WriteString(hex.EncodeToString(b))
	return err
}

// askHelper sends one request to the helper. Plain HTTP by hand: it saves a few ms over net/http here.
func askHelper(target string) (string, error) {
	c, err := net.DialTimeout("tcp", host, 300*time.Millisecond)
	if err != nil {
		return "", err
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(2 * time.Second))
	fmt.Fprintf(c, "GET %s HTTP/1.0\r\nHost: %s\r\nX-Cmux-Code: 1\r\nCookie: cmuxcode=%s\r\n\r\n", target, host, readToken())
	out, err := io.ReadAll(c)
	if err != nil {
		return "", err
	}
	head, body, _ := strings.Cut(string(out), "\r\n\r\n")
	if !strings.Contains(strings.SplitN(head, "\r\n", 2)[0], " 200 ") {
		return "", errors.New("another program is using port " + strconv.Itoa(port))
	}
	return body, nil
}

// ensureHelper makes sure the helper of this version runs, and tells it what is about to be opened.
// It returns true if it had to start it.
func ensureHelper(path string, line, col int) (bool, error) {
	hello := "/api/hello?" + url.Values{"path": {path}, "line": {strconv.Itoa(line)}, "col": {strconv.Itoa(col)}}.Encode()
	running, err := askHelper(hello)
	if err == nil && running == version {
		return false, nil
	}
	if err == nil { // left over from before an upgrade
		askHelper("/api/quit")
		for i := 0; i < 200; i++ {
			if c, err := net.DialTimeout("tcp", host, 100*time.Millisecond); err != nil {
				break
			} else {
				c.Close()
			}
			time.Sleep(5 * time.Millisecond)
		}
	} else if !errors.Is(err, syscall.ECONNREFUSED) {
		return false, err
	}
	if err := ensureToken(); err != nil {
		return false, err
	}
	exe, err := os.Executable()
	if err != nil {
		return false, err
	}
	log, err := os.OpenFile(filepath.Join(stateDir, "helper.log"), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return false, err
	}
	defer log.Close()
	cmd := exec.Command(exe, "serve")
	cmd.Stdout, cmd.Stderr, cmd.Dir = log, log, home
	cmd.Env = []string{"HOME=" + home, "PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"}
	for _, k := range []string{"CMUX_CODE_STATE", "CMUX_CODE_CONFIG", "CMUX_CODE_PORT", "TMPDIR", "LANG"} {
		if v := os.Getenv(k); v != "" {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return false, err
	}
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(time.Millisecond) {
		if v, err := askHelper(hello); err == nil && v == version {
			return true, nil
		}
	}
	return false, errors.New("the helper did not start, see " + log.Name())
}

func stopHelper() {
	if _, err := askHelper("/api/quit"); err != nil {
		fmt.Println("The helper is not running.")
		return
	}
	fmt.Println("Stopped the helper.")
}
