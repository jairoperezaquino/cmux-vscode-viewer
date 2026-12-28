package main

import (
	"encoding/json"
	"path/filepath"
	"reflect"
	"testing"
)

func TestGlobs(t *testing.T) {
	for _, c := range []struct {
		glob, file string
		want       bool
	}{
		{"*.py", "/r/a/x.py", true}, {"*.py", "/r/x.pyc", false}, {"**/ci/*.yml", "/r/a/ci/x.yml", true}, {"ci/*.yml", "/r/ci/x.yml", true},
		{"ci/*.yml", "/r/a/ci/x.yml", false}, {"*.{js,ts}", "/r/x.ts", true}, {"file[0-9].txt", "/r/file7.txt", true}, {"file[!0-9].txt", "/r/file7.txt", false},
		{"Dockerfile.*", "/r/dockerfile.dev", true}, {"a?.md", "/r/ab.md", true}, {"{x", "/r/{x", true}, {"n{1..3}.c", "/r/n2.c", true}, {"n{1..3}.c", "/r/n4.c", false},
	} {
		if got := matchFile(c.glob, c.file, "/r"); got != c.want {
			t.Errorf("%s on %s: %v", c.glob, c.file, got)
		}
	}
}

func TestLanguages(t *testing.T) {
	for name, want := range map[string]string{
		"a.py": "python", "x.d.ts": "typescript", "a.tsx": "typescriptreact", "Makefile": "makefile", "tsconfig.json": "jsonc", "package.json": "json", "a.yml": "yaml",
		".zshrc": "shellscript", "settings.json.bak": "jsonc", "data.json.orig": "json", ".env.local": "dotenv", "a.rs": "rust", "unknown.zzz": "plaintext", "q.sql": "sql", "a.toml": "toml", "x.tf": "terraform",
	} {
		if got := detectLanguage("/r/"+name, "/r", "", nil).ID; got != want {
			t.Errorf("%s is %s, not %s", name, got, want)
		}
	}
	if got := detectLanguage("/r/run", "/r", "#!/usr/bin/env python3\n", nil).ID; got != "python" {
		t.Errorf("first line: %s", got)
	}
	if got := detectLanguage("/r/a.zzz", "/r", "", map[string]string{"*.zzz": "ruby"}).ID; got != "ruby" {
		t.Errorf("files.associations: %s", got)
	}
}

// Every grammar must be there, and so must everything it refers to.
func TestGrammarsAreComplete(t *testing.T) {
	table := loadLanguages()
	for _, l := range table.Languages {
		if l.Scope == "" {
			continue
		}
		list, _ := grammarsFor(l.Scope, "")
		for _, g := range list {
			if b, err := data.ReadFile("third_party/grammars/" + g + ".json"); err != nil || !json.Valid(b) {
				t.Errorf("%s: grammar %s: %v", l.ID, g, err)
			}
		}
		if l.Config {
			if b, err := data.ReadFile("third_party/config/" + l.ID + ".json"); err != nil || !json.Valid(b) {
				t.Errorf("%s: configuration: %v", l.ID, err)
			}
		}
	}
	list, more := grammarsFor("text.html.markdown", "```py\nx\n```\n")
	if !reflect.DeepEqual(list, []string{"text.html.markdown", "source.python"}) || more["js"] != "source.js" {
		t.Errorf("markdown: %v, js is %q", list, more["js"])
	}
}

func TestSettingsOrder(t *testing.T) {
	l := language{ID: "python", Defaults: map[string]any{"editor.wordWrap": "on", "editor.rulers": 1}}
	got := mergeSettings(l,
		map[string]any{"editor.fontSize": 1, "editor.tabSize": 1, "editor.wordWrap": "off", "terminal.x": 1, "[python][ruby]": map[string]any{"editor.rulers": 2}, "[ruby]": map[string]any{"editor.fontSize": 9}},
		map[string]any{"editor.tabSize": 2, "[python]": map[string]any{"editor.minimap.enabled": false}},
		map[string]any{"editor.tabSize": 3})
	want := map[string]any{"editor.fontSize": 1, "editor.tabSize": 3, "editor.wordWrap": "on", "editor.rulers": 2, "editor.minimap.enabled": false}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v", got)
	}
}

