package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeCmux answers on a socket like cmux does and notes what it was asked.
type fakeCmux struct {
	sync.Mutex
	calls []string
	tabs  []map[string]any
	fail  string // a method that reports an error
}

func startCmux(t *testing.T) *fakeCmux {
	dir, err := os.MkdirTemp("/tmp", "cc") // socket paths must be short
	if err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("unix", filepath.Join(dir, "s"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close(); os.RemoveAll(dir); quit() })
	t.Setenv("CMUX_SOCKET_PATH", filepath.Join(dir, "s"))
	f := &fakeCmux{}
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go f.serve(c)
		}
	}()
	return f
}

func (f *fakeCmux) serve(c net.Conn) {
	defer c.Close()
	for in := bufio.NewScanner(c); in.Scan(); {
		var q struct {
			ID     int
			Method string
			Params map[string]any
		}
		json.Unmarshal(in.Bytes(), &q)
		f.Lock()
		params, _ := json.Marshal(q.Params)
		if q.Method != "system.identify" && q.Method != "system.tree" {
			f.calls = append(f.calls, q.Method+" "+string(params))
		}
		var result any = map[string]any{}
		switch q.Method {
		case "system.identify":
			result = map[string]any{"focused": map[string]any{"workspace_id": "W1"}}
		case "system.tree":
			result = map[string]any{"windows": []any{map[string]any{"workspaces": []any{map[string]any{"id": "W1", "panes": []any{map[string]any{"surfaces": f.tabs}}}, map[string]any{"id": "W2"}}}}}
		case "browser.open_split":
			f.tabs = append(f.tabs, map[string]any{"id": "S" + fmt.Sprint(len(f.tabs)+1), "type": "browser", "url": strings.Replace(q.Params["url"].(string), "/open?", "/?", 1)})
			result = map[string]any{"surface_id": "S" + fmt.Sprint(len(f.tabs)), "source_surface_id": "S0"}
		}
		answer := map[string]any{"id": q.ID, "ok": q.Method != f.fail, "result": result, "error": map[string]any{"message": "no"}}
		f.Unlock()
		b, _ := json.Marshal(answer)
		c.Write(append(b, '\n'))
	}
}

// quit stops the helper and waits until it is gone.
func quit() {
	askHelper("/api/quit")
	for {
		c, err := net.Dial("tcp", host)
		if err != nil {
			return
		}
		c.Close()
		time.Sleep(5 * time.Millisecond)
	}
}

func (f *fakeCmux) take() string {
	f.Lock()
	defer f.Unlock()
	s := strings.Join(f.calls, "\n")
	f.calls = nil
	return s
}

func TestLauncher(t *testing.T) {
	f := startCmux(t)
	dir := t.TempDir()
	dir, _ = filepath.EvalSymlinks(dir)
	file := put(t, filepath.Join(dir, "a b.py"), "1\n2\n3\n")
	expect := func(what, arg string, want ...string) {
		t.Helper()
		if code := open(arg); code != 0 {
			t.Errorf("%s: exit code %d", what, code)
		}
		got := f.take()
		for _, w := range want {
			if !strings.Contains(got, w) {
				t.Errorf("%s: no %s in\n%s", what, w, got)
			}
		}
		if strings.Count(got, "\n") != len(strings.Fields(want[0]))-1 && !strings.Contains(what, "restored") {
			t.Errorf("%s: other calls too:\n%s", what, got)
		}
	}
	expect("a new file, with the helper down", file+":2:3", "browser.open_split", `"show_omnibar":false`, `"workspace_id":"W1"`, `"focus":true`, `line=2`, `col=3`, "path="+strings.ReplaceAll(strings.ReplaceAll(file, "/", "%2F"), " ", "+"))
	expect2 := func(what, arg string, want ...string) { // two calls
		t.Helper()
		open(arg)
		got := f.take()
		for _, w := range want {
			if !strings.Contains(got, w) {
				t.Errorf("%s: no %s in\n%s", what, w, got)
			}
		}
		if strings.Contains(got, "open_split") {
			t.Errorf("%s: opened another tab", what)
		}
	}
	expect2("the same file again", file+":3", "surface.focus", `"surface_id":"S1"`, "browser.eval", "dataset.go='3:1'")
	expect2("without a line", file, "surface.focus", "dataset.go='0:1'")
	link := filepath.Join(dir, "link.py")
	os.Symlink(file, link)
	expect2("through a link", link, "surface.focus", `"surface_id":"S1"`)

	quit()
	other := put(t, filepath.Join(dir, "with:12"), "a name that looks like a line number\n")
	open(other)
	if got := f.take(); !strings.Contains(got, "browser.reload") || !strings.Contains(got, "with%3A12") || strings.Contains(got, "line=") {
		t.Errorf("a restored tab and an odd name:\n%s", got)
	}

	for name, body := range map[string]string{"x.png": "\x89PNG\r\n\x00", "x.pdf": "%PDF-1.4", "latin.txt": "\xe9", "big.txt": strings.Repeat("y", maxBytes+1)} {
		expect(name, put(t, filepath.Join(dir, name), body), "file.open", name, `"focus":true`)
	}

	f.fail = "browser.open_split"
	third := put(t, filepath.Join(dir, "c.txt"), "x")
	if code := open(third); code != 0 {
		t.Errorf("a failure must not make cmux open another app: exit code %d", code)
	}
	if got := f.take(); !strings.Contains(got, "file.open") || !strings.Contains(got, "c.txt") {
		t.Errorf("no fallback to cmux's viewer:\n%s", got)
	}
	f.fail = ""
	if code := open(filepath.Join(dir, "missing.txt")); code == 0 {
		t.Error("a missing file should fail")
	}
}

func TestHelperIsReplacedAfterAnUpgrade(t *testing.T) {
	startCmux(t)
	file := put(t, filepath.Join(t.TempDir(), "a.txt"), "x")
	if started, err := ensureHelper(file, 0, 0); !started || err != nil {
		t.Fatal(started, err)
	}
	if started, err := ensureHelper(file, 0, 0); started || err != nil {
		t.Errorf("started twice: %v %v", started, err)
	}
	version = "newer"
	defer func() { version = "dev" }()
	// The test program is always "dev", so the new helper never gets the right version. It must have been tried.
	if _, err := ensureHelper(file, 0, 0); err == nil || !strings.Contains(err.Error(), "did not start") {
		t.Errorf("an old helper was kept: %v", err)
	}
}

func TestAnotherProgramOnThePort(t *testing.T) {
	f := startCmux(t)
	l, err := net.Listen("tcp", host)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() }) // runs before the one that waits for the port
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			c.Write([]byte("HTTP/1.1 404 Not Found\r\n\r\n"))
			c.Close()
		}
	}()
	file := put(t, filepath.Join(t.TempDir(), "a.txt"), "x")
	if code := open(file); code != 0 {
		t.Errorf("exit code %d", code)
	}
	if got := f.take(); !strings.Contains(got, "file.open") || strings.Contains(got, "open_split") {
		t.Errorf("calls:\n%s", got)
	}
}
