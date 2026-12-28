package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

var cmuxConfig = envOr("CMUX_CODE_CMUX_JSON", filepath.Join(home, ".config/cmux/cmux.json"))

// change is one value setup writes into cmux.json, with what was there before.
type change struct {
	Path   []string `json:"path"`
	Set    string   `json:"set"`
	Before string   `json:"before"` // empty if there was nothing
}

type undoFile struct {
	Backup  string   `json:"backup"`
	Changes []change `json:"changes"`
}

const notInBrowser = `"!browserFocus"`

// The shortcuts cmux gives up while a browser tab has focus, so the page can have them.
// cmux can only do this for every browser tab, not for the editor's alone.
var shortcuts = []struct{ name, when string }{
	{"focusHistoryBack", notInBrowser},                                // Cmd+[ outdent
	{"focusHistoryForward", notInBrowser},                             // Cmd+] indent
	{"browserBack", "false"},                                          // the same two keys
	{"browserForward", "false"},                                       //
	{"find", notInBrowser},                                            // Cmd+F
	{"findNext", notInBrowser},                                        // Cmd+G
	{"findPrevious", notInBrowser},                                    // Cmd+Alt+G
	{"useSelectionForFind", notInBrowser},                             // Cmd+E
	{"globalSearch", notInBrowser},                                    // Cmd+Alt+F replace
	{"groupSelectedWorkspaces", notInBrowser},                         // Cmd+Shift+G find previous
	{"toggleReactGrab", notInBrowser},                                 // Cmd+Shift+G
	{"splitRight", notInBrowser},                                      // Cmd+D next occurrence
	{"focusUp", notInBrowser},                                         // Cmd+Alt+Up cursor above
	{"focusDown", notInBrowser},                                       // Cmd+Alt+Down cursor below
	{"focusBrowserAddressBar", notInBrowser},                          // Cmd+L select line
	{"openBrowser", notInBrowser},                                     // Cmd+Shift+L select all occurrences
	{"toggleSplitZoom", notInBrowser},                                 // Cmd+Shift+Enter insert line above
	{"toggleChecklistItemComplete", notInBrowser},                     // Cmd+Enter insert line below
	{"clearScreenKeepScrollback", `"!browserFocus && !sidebarFocus"`}, // Cmd+K chords
}

var claimed = []struct{ name, when string }{
	{"goToWorkspace", notInBrowser},         // Cmd+P go to file
	{"findInDirectory", notInBrowser},       // Cmd+Shift+F search
	{"reopenPreviousSession", notInBrowser}, // Cmd+Shift+O go to symbol
}

func setup(args []string) error {
	flags := flag.NewFlagSet("setup", flag.ContinueOnError)
	keep := flags.Bool("keep-shortcuts", false, "leave Cmd+P, Cmd+Shift+F and Cmd+Shift+O to cmux")
	from := flags.String("settings", "", "code, cursor, none or a folder")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *from != "" {
		if err := chooseSettings(*from); err != nil {
			return err
		}
	}
	exe, err := installedPath()
	if err != nil {
		return err
	}
	if _, err := os.Stat(undoPath()); err == nil { // run again: start from the original
		if err := revert(); err != nil {
			return err
		}
	}
	src, err := os.ReadFile(cmuxConfig)
	if errors.Is(err, os.ErrNotExist) {
		if err := os.MkdirAll(filepath.Dir(cmuxConfig), 0o755); err != nil {
			return err
		}
		src = nil
	} else if err != nil {
		return err
	}

	changes := []change{
		{Path: []string{"app", "preferredEditor"}, Set: quote(exe)},
		{Path: []string{"app", "openSupportedFilesInCmux"}, Set: "false"},
		{Path: []string{"fileExplorer", "doubleClickAction"}, Set: `"preferredEditor"`},
	}
	for _, s := range shortcuts {
		changes = append(changes, change{Path: []string{"shortcuts", "when", s.name}, Set: whenText(s.when)})
	}
	if !*keep {
		for _, s := range claimed {
			changes = append(changes, change{Path: []string{"shortcuts", "when", s.name}, Set: whenText(s.when)})
		}
	}
	out := src
	for i := range changes {
		c := &changes[i]
		if c.Before, err = getJSONC(out, c.Path...); err != nil {
			return fmt.Errorf("%s: %w", cmuxConfig, err)
		}
		if c.Before == c.Set {
			continue
		}
		if out, err = setJSONC(out, c.Set, c.Path...); err != nil {
			return fmt.Errorf("%s: %w", cmuxConfig, err)
		}
	}
	if err := ensureToken(); err != nil { // makes the state folder
		return err
	}
	backup := ""
	if src != nil {
		backup = cmuxConfig + ".before-cmux-code-" + time.Now().Format("20060102-150405")
		if err := os.WriteFile(backup, src, 0o600); err != nil {
			return err
		}
		fmt.Println("Backed up", cmuxConfig, "to", backup)
	}
	if err := apply(src, out); err != nil {
		return err
	}
	record, _ := json.MarshalIndent(undoFile{backup, changes}, "", "  ")
	if err := os.WriteFile(undoPath(), record, 0o600); err != nil {
		return err
	}
	fmt.Println("cmux now opens files with", exe)
	if dir := userDir(readSettingsFile(filepath.Join(confDir, "settings.json"))); dir != "" {
		fmt.Println("Following the settings and shortcuts in", dir)
	}
	if !*keep {
		fmt.Println("Cmd+P, Cmd+Shift+F and Cmd+Shift+O belong to the page in every cmux browser tab. To leave them to cmux: cmux-code setup --keep-shortcuts")
	}
	fmt.Println("To go back: cmux-code undo")
	return nil
}

