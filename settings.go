package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// The apps whose settings can be followed, in the order they are looked for.
var apps = []struct{ flag, dir string }{{"code", "Code"}, {"cursor", "Cursor"}, {"insiders", "Code - Insiders"}, {"vscodium", "VSCodium"}, {"windsurf", "Windsurf"}}

type userSettings struct {
	settings map[string]any
	keys     json.RawMessage
}

func readSettingsFile(path string) map[string]any {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	m := map[string]any{}
	parseJSONC(b, &m)
	return m
}

// readUserSettings reads VS Code's or Cursor's user settings, then the editor's own on top.
func readUserSettings() userSettings {
	own := readSettingsFile(filepath.Join(confDir, "settings.json"))
	u := userSettings{settings: map[string]any{}}
	if dir := userDir(own); dir != "" {
		for k, v := range readSettingsFile(filepath.Join(dir, "settings.json")) {
			u.settings[k] = v
		}
		u.keys = readKeys(filepath.Join(dir, "keybindings.json"))
	}
	for k, v := range own {
		u.settings[k] = v
	}
	if k := readKeys(filepath.Join(confDir, "keybindings.json")); k != nil {
		var a, b []any
		json.Unmarshal(u.keys, &a)
		json.Unmarshal(k, &b)
		u.keys, _ = json.Marshal(append(a, b...))
	}
	return u
}

func userDir(own map[string]any) string {
	support := filepath.Join(home, "Library/Application Support")
	from, _ := own["cmuxCode.settingsFrom"].(string)
	if from == "none" {
		return ""
	}
	if strings.HasPrefix(from, "/") {
		return from
	}
	for _, a := range apps {
		dir := filepath.Join(support, a.dir, "User")
		if from == a.flag {
			return dir
		}
		if from == "" {
			if _, err := os.Stat(filepath.Join(dir, "settings.json")); err == nil {
				return dir
			}
		}
	}
	return ""
}

func readKeys(path string) json.RawMessage {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var list []any
	if parseJSONC(b, &list) != nil || len(list) == 0 {
		return nil
	}
	out, _ := json.Marshal(list)
	return out
}

// workspaceSettings is the nearest .vscode/settings.json, no higher than the repo's root.
func workspaceSettings(root string) map[string]any {
	return readSettingsFile(filepath.Join(root, ".vscode/settings.json"))
}

func associations(layers ...map[string]any) map[string]string {
	out := map[string]string{}
	for _, l := range layers {
		m, _ := l["files.associations"].(map[string]any)
		for glob, id := range m {
			if s, ok := id.(string); ok {
				out[glob] = s
			}
		}
	}
	return out
}

var wanted = regexp.MustCompile(`^(editor|files|search|scm)\.|^workbench\.(colorTheme|preferred\w+ColorTheme|colorCustomizations)$|^window\.autoDetect\w+$|^cmuxCode\.`)
var section = regexp.MustCompile(`\[([^\]]+)\]`)

// mergeSettings applies VS Code's order: a language's own settings win over general ones, the
// workspace wins over the user, and .editorconfig wins over both.
func mergeSettings(l language, user, workspace, editorconfig map[string]any) map[string]any {
	out := map[string]any{}
	put := func(m map[string]any) {
		for k, v := range m {
			if wanted.MatchString(k) {
				out[k] = v
			}
		}
	}
	forLanguage := func(m map[string]any) {
		for k, v := range m {
			if !strings.HasPrefix(k, "[") {
				continue
			}
			for _, s := range section.FindAllStringSubmatch(k, -1) {
				if s[1] == l.ID {
					block, _ := v.(map[string]any)
					put(block)
				}
			}
		}
	}
	put(user)
	put(workspace)
	put(l.Defaults)
	forLanguage(user)
	forLanguage(workspace)
	put(editorconfig)
	return out
}

// editorConfig reads the .editorconfig files that apply to a file, as VS Code settings.
func editorConfig(file string) map[string]any {
	props := map[string]string{}
	type found struct{ dir, text string }
	var files []found
	for dir := filepath.Dir(file); ; dir = filepath.Dir(dir) {
		if b, err := os.ReadFile(filepath.Join(dir, ".editorconfig")); err == nil {
			files = append(files, found{dir, string(b)})
			if rootLine.MatchString(strings.SplitN("\n"+string(b), "\n[", 2)[0]) {
				break
			}
		}
		if dir == "/" || dir == "." {
			break
		}
	}
	for i := len(files) - 1; i >= 0; i-- { // the nearest file has the last word
		rel, err := filepath.Rel(files[i].dir, file)
		if err != nil {
			continue
		}
		active := false
		for _, line := range strings.Split(files[i].text, "\n") {
			line = strings.TrimSpace(line)
			if line == "" || line[0] == '#' || line[0] == ';' {
				continue
			}
			if line[0] == '[' && strings.HasSuffix(line, "]") {
				glob := line[1 : len(line)-1]
				if strings.Contains(glob, "/") {
					glob = strings.TrimPrefix(glob, "/")
				} else {
					glob = "**/" + glob
				}
				re := globRegexp(glob)
				active = re != nil && re.MatchString(rel)
				continue
			}
			if k, v, ok := strings.Cut(line, "="); ok && active {
				props[strings.ToLower(strings.TrimSpace(k))] = strings.ToLower(strings.TrimSpace(v))
			}
		}
	}
	out := map[string]any{}
	switch props["indent_style"] {
	case "tab":
		out["editor.insertSpaces"] = false
	case "space":
		out["editor.insertSpaces"] = true
	}
	size, tab := props["indent_size"], props["tab_width"]
	if size == "tab" || size == "" {
		size = tab
	}
	if n, err := strconv.Atoi(size); err == nil && n > 0 {
		out["editor.tabSize"], out["editor.indentSize"] = n, "tabSize"
		if w, err := strconv.Atoi(tab); err == nil && w > 0 && w != n {
			out["editor.tabSize"], out["editor.indentSize"] = w, n
		}
	}
	if len(out) > 0 {
		out["editor.detectIndentation"] = false
	}
	switch props["end_of_line"] {
	case "lf":
		out["files.eol"] = "\n"
	case "crlf":
		out["files.eol"] = "\r\n"
	}
	if props["end_of_line"] == "lf" || props["end_of_line"] == "crlf" {
		out["cmuxCode.convertEol"] = true
	}
	for from, to := range map[string]string{"trim_trailing_whitespace": "files.trimTrailingWhitespace", "insert_final_newline": "files.insertFinalNewline"} {
		if v := props[from]; v == "true" || v == "false" {
			out[to] = v == "true"
		}
	}
	return out
}

var rootLine = regexp.MustCompile(`(?im)^\s*root\s*=\s*true\s*$`)