func TestEditorConfig(t *testing.T) {
	dir := t.TempDir()
	put(t, filepath.Join(dir, ".editorconfig"), "root = true\n[*]\nindent_style = space\nindent_size = 2\nend_of_line = lf\ninsert_final_newline = true\n[*.go]\nindent_style = tab\n")
	put(t, filepath.Join(dir, "sub/.editorconfig"), "; nearer\n[{a,b}.py]\nindent_size = 4\ntrim_trailing_whitespace = true\nend_of_line = unset\n")
	base := map[string]any{"editor.insertSpaces": true, "editor.tabSize": 2, "editor.indentSize": "tabSize", "editor.detectIndentation": false, "files.eol": "\n", "cmuxCode.convertEol": true, "files.insertFinalNewline": true}
	check := func(file string, change map[string]any) {
		t.Helper()
		want := map[string]any{}
		for _, m := range []map[string]any{base, change} {
			for k, v := range m {
				want[k] = v
				if v == nil {
					delete(want, k)
				}
			}
		}
		if got := editorConfig(filepath.Join(dir, file)); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: got %v, want %v", file, got, want)
		}
	}
	check("x.py", nil)
	check("x.go", map[string]any{"editor.insertSpaces": false})
	check("sub/x.py", nil)
	check("sub/a.py", map[string]any{"editor.tabSize": 4, "files.trimTrailingWhitespace": true, "files.eol": nil, "cmuxCode.convertEol": nil})
}

func TestThemes(t *testing.T) {
	name := func(s map[string]any) (string, string) {
		dark, light := themesFor(s)
		var a, b struct {
			Type   string
			Colors map[string]string
		}
		json.Unmarshal(dark, &a)
		json.Unmarshal(light, &b)
		return a.Type + a.Colors["editor.background"], b.Type + b.Colors["editor.background"]
	}
	for _, c := range []struct {
		settings  map[string]any
		dark, alt string
	}{
		{nil, "dark#1F1F1F", ""},
		{map[string]any{"workbench.colorTheme": "Default Dark Modern"}, "dark#1F1F1F", ""},
		{map[string]any{"workbench.colorTheme": "Default Light Modern"}, "light#FFFFFF", ""},
		{map[string]any{"workbench.colorTheme": "Not Installed"}, "dark#1F1F1F", ""},
		{map[string]any{"workbench.colorTheme": "Monokai"}, "dark#272822", ""},
		{map[string]any{"window.autoDetectColorScheme": true, "workbench.preferredDarkColorTheme": "Monokai", "workbench.preferredLightColorTheme": "Solarized Light"}, "dark#272822", "light#FDF6E3"},
		{map[string]any{"workbench.colorCustomizations": map[string]any{"editor.background": "#010203"}}, "dark#010203", ""},
	} {
		if dark, alt := name(c.settings); dark != c.dark || alt != c.alt {
			t.Errorf("%v: %s and %q", c.settings, dark, alt)
		}
	}
	// a theme from an installed extension, with an include and VS Code's comments
	ext := filepath.Join(home, ".vscode/extensions/me.theme-1.0.0")
	put(t, filepath.Join(ext, "package.json"), `{"contributes":{"themes":[{"label":"My Theme","uiTheme":"vs-dark","path":"./t.json"}]}}`)
	put(t, filepath.Join(ext, "base.json"), `{"colors":{"editor.background":"#111111","editor.foreground":"#eeeeee"}}`)
	put(t, filepath.Join(ext, "t.json"), "{ // mine\n\"include\":\"./base.json\",\"colors\":{\"editor.foreground\":\"#dddddd\"},}")
	if dark, _ := name(map[string]any{"workbench.colorTheme": "My Theme"}); dark != "dark#111111" {
		t.Errorf("extension theme: %s", dark)
	}
}
