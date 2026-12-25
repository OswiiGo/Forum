package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	guid "github.com/google/uuid"
	"golang.org/x/text/unicode/norm"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type M = map[string]any
type C struct {
	DB          *DB
	R           *http.Request
	W           http.ResponseWriter
	User        M
	In          M
	Raw         []byte
	Dir, Origin string
	After       []func()
}
type apiError struct {
	Status               int
	Code, Message, Field string
}

func (e apiError) Error() string { return e.Code }
func fail(status int, code, message string, field ...string) {
	e := apiError{Status: status, Code: code, Message: message}
	if len(field) > 0 {
		e.Field = field[0]
	}
	panic(e)
}
func invalid(field string) { fail(400, "invalid_input", "Check the value for "+field+".", field) }
func deny()                { fail(403, "forbidden", "You do not have permission to do that.") }
func missing()             { fail(404, "not_found", "Resource not found.") }
func needUser(c *C) {
	if c.User == nil {
		fail(401, "unauthorized", "Please sign in.")
	}
}
func needAdmin(c *C) {
	needUser(c)
	if c.User["role"] != "admin" {
		deny()
	}
}
func now() string                { return stamp(time.Now()) }
func stamp(t time.Time) string   { return t.UTC().Format("2006-01-02T15:04:05.000Z") }
func uuid() string               { return guid.NewString() }
func randomHex(size int) string  { p := make([]byte, size); rand.Read(p); return hex.EncodeToString(p) }
func hashString(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
func num(v any) int64 {
	switch n := v.(type) {
	case int64:
		return n
	case int:
		return int64(n)
	case int32:
		return int64(n)
	case uint64:
		if n < 1<<63 {
			return int64(n)
		}
	case uint:
		return int64(n)
	case float64:
		if n == float64(int64(n)) {
			return int64(n)
		}
	case json.Number:
		if x, err := n.Int64(); err == nil {
			return x
		}
	case string:
		if x, err := strconv.ParseInt(n, 10, 64); err == nil {
			return x
		}
	}
	return 0
}
func str(v any) string { s, _ := v.(string); return s }
func flag(v any) bool  { return v == true || num(v) != 0 }
func idOf(v any, field ...string) int64 {
	n := num(v)
	s, isString := v.(string)
	if n < 1 || n > 9007199254740991 || isString && s != strconv.FormatInt(n, 10) {
		if len(field) > 0 {
			invalid(field[0])
		}
		invalid("id")
	}
	return n
}
func keyOf(s string) string { return strings.ToLower(norm.NFKC.String(s)) }
func text(v any, field string, min, max int, multiline ...bool) string {
	s, ok := v.(string)
	s = norm.NFC.String(strings.TrimSpace(s))
	length := utf8.RuneCountInString(s)
	if !ok || length < min || length > max {
		invalid(field)
	}
	multi := field == "body" || field == "description"
	if len(multiline) > 0 {
		multi = multiline[0]
	}
	for _, r := range s {
		if r == '\r' || r == '\n' || r == '\t' || r == '\u2028' || r == '\u2029' {
			if !multi {
				invalid(field)
			}
		} else if r < 32 || r == 127 {
			invalid(field)
		}
	}
	return s
}
func choice(v any, field string, allowed ...string) string {
	for _, s := range allowed {
		if v == s {
			return s
		}
	}
	invalid(field)
	return ""
}
func boolean(v any, field string) bool {
	b, ok := v.(bool)
	if !ok {
		invalid(field)
	}
	return b
}
func defaultVal(m M, key string, fallback any) any {
	if v, ok := m[key]; ok {
		return v
	}
	return fallback
}

const defaultSiteName = "OswiiGo Forum"

func siteFields(in M) M {
	legacy := "open"
	if !boolean(defaultVal(in, "registrationOpen", true), "registrationOpen") {
		legacy = "closed"
	}
	mode := choice(defaultVal(in, "registrationMode", legacy), "registrationMode", "open", "closed", "invite")
	return M{
		"name":             text(defaultVal(in, "name", defaultSiteName), "name", 2, 60),
		"description":      text(defaultVal(in, "description", ""), "description", 0, 240, true),
		"language":         choice(defaultVal(in, "language", "en"), "language", "en", "zh"),
		"multilingual":     boolean(defaultVal(in, "multilingual", true), "multilingual"),
		"theme":            choice(defaultVal(in, "theme", "ocean"), "theme", "ocean", "forest", "plum", "sunset", "ink", "sand", "rose", "midnight"),
		"registrationOpen": mode != "closed", "registrationMode": mode,
	}
}
func readSite(db *DB) M {
	s := db.One("SELECT name,description,language,multilingual,theme,registration_open AS registrationOpen,registration_mode AS registrationMode,(SELECT '/api/logo/' || digest FROM site_logo WHERE id=1) AS logoUrl FROM site WHERE id=1")
	// Normalize only the exact previous default, without rewriting stored settings.
	if s["name"] == "OsWiiGo Forum" {
		s["name"] = defaultSiteName
	}
	s["multilingual"] = flag(s["multilingual"])
	s["registrationOpen"] = flag(s["registrationOpen"])
	return s
}
func state(c *C) M {
	db := c.DB
	cats := db.All("SELECT c.id,c.name,c.description,c.color,COUNT(t.id) AS topicCount FROM categories c LEFT JOIN topics t ON t.category_id=c.id AND " + publicTopic + " GROUP BY c.id ORDER BY c.id")
	return M{"installed": true, "edition": edition(db), "requiresToken": false, "site": readSite(db), "user": c.User, "moderation": moderationFor(db, c.User), "categories": cats, "stats": db.One(publicCounts)}
}
