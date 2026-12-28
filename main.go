// Command cmux-code opens files in a VS Code style editor inside cmux.
//
// cmux runs `cmux-code <path>[:line[:col]]`. That finds or opens the tab and exits. A small helper
// (`cmux-code serve`, started on demand) serves the editor page and reads and saves files.
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
)

// version is set by the build.
var version = "dev"

const usage = `cmux-code: a VS Code style editor in a cmux tab

  cmux-code <path>[:line[:col]]   open a file
  cmux-code setup [options]       make cmux open files with it (edits cmux.json, keeps a backup)
      --keep-shortcuts            leave Cmd+P, Cmd+Shift+F and Cmd+Shift+O to cmux
      --settings code|cursor|none|<path>
                                  whose settings.json and keybindings.json to follow
                                  (default: VS Code's if there is one, else Cursor's)
  cmux-code undo                  put cmux.json back the way it was
  cmux-code stop                  stop the helper (it starts again when needed)
  cmux-code version
`

var (
	home     = os.Getenv("HOME")
	stateDir = envOr("CMUX_CODE_STATE", filepath.Join(home, ".local/state/cmux-vscode-viewer"))
	confDir  = envOr("CMUX_CODE_CONFIG", filepath.Join(home, ".config/cmux-vscode-viewer"))
	// The port is fixed: unsaved drafts live in the browser's storage for this address.
	port = envInt("CMUX_CODE_PORT", 47831)
	host = "127.0.0.1:" + strconv.Itoa(port)
)

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if n, err := strconv.Atoi(os.Getenv(key)); err == nil {
		return n
	}
	return fallback
}

func main() {
	if len(os.Args) < 2 {
		fmt.Print(usage)
		os.Exit(2)
	}
	var err error
	switch arg := os.Args[1]; {
	case arg == "setup":
		err = setup(os.Args[2:])
	case arg == "undo":
		err = undo()
	case arg == "serve":
		err = serve()
	case arg == "stop":
		stopHelper()
	case arg == "version" || arg == "--version":
		fmt.Println("cmux-code", version)
	case arg == "help" || arg == "--help" || arg == "-h":
		fmt.Print(usage)
	case len(os.Args) == 2:
		os.Exit(open(arg))
	default:
		fmt.Print(usage)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "cmux-code:", err)
		os.Exit(1)
	}
}