func whenText(s string) string {
	if strings.HasPrefix(s, `"`) {
		return s
	}
	return quote(s)
}

func undoPath() string { return filepath.Join(stateDir, "undo.json") }

func undo() error {
	if _, err := os.Stat(undoPath()); err != nil {
		return errors.New("nothing to undo: setup has not been run")
	}
	if err := revert(); err != nil {
		return err
	}
	fmt.Println("Took cmux-code out of", cmuxConfig)
	return nil
}

// revert puts back each value setup changed, unless it was changed again since. Everything else
// in the file, edits made after setup included, stays.
func revert() error {
	b, err := os.ReadFile(undoPath())
	if err != nil {
		return err
	}
	var u undoFile
	if err := json.Unmarshal(b, &u); err != nil {
		return err
	}
	src, err := os.ReadFile(cmuxConfig)
	if errors.Is(err, os.ErrNotExist) {
		return os.Remove(undoPath())
	} else if err != nil {
		return err
	}
	out := src
	for _, c := range slices.Backward(u.Changes) {
		now, err := getJSONC(out, c.Path...)
		if err != nil {
			return fmt.Errorf("%s: %w", cmuxConfig, err)
		}
		if now != c.Set || c.Before == c.Set {
			continue
		}
		if c.Before == "" {
			out, err = removeJSONC(out, true, c.Path...)
		} else {
			out, err = setJSONC(out, c.Before, c.Path...)
		}
		if err != nil {
			return fmt.Errorf("%s: %w", cmuxConfig, err)
		}
	}
	if err := apply(src, out); err != nil {
		return err
	}
	return os.Remove(undoPath())
}

// apply writes cmux.json, has cmux check it, and puts the old text back if cmux objects.
func apply(before, after []byte) error {
	if bytes.Equal(before, after) {
		return nil
	}
	var probe map[string]any
	if err := parseJSONC(after, &probe); err != nil {
		return fmt.Errorf("the edited %s would not be valid (%w); nothing was changed", cmuxConfig, err)
	}
	if err := os.WriteFile(cmuxConfig, after, 0o600); err != nil {
		return err
	}
	if out, err := exec.Command(cmuxCLI(), "config", "validate").CombinedOutput(); err != nil {
		if before == nil {
			os.Remove(cmuxConfig)
		} else {
			os.WriteFile(cmuxConfig, before, 0o600)
		}
		return fmt.Errorf("cmux does not accept the change, so it was taken back: %s", bytes.TrimSpace(out))
	}
	if out, err := exec.Command(cmuxCLI(), "reload-config").CombinedOutput(); err != nil {
		fmt.Printf("Could not reload cmux's settings (%s). Restart cmux, or press Cmd+Shift+, in it.\n", bytes.TrimSpace(out))
	}
	return nil
}

func chooseSettings(from string) error {
	valid := from == "none"
	for _, a := range apps {
		valid = valid || from == a.flag
	}
	if !valid {
		abs, err := filepath.Abs(from)
		if err != nil {
			return err
		}
		if info, err := os.Stat(abs); err != nil || !info.IsDir() {
			return fmt.Errorf("--settings: expected code, cursor, none or the folder that has settings.json, not %q", from)
		}
		from = abs
	}
	file := filepath.Join(confDir, "settings.json")
	src, _ := os.ReadFile(file)
	out, err := setJSONC(src, quote(from), "cmuxCode.settingsFrom")
	if err != nil {
		return fmt.Errorf("%s: %w", file, err)
	}
	if err := os.MkdirAll(confDir, 0o755); err != nil {
		return err
	}
	return os.WriteFile(file, out, 0o644)
}

// installedPath is this program's path without Homebrew's version folder, so it survives upgrades.
func installedPath() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		if prefix, _, ok := strings.Cut(real, "/Cellar/"); ok {
			link := filepath.Join(prefix, "bin", filepath.Base(real))
			if target, err := filepath.EvalSymlinks(link); err == nil && target == real {
				return link, nil
			}
		}
	}
	return filepath.Abs(exe)
}
