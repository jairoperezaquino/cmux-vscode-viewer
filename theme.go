package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

type theme struct {
	Name        string         `json:"name"`
	Label       string         `json:"label,omitempty"`
	Type        string         `json:"type"` // dark, light, hcDark or hcLight
	Colors      map[string]any `json:"colors"`
	TokenColors []any          `json:"tokenColors"`
}

const defaultDark, defaultLight = "Dark Modern", "Light Modern"

// themesFor returns the theme to use, and a second one for light mode when the settings follow the system.
func themesFor(s map[string]any) (json.RawMessage, json.RawMessage) {
	name := func(key, fallback string) string {
		if n, ok := s[key].(string); ok {
			return n
		}
		return fallback
	}
	if s["window.autoDetectColorScheme"] == true {
		return loadTheme(name("workbench.preferredDarkColorTheme", defaultDark), s, defaultDark),
			loadTheme(name("workbench.preferredLightColorTheme", defaultLight), s, defaultLight)
	}
	return loadTheme(name("workbench.colorTheme", defaultDark), s, defaultDark), nil
}

func builtinTheme(name string) *theme {
	names := []string{name, strings.TrimPrefix(name, "Default ")} // "Default Dark Modern" is the older name
	entries, _ := data.ReadDir("third_party/themes")
	for _, n := range names {
		for _, e := range entries {
			b, err := data.ReadFile("third_party/themes/" + e.Name())
			if err != nil {
				continue
			}
			var t theme
			if strings.TrimSuffix(e.Name(), ".json") != n {
				var head struct{ Label string }
				if json.Unmarshal(b, &head) != nil || head.Label != n {
					continue
				}
			}
			if json.Unmarshal(b, &t) == nil {
				return &t
			}
		}
	}
	return nil
}

func loadTheme(name string, s map[string]any, fallback string) json.RawMessage {
	custom, _ := json.Marshal([]any{s["workbench.colorCustomizations"], s["editor.tokenColorCustomizations"]})
	key := name + "\x00" + string(custom)
	if t, ok := themes.Load(key); ok {
		return t.(json.RawMessage)
	}
	t := builtinTheme(name)
	if t == nil {
		t = extensionTheme(name)
	}
	if t == nil {
		t = builtinTheme(fallback)
	}
	customize(t, name, s)
	b, _ := json.Marshal(t)
	themes.Store(key, json.RawMessage(b))
	return b
}

var themes sync.Map

func themeBase(raw json.RawMessage) (bg, fg string) {
	var t struct{ Colors map[string]string }
	json.Unmarshal(raw, &t)
	bg, fg = "#1f1f1f", "#cccccc"
	for _, c := range []struct {
		key string
		to  *string
	}{{"editor.background", &bg}, {"editor.foreground", &fg}} {
		if v := t.Colors[c.key]; strings.HasPrefix(v, "#") {
			*c.to = escape(v)
		}
	}
	return
}

// extensionTheme looks for a theme among the installed VS Code and Cursor extensions.
func extensionTheme(name string) *theme {
	for _, dir := range []string{".vscode/extensions", ".cursor/extensions", ".vscode-insiders/extensions", ".vscode-oss/extensions", ".windsurf/extensions"} {
		packages, _ := filepath.Glob(filepath.Join(home, dir, "*/package.json"))
		for _, p := range packages {
			b, err := os.ReadFile(p)
			if err != nil || !strings.Contains(string(b), `"themes"`) {
				continue
			}
			var pkg struct {
				Contributes struct {
					Themes []struct{ ID, Label, UITheme, Path string }
				}
			}
			if parseJSONC(b, &pkg) != nil {
				continue
			}
			for _, t := range pkg.Contributes.Themes {
				label := t.Label
				if strings.HasPrefix(label, "%") {
					nls := map[string]any{}
					if b, err := os.ReadFile(filepath.Join(filepath.Dir(p), "package.nls.json")); err == nil {
						parseJSONC(b, &nls)
					}
					label, _ = nls[strings.Trim(label, "%")].(string)
				}
				if t.ID != name && label != name {
					continue
				}
				out := readTheme(filepath.Join(filepath.Dir(p), t.Path), 0)
				if out == nil {
					continue
				}
				out.Name = name
				out.Type = map[string]string{"vs": "light", "hc-black": "hcDark", "hc-light": "hcLight"}[t.UITheme]
				if out.Type == "" {
					out.Type = "dark"
				}
				return out
			}
		}
	}
	return nil
}

func readTheme(file string, depth int) *theme {
	b, err := os.ReadFile(file)
	if err != nil || depth > 8 {
		return nil
	}
	var raw struct {
		Include     string
		Colors      map[string]any
		TokenColors json.RawMessage
	}
	if parseJSONC(b, &raw) != nil {
		return nil
	}
	t := &theme{Colors: map[string]any{}}
	if raw.Include != "" {
		if base := readTheme(filepath.Join(filepath.Dir(file), raw.Include), depth+1); base != nil {
			t = base
		}
	}
	for k, v := range raw.Colors {
		t.Colors[k] = v
	}
	var rules []any
	var other string
	if json.Unmarshal(raw.TokenColors, &rules) != nil && json.Unmarshal(raw.TokenColors, &other) == nil {
		if o := readTheme(filepath.Join(filepath.Dir(file), other), depth+1); o != nil {
			rules = o.TokenColors
		}
	}
	t.TokenColors = append(t.TokenColors, rules...)
	return t
}

// The short names tokenColorCustomizations accepts, and what VS Code turns them into.
var tokenGroups = map[string][]string{
	"comments":  {"comment", "punctuation.definition.comment"},
	"strings":   {"string", "meta.embedded.assembly"},
	"keywords":  {"keyword - keyword.operator", "keyword.control", "storage", "storage.type"},
	"numbers":   {"constant.numeric"},
	"types":     {"entity.name.type", "entity.name.class", "support.type", "support.class"},
	"functions": {"entity.name.function", "support.function"},
	"variables": {"variable", "entity.name.variable"},
}

// customize applies workbench.colorCustomizations and editor.tokenColorCustomizations, both the
// general entries and the ones for this theme ("[Theme Name]", * allowed).
func customize(t *theme, name string, s map[string]any) {
	applies := func(key string) bool {
		for _, m := range section.FindAllStringSubmatch(key, -1) {
			if re := globRegexp(m[1]); re != nil && (re.MatchString(name) || re.MatchString(t.Name)) {
				return true
			}
		}
		return false
	}
	layers := func(key string, use func(map[string]any)) {
		m, _ := s[key].(map[string]any)
		use(m)
		for k, v := range m {
			if inner, ok := v.(map[string]any); ok && strings.HasPrefix(k, "[") && applies(k) {
				use(inner)
			}
		}
	}
	layers("workbench.colorCustomizations", func(m map[string]any) {
		for k, v := range m {
			if c, ok := v.(string); ok {
				t.Colors[k] = c
			}
		}
	})
	layers("editor.tokenColorCustomizations", func(m map[string]any) {
		for group, scopes := range tokenGroups {
			switch v := m[group].(type) {
			case string:
				t.TokenColors = append(t.TokenColors, map[string]any{"scope": scopes, "settings": map[string]any{"foreground": v}})
			case map[string]any:
				t.TokenColors = append(t.TokenColors, map[string]any{"scope": scopes, "settings": v})
			}
		}
		if rules, ok := m["textMateRules"].([]any); ok {
			t.TokenColors = append(t.TokenColors, rules...)
		}
	})
}
