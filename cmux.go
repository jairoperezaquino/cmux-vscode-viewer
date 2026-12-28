package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// cmux's own command line tool. It costs about 20 ms a call, so it is only the fallback for
// setups the plain socket cannot serve, such as password mode.
func cmuxCLI() string {
	for _, p := range []string{os.Getenv("CMUX_CODE_CMUX"), os.Getenv("CMUX_BUNDLED_CLI_PATH"),
		"/Applications/cmux.app/Contents/Resources/bin/cmux", filepath.Join(home, "Applications/cmux.app/Contents/Resources/bin/cmux")} {
		if p != "" {
			if _, err := os.Stat(p); err == nil {
				return p
			}
		}
	}
	return "cmux"
}

type cmuxConn struct {
	c net.Conn
	r *bufio.Reader
}

type call struct {
	method string
	params map[string]any
	result any // decoded into, may be nil
}

type reply struct {
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result"`
	Error  struct {
		Message string `json:"message"`
	} `json:"error"`
}

func dialCmux() *cmuxConn {
	for _, p := range []string{os.Getenv("CMUX_SOCKET_PATH"), filepath.Join(home, ".local/state/cmux/cmux.sock")} {
		if p == "" {
			continue
		}
		if c, err := net.DialTimeout("unix", p, time.Second); err == nil {
			c.SetDeadline(time.Now().Add(10 * time.Second))
			return &cmuxConn{c, bufio.NewReaderSize(c, 64<<10)}
		}
	}
	return &cmuxConn{}
}

// do sends all calls at once and then reads the answers.
func (x *cmuxConn) do(calls ...call) error {
	if x.c != nil {
		var out bytes.Buffer
		for i, c := range calls {
			if c.params == nil {
				c.params = map[string]any{}
			}
			line, _ := json.Marshal(map[string]any{"id": i, "method": c.method, "params": c.params})
			// The proof cmux gives its terminals, for shells it can no longer recognise as its own (tmux).
			if proof := os.Getenv("CMUX_SOCKET_CAPABILITY"); proof != "" {
				out.WriteString("_cmux_capability_v1 " + proof + " ")
			}
			out.Write(line)
			out.WriteByte('\n')
		}
		if _, err := x.c.Write(out.Bytes()); err == nil {
			ok := true
			for i, c := range calls {
				line, err := x.r.ReadBytes('\n')
				var r reply
				if err != nil || json.Unmarshal(line, &r) != nil {
					if i > 0 {
						return errors.New("cmux closed the connection")
					}
					ok = false
					break
				}
				if !r.OK {
					return errors.New(c.method + ": " + r.Error.Message)
				}
				if c.result != nil {
					if err := json.Unmarshal(r.Result, c.result); err != nil {
						return err
					}
				}
			}
			if ok {
				return nil
			}
		}
		x.c.Close()
		x.c = nil
	}
	for _, c := range calls {
		params, _ := json.Marshal(c.params)
		if c.params == nil {
			params = []byte("{}")
		}
		cmd := exec.Command(cmuxCLI(), "rpc", c.method, string(params))
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		out, err := cmd.Output()
		if err != nil {
			return errors.New(c.method + ": " + stderr.String())
		}
		if c.result != nil {
			if err := json.Unmarshal(out, c.result); err != nil {
				return err
			}
		}
	}
	return nil
}
