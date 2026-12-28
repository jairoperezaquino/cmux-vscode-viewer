package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestJSONC(t *testing.T) {
	for _, c := range []struct{ name, src, set, removed string }{
		{"empty", "", "{\n  \"a\": {\n    \"b\": 1\n  }\n}\n", "{\n}\n"},
		{"braces", "{}", "{\n  \"a\": {\n    \"b\": 1\n  }\n}", "{\n}"},
		{"one line", `{ "x": 1 }`, "{ \"x\": 1, \"a\": {\n    \"b\": 1\n  } }", `{ "x": 1 }`},
		{"comments", "{\n\t// first\n\t\"x\": [1, 2,], // , last }\n\t/* { \"a\": 0 } */\n}\n", "{\n\t// first\n\t\"x\": [1, 2,], // , last }\n\t\"a\": {\n\t\t\"b\": 1\n\t},\n\t/* { \"a\": 0 } */\n}\n", "{\n\t// first\n\t\"x\": [1, 2,], // , last }\n\t/* { \"a\": 0 } */\n}\n"},
		{"no trailing comma", "{\n  \"x\": \"//\\\"\" // c\n}", "{\n  \"x\": \"//\\\"\", // c\n  \"a\": {\n    \"b\": 1\n  }\n}", "{\n  \"x\": \"//\\\"\" // c\n}"},
		{"inside", "{\n  \"a\": {\n    \"c\": 2, // two\n  },\n  \"x\": 1\n}", "{\n  \"a\": {\n    \"c\": 2, // two\n    \"b\": 1,\n  },\n  \"x\": 1\n}", "{\n  \"a\": {\n    \"c\": 2, // two\n  },\n  \"x\": 1\n}"},
		{"only comments", "// nothing here\n", "// nothing here\n{\n  \"a\": {\n    \"b\": 1\n  }\n}\n", "// nothing here\n{\n}\n"},
	} {
		got, err := setJSONC([]byte(c.src), "1", "a", "b")
		if err != nil || string(got) != c.set {
			t.Errorf("%s: set gave %v\n%s\nwanted\n%s", c.name, err, got, c.set)
			continue
		}
		if v, _ := getJSONC(got, "a", "b"); v != "1" {
			t.Errorf("%s: get gave %q", c.name, v)
		}
		if got, err = removeJSONC(got, true, "a", "b"); err != nil || string(got) != c.removed {
			t.Errorf("%s: remove gave %v\n%s\nwanted\n%s", c.name, err, got, c.removed)
		}
	}
	if got, _ := removeJSONC([]byte(`{ "a": 1, "b": 2, "c": 3 }`), true, "b"); string(got) != `{ "a": 1, "c": 3 }` {
		t.Errorf("remove in the middle: %s", got)
	}
	if got, _ := setJSONC([]byte(`{"a": {"b": "old" /* k */}}`), `"new"`, "a", "b"); string(got) != `{"a": {"b": "new" /* k */}}` {
		t.Errorf("replace: %s", got)
	}
	if _, err := setJSONC([]byte(`{"a": 1}`), "1", "a", "b"); err == nil {
		t.Error("setting a value inside a number should fail")
	}
}

const sampleConfig = `{
  "$schema": "https://example.com/cmux.schema.json",
  // "app": { "preferredEditor": "vim" },

  "app": {
    "appearance": "dark", // keep me
    "preferredEditor": "code",
  },
  /* shortcuts */
  "shortcuts": {
    "when": { "find": "sidebarFocus" },
    "bindings": { "newTab": "cmd+t" }
  },
}
`

func fakeCLI(t *testing.T, validate string) string {
	log := filepath.Join(t.TempDir(), "log")
	cli := put(t, filepath.Join(t.TempDir(), "cmux"), "#!/bin/sh\necho \"$@\" >> "+log+"\n[ \"$1\" = config ] && { echo problem; "+validate+"; }\nexit 0\n")
	os.Chmod(cli, 0o755)
	t.Setenv("CMUX_CODE_CMUX", cli)
	return log
}

