package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type client struct {
	t *testing.T
	h *helper
}

func newClient(t *testing.T) client {
	if err := ensureToken(); err != nil {
		t.Fatal(err)
	}
	token = readToken()
	return client{t, &helper{tags: map[string]tagEntry{}, pending: map[string]pendingJump{}}}
}

// send makes a request as the page would; change can spoil it.
func (c client) send(method, target, body string, change func(*http.Request)) *http.Response {
	r := httptest.NewRequest(method, "http://"+host+target, strings.NewReader(body))
	r.Header.Set("X-Cmux-Code", "1")
	r.AddCookie(&http.Cookie{Name: "cmuxcode", Value: token})
	if change != nil {
		change(r)
	}
	w := httptest.NewRecorder()
	c.h.ServeHTTP(w, r)
	return w.Result()
}

func text(r *http.Response) string { b, _ := io.ReadAll(r.Body); return string(b) }
func at(route, file string) string { return "/api/" + route + "?path=" + url.QueryEscape(file) }

func TestAccess(t *testing.T) {
	c := newClient(t)
	secret := put(t, filepath.Join(t.TempDir(), "secret.txt"), "secret")
	noCookie := func(r *http.Request) { r.Header.Del("Cookie") }
	for _, x := range []struct {
		name, method, target string
		change               func(*http.Request)
		want                 int
	}{
		{"the page's own request", "GET", at("file", secret), nil, 200},
		{"no cookie", "GET", at("file", secret), noCookie, 403},
		{"a wrong cookie", "GET", at("file", secret), func(r *http.Request) { r.Header.Set("Cookie", "cmuxcode=x") }, 403},
		{"no custom header", "GET", at("file", secret), func(r *http.Request) { r.Header.Del("X-Cmux-Code") }, 403},
		{"another host name", "GET", at("file", secret), func(r *http.Request) { r.Host = "evil.example:" + "47831" }, 403},
		{"localhost by name", "GET", at("file", secret), func(r *http.Request) { r.Host = strings.Replace(host, "127.0.0.1", "localhost", 1) }, 403},
		{"saving without the header", "PUT", at("file", secret), func(r *http.Request) { r.Header.Del("X-Cmux-Code") }, 403},
		{"opening with a wrong token", "GET", "/open?t=x&path=" + secret, noCookie, 403},
		{"opening without a token", "GET", "/open?path=" + secret, nil, 403},
		{"opening", "GET", "/open?t=" + token + "&path=" + secret, noCookie, 302},
		{"the page without a cookie", "GET", "/?path=" + secret, noCookie, 403},
		{"assets without a cookie", "GET", "/a/index.html", noCookie, 403},
		{"leaving the assets", "GET", "/a/../../../main.go", nil, 404},
		{"leaving the grammars", "GET", "/g/..%2flanguages.json", nil, 404},
		{"posting to the page", "POST", "/?path=" + secret, nil, 405},
		{"quitting without a cookie", "GET", "/api/quit", noCookie, 403},
	} {
		r := c.send(x.method, x.target, "", x.change)
		if body := text(r); r.StatusCode != x.want || x.want != 200 && strings.Contains(body, "secret") && x.want != 302 {
			t.Errorf("%s: %d %q", x.name, r.StatusCode, body)
		}
	}
	if content(t, secret) != "secret" {
		t.Error("the file was changed")
	}
	r := c.send("GET", "/open?t="+token+"&path="+secret, "", noCookie)
	cookie, where := r.Header.Get("Set-Cookie"), r.Header.Get("Location")
	if !strings.Contains(cookie, "HttpOnly") || !strings.Contains(cookie, "SameSite=Strict") || strings.Contains(where, token) || !strings.HasPrefix(where, "/?path=") {
		t.Errorf("cookie %q, to %q", cookie, where)
	}
	r = c.send("GET", "/?path="+secret, "", nil)
	policy := r.Header.Get("Content-Security-Policy")
	for _, bad := range []string{"unsafe-eval'", "script-src 'unsafe-inline'", "*", "http:", "https:"} {
		if strings.Contains(strings.ReplaceAll(policy, "'wasm-unsafe-eval'", ""), bad) {
			t.Errorf("policy allows %s: %s", bad, policy)
		}
	}
	if !strings.Contains(policy, "default-src 'none'") || !strings.Contains(policy, "frame-ancestors 'none'") {
		t.Errorf("policy: %s", policy)
	}
	if info, _ := os.Stat(tokenPath()); info.Mode().Perm() != 0o600 {
		t.Errorf("token file mode %v", info.Mode())
	}
}

func TestPageEscapesTheFile(t *testing.T) {
	c := newClient(t)
	nasty := "</script><script>alert(1)</script><!--\u2028"
	file := put(t, filepath.Join(t.TempDir(), "<b>&.html"), nasty)
	page := text(c.send("GET", "/?path="+url.QueryEscape(file), "", nil))
	if strings.Contains(page, "<script>alert") || strings.Contains(page, "<b>&") {
		t.Error("the page holds unescaped content")
	}
	_, rest, _ := strings.Cut(page, `<script type="application/json" id="boot">`)
	raw, _, _ := strings.Cut(rest, "</script>")
	var b boot
	if err := json.Unmarshal([]byte(raw), &b); err != nil || b.Text != nasty || b.Path != file || b.Lang.ID != "html" {
		t.Errorf("boot: %v %q", err, b.Text)
	}
}

