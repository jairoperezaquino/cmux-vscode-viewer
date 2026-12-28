package main

import (
	"net"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// The tests run in a home folder of their own, on a free port. The launcher starts this very test
// program as its helper.
func TestMain(m *testing.M) {
	if len(os.Args) == 2 && os.Args[1] == "serve" {
		main()
		return
	}
	dir, _ := os.MkdirTemp("", "cmux-code-go-")
	dir, _ = filepath.EvalSymlinks(dir)
	for _, k := range []string{"CMUX_SOCKET_PATH", "CMUX_SOCKET_CAPABILITY", "CMUX_BUNDLED_CLI_PATH", "CMUX_CODE_WORKSPACE", "CMUX_CODE_NO_FOCUS"} {
		os.Unsetenv(k)
	}
	l, _ := net.Listen("tcp", "127.0.0.1:0")
	port = l.Addr().(*net.TCPAddr).Port
	l.Close()
	home, host = dir, "127.0.0.1:"+strconv.Itoa(port)
	stateDir, confDir = filepath.Join(dir, "state"), filepath.Join(dir, "conf")
	cmuxConfig = filepath.Join(dir, "cmux.json")
	for k, v := range map[string]string{"HOME": home, "CMUX_CODE_STATE": stateDir, "CMUX_CODE_CONFIG": confDir, "CMUX_CODE_PORT": strconv.Itoa(port)} {
		os.Setenv(k, v)
	}
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

func put(t *testing.T, file, text string) string {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	return file
}
func content(t *testing.T, file string) string {
	t.Helper()
	b, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
