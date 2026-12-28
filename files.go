package main

import (
	"bytes"
	"context"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

// The real git, not Apple's /usr/bin stand-in, which first looks up where the developer tools are.
var gitPath = sync.OnceValue(func() string {
	for _, p := range []string{"/opt/homebrew/bin/git", "/usr/local/bin/git", "/Library/Developer/CommandLineTools/usr/bin/git",
		"/Applications/Xcode.app/Contents/Developer/usr/bin/git"} {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return ""
})

func git(ctx context.Context, dir string, args ...string) ([]byte, error) {
	if gitPath() == "" {
		return nil, exec.ErrNotFound
	}
	cmd := exec.CommandContext(ctx, gitPath(), append([]string{"-C", dir, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"}, args...)...) // a repository must not get to run its own commands
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=0", "GIT_TERMINAL_PROMPT=0")
	return cmd.Output()
}

// repoRoot is the repository a file is in, or else its folder.
func repoRoot(file string) string {
	for dir := filepath.Dir(file); dir != "/" && dir != "."; dir = filepath.Dir(dir) {
		if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
			return dir
		}
	}
	return filepath.Dir(file)
}

// gitBase is the staged version of a file, which is what VS Code's change markers compare with.
func gitBase(ctx context.Context, file string) ([]byte, bool) {
	b, err := git(ctx, filepath.Dir(file), "cat-file", "blob", ":./"+filepath.Base(file))
	return b, err == nil && len(b) <= maxBytes && textual(b)
}

const maxFiles = 100_000

// listFiles returns the paths below root, relative to it: what git does not ignore, or all of it
// outside a repository.
func listFiles(ctx context.Context, root string) []string {
	hidden := excluded(root)
	out := []string{}
	if b, err := git(ctx, root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"); err == nil {
		for _, f := range strings.Split(strings.TrimRight(string(b), "\x00"), "\x00") {
			if f != "" && !hidden(f) {
				out = append(out, f)
			}
			if len(out) == maxFiles {
				break
			}
		}
		return out
	}
	// Not in git. Stay out of the folders macOS asks permission for when the root is the home folder.
	private := map[string]bool{}
	if root == home || root == "/" || strings.HasPrefix(home, root+"/") {
		for _, d := range []string{"Library", "Documents", "Desktop", "Downloads", "Pictures", "Movies", "Music", "Public", "Applications"} {
			private[filepath.Join(home, d)] = true
		}
	}
	deadline := time.Now().Add(2 * time.Second)
	filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return fs.SkipDir
		}
		rel, _ := filepath.Rel(root, p)
		if d.IsDir() {
			name := d.Name()
			if p != root && (strings.HasPrefix(name, ".") || private[p] || hidden(rel)) {
				return fs.SkipDir
			}
			return nil
		}
		if d.Type().IsRegular() && !hidden(rel) {
			out = append(out, rel)
		}
		if len(out) == maxFiles || time.Now().After(deadline) || ctx.Err() != nil {
			return fs.SkipAll
		}
		return nil
	})
	return out
}

// excluded applies files.exclude and search.exclude, on top of VS Code's own defaults for them.
func excluded(root string) func(string) bool {
	on := map[string]bool{"**/.git": true, "**/.svn": true, "**/.hg": true, "**/.DS_Store": true, "**/node_modules": true, "**/bower_components": true, "**/*.code-search": true}
	for _, s := range []map[string]any{readUserSettings().settings, workspaceSettings(root)} {
		for _, key := range []string{"files.exclude", "search.exclude"} {
			m, _ := s[key].(map[string]any)
			for glob, v := range m {
				b, isBool := v.(bool)
				on[glob] = b || !isBool
			}
		}
	}
	var res []*regexp.Regexp
	for glob, yes := range on {
		if re := globRegexp(strings.TrimSuffix(glob, "/**")); yes && re != nil {
			res = append(res, re)
		}
	}
	return func(rel string) bool {
		for p := rel; p != "." && p != "/" && p != ""; p = filepath.Dir(p) {
			for _, re := range res {
				if re.MatchString(p) {
					return true
				}
			}
		}
		return false
	}
}

type match struct {
	File string `json:"file"`
	Line int    `json:"line"`
	Col  int    `json:"col"` // from 1, in UTF-16 units like everything in the editor
	Len  int    `json:"len"`
	Text string `json:"text"`
	At   int    `json:"at"` // where the match is in text
}

const maxMatches = 2000

func search(w http.ResponseWriter, r *http.Request, q url.Values) {
	pattern := q.Get("q")
	if q.Get("regex") != "1" {
		pattern = regexp.QuoteMeta(pattern)
	}
	if q.Get("word") == "1" {
		pattern = `\b(?:` + pattern + `)\b`
	}
	flags := "(?m)"
	if q.Get("case") != "1" {
		flags = "(?mi)"
	}
	re, err := regexp.Compile(flags + pattern)
	if err != nil || q.Get("q") == "" {
		http.Error(w, "Not a valid regular expression.", http.StatusBadRequest)
		return
	}
	root := repoRoot(q.Get("path"))
	files := listFiles(r.Context(), root)
	found := make([][]match, len(files))
	var next, total atomic.Int64
	var wg sync.WaitGroup
	for range runtime.NumCPU() {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for r.Context().Err() == nil && total.Load() < maxMatches {
				i := int(next.Add(1)) - 1
				if i >= len(files) {
					return
				}
				found[i] = searchFile(filepath.Join(root, files[i]), files[i], re)
				total.Add(int64(len(found[i])))
			}
		}()
	}
	wg.Wait()
	out := slices.Concat(found...)
	if len(out) > maxMatches {
		out = out[:maxMatches]
	}
	if out == nil {
		out = []match{}
	}
	sendJSON(w, map[string]any{"root": root, "matches": out, "more": total.Load() >= maxMatches})
}

func searchFile(file, rel string, re *regexp.Regexp) []match {
	info, err := os.Stat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxBytes {
		return nil
	}
	b, err := os.ReadFile(file)
	if err != nil || bytes.IndexByte(b[:min(len(b), 8000)], 0) >= 0 {
		return nil
	}
	var out []match
	line, counted := 1, 0
	for _, m := range re.FindAllIndex(b, maxMatches) {
		if m[0] == m[1] {
			continue
		}
		line += bytes.Count(b[counted:m[0]], []byte("\n"))
		counted = m[0]
		start := bytes.LastIndexByte(b[:m[0]], '\n') + 1
		end := len(b)
		if i := bytes.IndexByte(b[m[0]:], '\n'); i >= 0 {
			end = m[0] + i
		}
		stop := min(m[1], end)
		// show what is around the match, not the start of a very long line
		from := start + len(b[start:m[0]]) - len(bytes.TrimLeft(b[start:m[0]], " \t"))
		if m[0]-from > 60 {
			from = m[0] - 40
			for from < m[0] && !utf8.RuneStart(b[from]) {
				from++
			}
		}
		to := min(end, max(stop, from+200))
		for to < end && !utf8.RuneStart(b[to]) {
			to++
		}
		out = append(out, match{rel, line, utf16Len(b[start:m[0]]) + 1, utf16Len(b[m[0]:stop]),
			strings.TrimRight(string(b[from:to]), "\r"), utf16Len(b[from:m[0]])})
	}
	return out
}

func utf16Len(b []byte) int {
	n := 0
	for _, r := range string(b) {
		n++
		if r > 0xffff {
			n++
		}
	}
	return n
}