func TestSaving(t *testing.T) {
	c := newClient(t)
	dir := t.TempDir()
	file := put(t, filepath.Join(dir, "real.txt"), "one\r\n")
	os.Chmod(file, 0o751)
	link := filepath.Join(dir, "link.txt")
	os.Symlink(file, link)
	before, _ := os.Stat(file)

	tag := text(c.send("GET", at("tag", link), "", nil))
	save := func(body, match string) (int, string) {
		r := c.send("PUT", at("file", link), body, func(r *http.Request) {
			if match != "" {
				r.Header.Set("If-Match", match)
			}
		})
		return r.StatusCode, text(r)
	}
	code, next := save("\ufefftwo, longer\r\n", tag)
	if code != 200 || content(t, file) != "\ufefftwo, longer\r\n" {
		t.Errorf("save: %d %s", code, next)
	}
	if code, _ = save("lost", tag); code != 409 || content(t, file) != "\ufefftwo, longer\r\n" {
		t.Errorf("a stale save: %d", code)
	}
	if code, _ = save("3", next); code != 200 || content(t, file) != "3" {
		t.Errorf("a shorter save: %d %q", code, content(t, file))
	}
	after, _ := os.Stat(file)
	if !os.SameFile(before, after) || after.Mode() != before.Mode() {
		t.Error("the file was replaced instead of written in place")
	}
	if info, _ := os.Lstat(link); info.Mode()&os.ModeSymlink == 0 {
		t.Error("the link was replaced")
	}
	os.Remove(file)
	if code, _ = save("x", next); code != 409 {
		t.Errorf("saving a deleted file: %d", code)
	}
	if code, _ = save("back", ""); code != 200 || content(t, file) != "back" {
		t.Errorf("saving it anyway: %d", code)
	}
	os.Chmod(file, 0o400)
	if code, body := save("no", ""); code == 200 || !strings.Contains(body, "permission denied") {
		t.Errorf("a read-only file: %d %s", code, body)
	}
	r := c.send("PUT", at("file", file), "half", func(r *http.Request) { r.ContentLength = 100 })
	if r.StatusCode != 400 {
		t.Errorf("an incomplete request: %d", r.StatusCode)
	}
}

func TestTagFollowsEveryChange(t *testing.T) {
	c := newClient(t)
	file := put(t, filepath.Join(t.TempDir(), "a.txt"), "aaaa")
	last := ""
	for _, s := range []string{"aaaa", "bbbb", "cccc", "dddd"} { // same size, one right after the other
		put(t, file, s)
		if tag := text(c.send("GET", at("tag", file), "", nil)); tag == last || tag != hash([]byte(s)) {
			t.Errorf("%s: stale tag", s)
		} else {
			last = tag
		}
	}
	old := time.Now().Add(-time.Hour)
	os.Chtimes(file, old, old)
	c.h.tag(file)
	if e := c.h.tags[file]; e.tag == "" {
		t.Error("an older file should be remembered, not read again every second")
	}
}

func TestNotText(t *testing.T) {
	c := newClient(t)
	dir := t.TempDir()
	for name, body := range map[string]string{"latin1.txt": "caf\xe9", "nul.txt": "a\x00b", "x.pdf": "%PDF-1.7", "big.txt": strings.Repeat("x", maxBytes+1)} {
		file := put(t, filepath.Join(dir, name), body)
		if r := c.send("GET", at("file", file), "", nil); r.StatusCode != 415 {
			t.Errorf("%s: %d", name, r.StatusCode)
		}
		if isText(file, int64(len(body))) {
			t.Errorf("%s should go to cmux's viewer", name)
		}
	}
	if r := c.send("GET", at("file", filepath.Join(dir, "none")), "", nil); r.StatusCode != 404 {
		t.Errorf("a missing file: %d", r.StatusCode)
	}
	if r := c.send("GET", at("file", dir), "", nil); r.StatusCode == 200 {
		t.Error("a folder was read")
	}
}

func TestSearchAndFiles(t *testing.T) {
	c := newClient(t)
	dir := t.TempDir()
	os.Mkdir(filepath.Join(dir, ".git"), 0o755) // not a real repository: the slower way of listing
	a := put(t, filepath.Join(dir, "src/a.txt"), "x\n\t😀 Foo.bar foo\nfoobar\n")
	put(t, filepath.Join(dir, "node_modules/b.txt"), "foo")
	put(t, filepath.Join(dir, "gen/c.txt"), "foo")
	put(t, filepath.Join(dir, ".vscode/settings.json"), `{"search.exclude": {"**/gen": true}}`)
	var files struct{ Files []string }
	json.Unmarshal([]byte(text(c.send("GET", at("files", a), "", nil))), &files)
	if strings.Join(files.Files, " ") != "src/a.txt" {
		t.Errorf("files: %v", files.Files)
	}
	for query, want := range map[string]string{"q=foo": "2:5 2:13 3:1", "q=foo&word=1": "2:5 2:13", "q=Foo&case=1": "2:5", "q=foo.bar": "2:5", "q=o{2}.b&regex=1": "2:6", "q=zzz": ""} {
		var out struct{ Matches []match }
		json.Unmarshal([]byte(text(c.send("GET", at("search", a)+"&"+strings.ReplaceAll(query, "{2}", "%7B2%7D"), "", nil))), &out)
		var got []string
		for _, m := range out.Matches {
			got = append(got, strings.Join([]string{itoa(m.Line), itoa(m.Col)}, ":"))
		}
		if strings.Join(got, " ") != want {
			t.Errorf("%s: %v, not %s", query, got, want)
		}
	}
	if r := c.send("GET", at("search", a)+"&q=(&regex=1", "", nil); r.StatusCode != 400 {
		t.Errorf("a broken expression: %d", r.StatusCode)
	}
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }
