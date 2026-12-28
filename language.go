package main

import (
	"encoding/json"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
)

// language is one entry of third_party/languages.json: what VS Code's extensions say about it.
type language struct {
	ID         string            `json:"id"`
	Name       string            `json:"name,omitempty"`
	Aliases    []string          `json:"aliases,omitempty"`
	Ext        []string          `json:"ext,omitempty"`
	Files      []string          `json:"files,omitempty"`
	Patterns   []string          `json:"patterns,omitempty"`
	FirstLine  string            `json:"firstLine,omitempty"`
	Scope      string            `json:"scope,omitempty"`
	Config     bool              `json:"config,omitempty"`
	TokenTypes map[string]string `json:"tokenTypes,omitempty"`
	Embedded   map[string]string `json:"embedded,omitempty"`
	Balanced   []string          `json:"balanced,omitempty"`
	Unbalanced []string          `json:"unbalanced,omitempty"`
	Defaults   map[string]any    `json:"defaults,omitempty"`
}

type languageTable struct {
	Languages []language `json:"languages"`
	Grammars  map[string]struct {
		Deps     []string `json:"deps"`
		InjectTo []string `json:"injectTo"`
	} `json:"grammars"`
	byID, byFile, byExt map[string]*language
	firstLines          []firstLine
}

type firstLine struct {
	re   *regexp.Regexp
	lang *language
}

var loadLanguages = sync.OnceValue(func() *languageTable {
	b, err := data.ReadFile("third_party/languages.json")
	if err != nil {
		panic(err)
	}
	t := &languageTable{byID: map[string]*language{}, byFile: map[string]*language{}, byExt: map[string]*language{}}
	if err := json.Unmarshal(b, t); err != nil {
		panic(err)
	}
	for i := range t.Languages {
		l := &t.Languages[i]
		t.byID[l.ID] = l
		for _, f := range l.Files {
			t.byFile[strings.ToLower(f)] = l
		}
		for _, e := range l.Ext {
			t.byExt[strings.ToLower(e)] = l
		}
		if l.FirstLine != "" {
			if re, err := regexp.Compile(l.FirstLine); err == nil {
				t.firstLines = append(t.firstLines, firstLine{re, l})
			}
		}
	}
	return t
})

var backup = regexp.MustCompile(`(?i)(\.\d{8}-\d{6})?\.(bak|orig|example|sample|dist|template|tmpl)$`)

func detectLanguage(file, root, text string, assoc map[string]string) language {
	t := loadLanguages()
	name := filepath.Base(file)
	find := func(name string) *language {
		// the user's files.associations: longest pattern first
		patterns := make([]string, 0, len(assoc))
		for p := range assoc {
			patterns = append(patterns, p)
		}
		sort.Slice(patterns, func(i, j int) bool { return len(patterns[i]) > len(patterns[j]) })
		for _, p := range patterns {
			if matchFile(p, filepath.Join(filepath.Dir(file), name), root) {
				if l := t.byID[assoc[p]]; l != nil {
					return l
				}
				return &language{ID: assoc[p]}
			}
		}
		lower := strings.ToLower(name)
		if l := t.byFile[lower]; l != nil {
			return l
		}
		for i := range t.Languages {
			for _, p := range t.Languages[i].Patterns {
				if matchFile(p, filepath.Join(filepath.Dir(file), name), root) {
					return &t.Languages[i]
				}
			}
		}
		for i := 0; i < len(lower); i++ { // longest extension first
			if lower[i] == '.' {
				if l := t.byExt[lower[i:]]; l != nil {
					return l
				}
			}
		}
		return nil
	}
	if l := find(name); l != nil {
		return *l
	}
	if short := backup.ReplaceAllString(name, ""); short != name && short != "" {
		if l := find(short); l != nil {
			return *l
		}
	}
	first, _, _ := strings.Cut(strings.TrimPrefix(text, "\ufeff"), "\n")
	if len(first) > 1000 {
		first = first[:1000]
	}
	for _, f := range t.firstLines {
		if f.re.MatchString(first) {
			return *f.lang
		}
	}
	return language{ID: "plaintext", Name: "Plain Text"}
}

// --- grammars

// Grammars that can hold many other languages. Loading them all would be slow, so only the ones the
// file seems to use are loaded.
const manyDeps = 6

var base = map[string][]string{ // what these always need
	"text.html.vue": {"text.html.basic", "text.html.derivative", "source.css", "source.js", "source.ts"},
	"source.svelte": {"text.html.basic", "text.html.derivative", "source.css", "source.js", "source.ts"},
	"source.astro":  {"text.html.basic", "source.css", "source.js", "source.ts", "source.tsx"},
	"source.mdx":    {"source.js", "source.tsx"},
	"source.ruby":   {},
}

var fence = regexp.MustCompile("(?m)^[ \t>]*(?:[-*+] |\\d+\\. )?[ \t]*(?:`{3,}|~{3,})[ \t]*[{.]*([\\w+#-]+)")

// grammarsFor returns the grammars to load for a file, the main one first, and the words that call
// for another one when they turn up later.
func grammarsFor(scope, text string) ([]string, map[string]string) {
	t := loadLanguages()
	if _, ok := t.Grammars[scope]; !ok {
		return []string{}, nil
	}
	out, seen, more := []string{scope}, map[string]bool{scope: true}, map[string]string{}
	add := func(s string) {
		if _, ok := t.Grammars[s]; ok && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	words := map[string]bool{}
	markdown := strings.HasPrefix(scope, "text.html.markdown")
	for i := 0; i < len(out); i++ {
		g := t.Grammars[out[i]]
		if len(g.Deps) <= manyDeps {
			for _, d := range g.Deps {
				add(d)
			}
			continue
		}
		for _, d := range base[out[i]] {
			add(d)
		}
		if i > 0 {
			continue // embedded in the file's own language: do not follow it further
		}
		if markdown {
			for _, m := range fence.FindAllStringSubmatch(text, -1) {
				words[strings.ToLower(m[1])] = true
			}
			if strings.HasPrefix(text, "---") {
				add("source.yaml")
			}
			if strings.Contains(text, "<") {
				add("text.html.derivative")
			}
		} else {
			for _, w := range strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
				return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '+' || r == '#')
			}) {
				words[w] = true
			}
		}
		for _, d := range g.Deps {
			for _, w := range wordsFor(t, d) {
				if words[w] {
					add(d)
				} else if markdown {
					more[w] = d
				}
			}
		}
	}
	return out, more
}

func wordsFor(t *languageTable, scope string) []string {
	var out []string
	for _, l := range t.Languages {
		if l.Scope != scope {
			continue
		}
		out = append(out, l.ID)
		for _, a := range l.Aliases {
			if !strings.Contains(a, " ") {
				out = append(out, strings.ToLower(a))
			}
		}
		for _, e := range l.Ext {
			if strings.Count(e, ".") == 1 {
				out = append(out, strings.ToLower(e[1:]))
			}
		}
	}
	return out
}

// injections adds the grammars that colour something inside another one: JSDoc tags in comments.
func injections(grammars []string, text string) ([]string, map[string][]string) {
	if !strings.Contains(text, "/**") {
		return grammars, nil
	}
	out := map[string][]string{}
	for name, g := range loadLanguages().Grammars {
		for _, to := range g.InjectTo {
			if len(grammars) > 0 && grammars[0] == to {
				out[to] = append(out[to], name)
				grammars = append(grammars, name)
			}
		}
	}
	return grammars, out
}
