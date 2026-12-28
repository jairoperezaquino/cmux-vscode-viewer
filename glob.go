package main

import (
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

// matchFile applies a glob the way files.associations does: to the name, or to the whole path if it has a slash.
func matchFile(glob, file, root string) bool {
	re := globRegexp(strings.ToLower(glob))
	if re == nil {
		return false
	}
	if !strings.Contains(glob, "/") {
		return re.MatchString(strings.ToLower(filepath.Base(file)))
	}
	if rel, err := filepath.Rel(root, file); err == nil && re.MatchString(strings.ToLower(rel)) {
		return true
	}
	return re.MatchString(strings.ToLower(file))
}

var globs sync.Map

// globRegexp understands *, **, ?, [abc], [!abc], {a,b} and {1..3}.
func globRegexp(glob string) *regexp.Regexp {
	if re, ok := globs.Load(glob); ok {
		return re.(*regexp.Regexp)
	}
	var b strings.Builder
	b.WriteString("^")
	depth := 0
	for i := 0; i < len(glob); i++ {
		switch c := glob[i]; c {
		case '*':
			if strings.HasPrefix(glob[i:], "**/") {
				b.WriteString("(?:.*/)?")
				i += 2
			} else if strings.HasPrefix(glob[i:], "**") {
				b.WriteString(".*")
				i++
			} else {
				b.WriteString("[^/]*")
			}
		case '?':
			b.WriteString("[^/]")
		case '[':
			end := strings.IndexByte(glob[i:], ']')
			if end < 2 {
				b.WriteString(`\[`)
				break
			}
			set := strings.ReplaceAll(glob[i+1:i+end], `\`, `\\`)
			if set[0] == '!' {
				set = "^" + set[1:]
			}
			b.WriteString("[" + set + "]")
			i += end
		case '{':
			end := strings.IndexByte(glob[i:], '}')
			if end > 0 {
				if m := numbers.FindStringSubmatch(glob[i+1 : i+end]); m != nil {
					b.WriteString(numberRange(m[1], m[2]))
					i += end
					break
				}
			}
			if end < 0 || !strings.Contains(glob[i:], ",") {
				b.WriteString(`\{`)
				break
			}
			b.WriteString("(?:")
			depth++
		case '}':
			if depth > 0 {
				b.WriteString(")")
				depth--
			} else {
				b.WriteString(`\}`)
			}
		case ',':
			if depth > 0 {
				b.WriteString("|")
			} else {
				b.WriteString(",")
			}
		case '\\':
			if i+1 < len(glob) {
				i++
			}
			b.WriteString(regexp.QuoteMeta(glob[i : i+1]))
		default:
			b.WriteString(regexp.QuoteMeta(string(c)))
		}
	}
	b.WriteString("$")
	re, err := regexp.Compile(b.String())
	if err != nil {
		re = nil
	}
	globs.Store(glob, re)
	return re
}

var numbers = regexp.MustCompile(`^(-?\d+)\.\.(-?\d+)$`)

// numberRange is .editorconfig's {1..3}.
func numberRange(from, to string) string {
	a, _ := strconv.Atoi(from)
	b, _ := strconv.Atoi(to)
	if a > b {
		a, b = b, a
	}
	if b-a > 1000 {
		return `-?\d+`
	}
	var all []string
	for ; a <= b; a++ {
		all = append(all, strconv.Itoa(a))
	}
	return "(?:" + strings.Join(all, "|") + ")"
}
