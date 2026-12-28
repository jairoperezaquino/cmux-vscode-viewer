package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
)

// plainJSON blanks out comments and trailing commas, so every byte keeps its position.
func plainJSON(src []byte) []byte {
	out := bytes.Clone(src)
	if bytes.HasPrefix(out, []byte("\xef\xbb\xbf")) {
		copy(out, "   ")
	}
	comma := -1 // last comma with nothing but blanks and comments after it
	for i := 0; i < len(out); i++ {
		switch c := out[i]; {
		case c == '"':
			comma = -1
			for i++; i < len(out) && out[i] != '"'; i++ {
				if out[i] == '\\' {
					i++
				}
			}
		case c == '/' && i+1 < len(out) && out[i+1] == '/':
			for ; i < len(out) && out[i] != '\n'; i++ {
				out[i] = ' '
			}
		case c == '/' && i+1 < len(out) && out[i+1] == '*':
			end := bytes.Index(out[i+2:], []byte("*/"))
			stop := len(out)
			if end >= 0 {
				stop = i + 2 + end + 2
			}
			for ; i < stop; i++ {
				if out[i] != '\n' {
					out[i] = ' '
				}
			}
			i--
		case c == ',':
			comma = i
		case c == '}' || c == ']':
			if comma >= 0 {
				out[comma] = ' '
			}
			comma = -1
		case c != ' ' && c != '\t' && c != '\n' && c != '\r':
			comma = -1
		}
	}
	return out
}

func parseJSONC(src []byte, into any) error {
	if len(bytes.TrimSpace(plainJSON(src))) == 0 {
		return nil
	}
	return json.Unmarshal(plainJSON(src), into)
}

type member struct {
	key                     string
	start, valStart, valEnd int
}

type object struct {
	open, close int // the braces
	members     []member
}

var errNotObject = errors.New("expected a JSON object")

// readObject lists the members of the object that starts at or after pos in plain JSON.
func readObject(s []byte, pos int) (object, error) {
	blank := func() {
		for pos < len(s) && strings.IndexByte(" \t\r\n", s[pos]) >= 0 {
			pos++
		}
	}
	value := func() (start, end int, err error) {
		blank()
		var raw json.RawMessage
		dec := json.NewDecoder(bytes.NewReader(s[pos:]))
		if err := dec.Decode(&raw); err != nil {
			return 0, 0, err
		}
		start, pos = pos, pos+int(dec.InputOffset())
		return start, pos, nil
	}
	blank()
	if pos >= len(s) || s[pos] != '{' {
		return object{}, errNotObject
	}
	o := object{open: pos}
	pos++
	for {
		blank()
		if pos >= len(s) {
			return o, errNotObject
		}
		if s[pos] == '}' {
			o.close = pos
			return o, nil
		}
		if s[pos] == ',' {
			pos++
			continue
		}
		ks, ke, err := value()
		if err != nil {
			return o, err
		}
		m := member{start: ks}
		if err := json.Unmarshal(s[ks:ke], &m.key); err != nil {
			return o, err
		}
		blank()
		if pos >= len(s) || s[pos] != ':' {
			return o, errNotObject
		}
		pos++
		if m.valStart, m.valEnd, err = value(); err != nil {
			return o, err
		}
		o.members = append(o.members, m)
	}
}

func (o object) find(key string) *member {
	for i := len(o.members) - 1; i >= 0; i-- { // the last one counts
		if o.members[i].key == key {
			return &o.members[i]
		}
	}
	return nil
}

// getJSONC returns the text of the value at a path, or "" if there is none.
func getJSONC(src []byte, path ...string) (string, error) {
	plain := plainJSON(src)
	if len(bytes.TrimSpace(plain)) == 0 {
		return "", nil
	}
	pos := 0
	for i, key := range path {
		o, err := readObject(plain, pos)
		if err != nil {
			return "", err
		}
		m := o.find(key)
		if m == nil {
			return "", nil
		}
		if i == len(path)-1 {
			return string(src[m.valStart:m.valEnd]), nil
		}
		pos = m.valStart
	}
	return "", nil
}