func TestSetupAndUndo(t *testing.T) {
	log := fakeCLI(t, "exit 0")
	put(t, cmuxConfig, sampleConfig)
	if err := setup(nil); err != nil {
		t.Fatal(err)
	}
	now := content(t, cmuxConfig)
	exe, _ := installedPath()
	for path, want := range map[string]string{
		"app preferredEditor": quote(exe), "app openSupportedFilesInCmux": "false", "app appearance": `"dark"`, "fileExplorer doubleClickAction": `"preferredEditor"`,
		"shortcuts when find": notInBrowser, "shortcuts when goToWorkspace": notInBrowser, "shortcuts when findInDirectory": notInBrowser, "shortcuts when reopenPreviousSession": notInBrowser,
		"shortcuts bindings newTab": `"cmd+t"`, "shortcuts when closeTab": "",
	} {
		if got, err := getJSONC([]byte(now), strings.Fields(path)...); got != want || err != nil {
			t.Errorf("%s is %s, not %s (%v)", path, got, want, err)
		}
	}
	for _, comment := range []string{`// "app": { "preferredEditor": "vim" },`, "// keep me", "/* shortcuts */"} {
		if !strings.Contains(now, comment) {
			t.Errorf("lost the comment %s", comment)
		}
	}
	if calls := content(t, log); calls != "config validate\nreload-config\n" {
		t.Errorf("cmux was called with %q", calls)
	}
	backups, _ := filepath.Glob(cmuxConfig + ".before-cmux-code-*")
	if len(backups) != 1 || content(t, backups[0]) != sampleConfig {
		t.Errorf("backup: %v", backups)
	}

	// again, without the three shortcuts; then a change of the user's own; then back
	if err := setup([]string{"--keep-shortcuts", "--settings", "cursor"}); err != nil {
		t.Fatal(err)
	}
	now = content(t, cmuxConfig)
	if v, _ := getJSONC([]byte(now), "shortcuts", "when", "goToWorkspace"); v != "" {
		t.Errorf("--keep-shortcuts still claims Cmd+P: %s", v)
	}
	if got := content(t, filepath.Join(confDir, "settings.json")); !strings.Contains(got, `"cmuxCode.settingsFrom": "cursor"`) {
		t.Errorf("settings.json: %s", got)
	}
	put(t, cmuxConfig, strings.Replace(now, `"appearance": "dark"`, `"appearance": "light"`, 1))
	if err := undo(); err != nil {
		t.Fatal(err)
	}
	if got, want := content(t, cmuxConfig), strings.Replace(sampleConfig, `"appearance": "dark"`, `"appearance": "light"`, 1); got != want {
		t.Errorf("after undo:\n%s", got)
	}
	if undo() == nil {
		t.Error("a second undo should say there is nothing to undo")
	}
	os.Remove(filepath.Join(confDir, "settings.json"))
}

func TestSetupTakesBackWhatCmuxRejects(t *testing.T) {
	fakeCLI(t, "exit 1")
	put(t, cmuxConfig, sampleConfig)
	if err := setup(nil); err == nil || !strings.Contains(err.Error(), "problem") {
		t.Errorf("error: %v", err)
	}
	if content(t, cmuxConfig) != sampleConfig {
		t.Error("cmux.json was left changed")
	}
	if _, err := os.Stat(undoPath()); err == nil {
		t.Error("undo.json was left behind")
	}
	put(t, cmuxConfig, `{ "app": `)
	if err := setup(nil); err == nil {
		t.Error("a broken cmux.json should be refused")
	}
	if content(t, cmuxConfig) != `{ "app": ` {
		t.Error("the broken file was touched")
	}
}

// The real cmux, when it is there, must accept what setup writes.
func TestRealCmuxAccepts(t *testing.T) {
	cli := "/Applications/cmux.app/Contents/Resources/bin/cmux"
	if _, err := os.Stat(cli); err != nil {
		t.Skip("cmux is not installed")
	}
	fakeCLI(t, "exit 0")
	for _, old := range []string{"", sampleConfig} {
		os.Remove(cmuxConfig)
		if old != "" {
			put(t, cmuxConfig, old)
		}
		if err := setup(nil); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command(cli, "config", "validate", "--path", cmuxConfig).CombinedOutput(); err != nil {
			t.Errorf("%v: %s", err, out)
		}
		undo()
	}
}
