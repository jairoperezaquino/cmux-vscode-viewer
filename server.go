package main

import (
	"bytes"
	"crypto/sha1"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed all:web/dist
var dist embed.FS

//go:embed third_party/languages.json third_party/grammars third_party/config third_party/themes
var data embed.FS

var token string

// helper is the local file server behind the editor page. It listens on 127.0.0.1 only. The first
// visit must carry the token from the state folder, which is swapped for a cookie. File requests
// also need a custom header, which other pages in the browser cannot send.
type helper struct {
	mu      sync.Mutex
	tags    map[string]tagEntry
	pending map[string]pendingJump
	locks   sync.Map // path -> *sync.Mutex, held while saving
}

type tagEntry struct {
	stamp string // modified time, size and inode
	tag   string // hash of the content
}

type pendingJump struct {
	line, col int
	at        time.Time
}

func serve() error {
	if err := ensureToken(); err != nil {
		return err
	}
	token = readToken()
	l, err := net.Listen("tcp", host)
	if err != nil {
		return err
	}
	h := &helper{tags: map[string]tagEntry{}, pending: map[string]pendingJump{}}
	go loadLanguages()
	return (&http.Server{Handler: h, ReadHeaderTimeout: 5 * time.Second}).Serve(l)
}

func same(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

func (h *helper) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	head := w.Header()
	head.Set("X-Content-Type-Options", "nosniff")
	head.Set("Cross-Origin-Resource-Policy", "same-origin")
	head.Set("Cache-Control", "no-store")
	q := r.URL.Query()
	forbidden := func() { http.Error(w, "forbidden", http.StatusForbidden) }
	if r.Host != host { // DNS rebinding
		forbidden()
		return
	}
	if r.URL.Path == "/open" && r.Method == "GET" {
		if !same(q.Get("t"), token) {
			forbidden()
			return
		}
		q.Del("t")
		head.Set("Set-Cookie", "cmuxcode="+token+"; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict")
		head.Set("Location", "/?"+q.Encode())
		w.WriteHeader(http.StatusFound)
		return
	}
	if c, err := r.Cookie("cmuxcode"); err != nil || !same(c.Value, token) {
		forbidden()
		return
	}
	if route, ok := strings.CutPrefix(r.URL.Path, "/api/"); ok {
		if r.Header.Get("X-Cmux-Code") != "1" {
			forbidden()
			return
		}
		h.api(w, r, route, q)
		return
	}
	if r.Method != "GET" {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	switch {
	case r.URL.Path == "/":
		h.page(w, q)
	case strings.HasPrefix(r.URL.Path, "/a/"):
		asset(w, dist, "web/dist/"+path.Clean(r.URL.Path[3:]))
	case strings.HasPrefix(r.URL.Path, "/g/"):
		asset(w, data, "third_party/grammars/"+path.Base(r.URL.Path))
	default:
		http.NotFound(w, r)
	}
}

var kinds = map[string]string{".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm",
	".json": "application/json", ".ttf": "font/ttf"}

// asset serves a file built into this program. The addresses change with the content or the version.
func asset(w http.ResponseWriter, from fs.FS, name string) {
	b, err := fs.ReadFile(from, name)
	if err != nil {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", kinds[path.Ext(name)])
	w.Header().Set("Cache-Control", "max-age=31536000, immutable")
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	w.Write(b)
}

func sendJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, err error, file string) {
	code, text := http.StatusInternalServerError, err.Error()
	var p *fs.PathError
	switch {
	case errors.Is(err, errNotText):
		code = http.StatusUnsupportedMediaType
	case errors.Is(err, fs.ErrNotExist):
		code, text = http.StatusNotFound, "This file does not exist: "+file
	case errors.As(err, &p):
		text = fmt.Sprintf("%s: %s", p.Err, file)
	}
	http.Error(w, text, code)
}

var errNotText = errors.New("This file is not UTF-8 text, or it is too large. Cmd+click it to open it in cmux's own viewer.")

func hash(b []byte) string {
	s := sha1.Sum(b)
	return hex.EncodeToString(s[:])
}

func stamp(info fs.FileInfo) string {
	ino := uint64(0)
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		ino = st.Ino
	}
	return fmt.Sprint(info.ModTime().UnixNano(), info.Size(), ino)
}

// read returns a text file and its tag.
func (h *helper) read(file string) ([]byte, string, error) {
	info, err := os.Stat(file)
	if err != nil {
		return nil, "", err
	}
	if !info.Mode().IsRegular() || info.Size() > maxBytes {
		return nil, "", errNotText
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return nil, "", err
	}
	if !textual(b) {
		return nil, "", errNotText
	}
	tag := hash(b)
	h.remember(file, info, tag)
	return b, tag, nil
}

func (h *helper) remember(file string, info fs.FileInfo, tag string) {
	// A file changed within the clock's resolution could change again without its stamp moving.
	if time.Since(info.ModTime()) < 50*time.Millisecond {
		return
	}
	h.mu.Lock()
	h.tags[file] = tagEntry{stamp(info), tag}
	h.mu.Unlock()
}

// tag hashes the file only when its modified time, size or inode moved.
func (h *helper) tag(file string) (string, error) {
	info, err := os.Stat(file)
	if err != nil {
		return "", err
	}
	h.mu.Lock()
	e := h.tags[file]
	h.mu.Unlock()
	if e.tag != "" && e.stamp == stamp(info) {
		return e.tag, nil
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return "", err
	}
	t := hash(b)
	h.remember(file, info, t)
	return t, nil
}

// write saves in place, so permissions, links and attributes stay. match is the tag of the version
// the edit started from; empty overwrites whatever is there.
func (h *helper) write(file string, body []byte, match string) (string, error) {
	m, _ := h.locks.LoadOrStore(file, &sync.Mutex{})
	m.(*sync.Mutex).Lock()
	defer m.(*sync.Mutex).Unlock()
	f, err := os.OpenFile(file, os.O_RDWR, 0)
	if errors.Is(err, fs.ErrNotExist) {
		if match != "" {
			return "", errConflict
		}
		f, err = os.OpenFile(file, os.O_RDWR|os.O_CREATE, 0o644)
	}
	if err != nil {
		return "", err
	}
	defer f.Close()
	if match != "" {
		now, err := io.ReadAll(f)
		if err != nil {
			return "", err
		}
		if hash(now) != match {
			return "", errConflict
		}
	}
	if _, err := f.WriteAt(body, 0); err != nil {
		return "", err
	}
	if err := f.Truncate(int64(len(body))); err != nil {
		return "", err
	}
	return hash(body), f.Sync()
}

var errConflict = errors.New("changed on disk")

func (h *helper) api(w http.ResponseWriter, r *http.Request, route string, q url.Values) {
	file := q.Get("path")
	switch r.Method + " " + route {
	case "GET hello":
		if line, _ := strconv.Atoi(q.Get("line")); line > 0 && file != "" {
			col, _ := strconv.Atoi(q.Get("col"))
			h.mu.Lock()
			h.pending[file] = pendingJump{line, col, time.Now()}
			h.mu.Unlock()
		}
		io.WriteString(w, version)
	case "GET quit":
		w.WriteHeader(http.StatusOK)
		go func() { time.Sleep(20 * time.Millisecond); os.Exit(0) }()
	case "GET tag":
		tag, err := h.tag(file)
		if err != nil {
			fail(w, err, file)
			return
		}
		io.WriteString(w, tag)
	case "GET file":
		b, tag, err := h.read(file)
		if err != nil {
			fail(w, err, file)
			return
		}
		sendJSON(w, map[string]string{"text": string(b), "tag": tag})
	case "GET boot":
		b, err := h.boot(file)
		if err != nil {
			fail(w, err, file)
			return
		}
		sendJSON(w, b)
	case "PUT file":
		body, err := io.ReadAll(r.Body)
		if err != nil || r.ContentLength >= 0 && int64(len(body)) != r.ContentLength {
			http.Error(w, "incomplete request", http.StatusBadRequest)
			return
		}
		tag, err := h.write(file, body, r.Header.Get("If-Match"))
		if errors.Is(err, errConflict) {
			http.Error(w, "changed on disk", http.StatusConflict)
			return
		}
		if err != nil {
			fail(w, err, file)
			return
		}
		io.WriteString(w, tag)
	case "GET files":
		root := repoRoot(file)
		sendJSON(w, map[string]any{"root": root, "files": listFiles(r.Context(), root)})
	case "GET search":
		search(w, r, q)
	case "GET base":
		b, ok := gitBase(r.Context(), file)
		if !ok {
			w.WriteHeader(http.StatusNoContent) // not in git
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Write(b)
	default:
		http.Error(w, "not found", http.StatusNotFound)
	}
}

// boot is everything the page needs to show a file, sent with the page itself.
type boot struct {
	Path     string              `json:"path"`
	Name     string              `json:"name"`
	Root     string              `json:"root"`
	Text     string              `json:"text"`
	Tag      string              `json:"tag"`
	Line     int                 `json:"line,omitempty"`
	Col      int                 `json:"col,omitempty"`
	Lang     language            `json:"lang"`
	Config   json.RawMessage     `json:"config,omitempty"`
	Grammars []string            `json:"grammars"`
	More     map[string]string   `json:"more,omitempty"` // word in the text -> grammar to add when it appears
	Inject   map[string][]string `json:"inject,omitempty"`
	Settings map[string]any      `json:"settings"`
	Keys     json.RawMessage     `json:"keys,omitempty"`
	Theme    json.RawMessage     `json:"theme"`
	Light    json.RawMessage     `json:"light,omitempty"` // when following the system's light or dark mode
	Version  string              `json:"version"`
}

func (h *helper) boot(file string) (*boot, error) {
	text, tag, err := h.read(file)
	if err != nil {
		return nil, err
	}
	b := &boot{Path: file, Name: filepath.Base(file), Root: repoRoot(file), Text: string(text), Tag: tag, Version: version}
	user := readUserSettings()
	workspace := workspaceSettings(b.Root)
	b.Lang = detectLanguage(file, b.Root, b.Text, associations(user.settings, workspace))
	b.Settings = mergeSettings(b.Lang, user.settings, workspace, editorConfig(file))
	b.Keys = user.keys
	b.Grammars, b.More = grammarsFor(b.Lang.Scope, b.Text)
	b.Grammars, b.Inject = injections(b.Grammars, b.Text)
	if b.Lang.Config {
		b.Config, _ = data.ReadFile("third_party/config/" + b.Lang.ID + ".json")
	}
	b.Theme, b.Light = themesFor(b.Settings)
	h.mu.Lock()
	if p, ok := h.pending[file]; ok {
		if time.Since(p.at) < 10*time.Second {
			b.Line, b.Col = p.line, p.col
		}
		delete(h.pending, file)
	}
	h.mu.Unlock()
	return b, nil
}

// Scripts come from this server only; nothing inline runs. Monaco sets styles from script.
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; " +
	"img-src 'self' data:; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

var shell = sync.OnceValue(func() (parts [2]string) {
	b, err := dist.ReadFile("web/dist/index.html")
	if err != nil {
		panic(err)
	}
	parts[0], parts[1], _ = strings.Cut(string(b), "<!--boot-->")
	return
})

func (h *helper) page(w http.ResponseWriter, q url.Values) {
	head := w.Header()
	head.Set("Content-Type", "text/html; charset=utf-8")
	head.Set("Content-Security-Policy", csp)
	file := q.Get("path")
	b, err := h.boot(file)
	var payload []byte
	var bg, fg = "#1f1f1f", "#cccccc"
	name := filepath.Base(file)
	if err != nil {
		var msg bytes.Buffer
		rec := recorder{&msg, http.Header{}, 0}
		fail(&rec, err, file)
		payload, _ = json.Marshal(map[string]string{"path": file, "name": name, "error": strings.TrimSpace(msg.String())})
	} else {
		if line, _ := strconv.Atoi(q.Get("line")); line > 0 && b.Line == 0 {
			b.Line = line
			b.Col, _ = strconv.Atoi(q.Get("col"))
		}
		payload, _ = json.Marshal(b)
		if b.Light == nil {
			bg, fg = themeBase(b.Theme)
		}
	}
	var out bytes.Buffer
	out.Grow(len(payload) + 4096)
	parts := shell()
	out.WriteString(strings.NewReplacer("{{title}}", escape(name), "{{bg}}", bg, "{{fg}}", fg).Replace(parts[0]))
	if b != nil {
		for _, g := range b.Grammars {
			fmt.Fprintf(&out, `<link rel="preload" as="fetch" href="/g/%s.json?%s">`, escape(g), version)
		}
	}
	out.WriteString(`<script type="application/json" id="boot">`)
	out.Write(payload) // json.Marshal escapes <, > and &
	out.WriteString(`</script>`)
	out.WriteString(parts[1])
	head.Set("Content-Length", strconv.Itoa(out.Len()))
	w.Write(out.Bytes())
}

func escape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;").Replace(s)
}

type recorder struct {
	*bytes.Buffer
	head http.Header
	code int
}

func (r *recorder) Header() http.Header { return r.head }
func (r *recorder) WriteHeader(c int)   { r.code = c }