// setJSONC sets one value and leaves every other byte as it is, comments included.
func setJSONC(src []byte, raw string, path ...string) ([]byte, error) {
	if len(bytes.TrimSpace(plainJSON(src))) == 0 {
		src = append(bytes.TrimRight(src, "\n"), "\n{\n}\n"...)
		src = bytes.TrimLeft(src, "\n")
	}
	plain := plainJSON(src)
	pos := 0
	for i, key := range path {
		o, err := readObject(plain, pos)
		if err != nil {
			return nil, err
		}
		if m := o.find(key); m != nil {
			if i < len(path)-1 {
				pos = m.valStart
				continue
			}
			return splice(src, m.valStart, m.valEnd, raw), nil
		}
		// add it, with the objects around it that do not exist yet
		indent := lineIndent(src, o.open)
		step := "  "
		if len(o.members) > 0 {
			if in := lineIndent(src, o.members[0].start); len(in) > len(indent) {
				step = in[len(indent):]
			}
		}
		inner := indent + step
		text := raw
		for j := len(path) - 1; j > i; j-- {
			pad := inner + strings.Repeat(step, j-i-1)
			text = "{\n" + pad + step + quote(path[j]) + ": " + text + "\n" + pad + "}"
		}
		text = quote(key) + ": " + text
		if len(o.members) == 0 {
			if bytes.IndexByte(src[o.open:o.close], '\n') < 0 {
				return splice(src, o.close, o.close, "\n"+inner+text+"\n"+indent), nil
			}
			return splice(src, o.open+1, o.open+1, "\n"+inner+text), nil
		}
		last := o.members[len(o.members)-1]
		if bytes.IndexByte(src[last.valEnd:o.close], '\n') < 0 { // { "a": 1 }
			at := last.valEnd
			return splice(src, at, at, ", "+text), nil
		}
		at := last.valEnd
		comma := ","
		if next := bytes.TrimLeft(blankComments(src[at:o.close]), " \t\r\n"); len(next) > 0 && next[0] == ',' {
			comma = "" // there is a trailing comma already
			text += ","
		}
		eol := at + bytes.IndexByte(src[at:], '\n') // keep a comment at the end of that line where it is
		src = splice(src, eol, eol, "\n"+inner+text)
		return splice(src, at, at, comma), nil
	}
	return src, nil
}

// removeJSONC takes one value out, and the objects around it if that leaves them empty and prune is set.
func removeJSONC(src []byte, prune bool, path ...string) ([]byte, error) {
	plain := plainJSON(src)
	pos := 0
	for i, key := range path {
		o, err := readObject(plain, pos)
		if err != nil {
			return nil, err
		}
		m := o.find(key)
		if m == nil {
			return src, nil
		}
		if i < len(path)-1 {
			if child, err := readObject(plain, m.valStart); prune && err == nil && i == len(path)-2 &&
				len(child.members) == 1 && child.members[0].key == path[i+1] &&
				len(bytes.TrimSpace(bytes.ReplaceAll(src[child.open+1:child.members[0].start], []byte("\n"), nil))) == 0 {
				return removeJSONC(src, false, path[:i+1]...)
			}
			pos = m.valStart
			continue
		}
		start, end := m.start, m.valEnd
		if rest := blankComments(src[end:o.close]); len(bytes.TrimLeft(rest, " \t\r\n")) > 0 && bytes.TrimLeft(rest, " \t\r\n")[0] == ',' {
			end += bytes.IndexByte(rest, ',') + 1
			for end < len(src) && src[end] == ' ' && bytes.IndexByte(src[bytes.LastIndexByte(src[:start], '\n')+1:start], '"') >= 0 {
				end++ // more members on this line
			}
		} else { // the last member: drop the comma before it
			for j := len(o.members) - 1; j > 0; j-- {
				if o.members[j].start == m.start {
					prev := o.members[j-1].valEnd
					if c := bytes.IndexByte(blankComments(src[prev:start]), ','); c >= 0 {
						src = splice(src, prev+c, prev+c+1, "")
						start, end = start-1, end-1
						if len(bytes.Trim(src[prev+c:start], " ")) == 0 { // on the same line
							start = prev + c
						}
					}
				}
			}
		}
		// the whole line, if nothing else is on it
		ls := bytes.LastIndexByte(src[:start], '\n') + 1
		if len(bytes.TrimSpace(src[ls:start])) == 0 {
			if le := bytes.IndexByte(src[end:], '\n'); le >= 0 && len(bytes.TrimSpace(src[end:end+le])) == 0 {
				return splice(src, ls, end+le+1, ""), nil
			}
		}
		return splice(src, start, end, ""), nil
	}
	return src, nil
}

// blankComments is plainJSON without touching commas.
func blankComments(src []byte) []byte {
	out := plainJSON(src)
	for i := range out {
		if src[i] == ',' && out[i] == ' ' && !inComment(src, i) {
			out[i] = ','
		}
	}
	return out
}

func inComment(src []byte, at int) bool {
	probe := bytes.Clone(src[:at+1])
	probe[at] = 'x'
	return plainJSON(probe)[at] == ' '
}

func quote(s string) string { b, _ := json.Marshal(s); return string(b) }

func splice(src []byte, from, to int, with string) []byte {
	return append(append(append(make([]byte, 0, len(src)+len(with)), src[:from]...), with...), src[to:]...)
}

func lineIndent(src []byte, pos int) string {
	start := bytes.LastIndexByte(src[:pos], '\n') + 1
	end := start
	for end < len(src) && (src[end] == ' ' || src[end] == '\t') {
		end++
	}
	return string(src[start:end])
}
