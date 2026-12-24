package main

import (
	"bytes"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/dchest/captcha"
	"golang.org/x/crypto/scrypt"
)

var hashSlots = make(chan struct{}, 4)
var emailRule = regexp.MustCompile("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")

func credentials(in M, create bool) M {
	email := strings.ToLower(text(in["email"], "email", 5, 254))
	if !emailRule.MatchString(email) {
		invalid("email")
	}
	pass := str(in["password"])
	n := utf8.RuneCountInString(pass)
	if n == 0 || n > 128 || create && (n < 10 || strings.TrimSpace(pass) == "") {
		invalid("password")
	}
	out := M{"email": email, "password": pass}
	if create {
		out["username"] = text(in["username"], "username", 2, 32)
	}
	return out
}

// Preserve 0.8.x password hashes on in-place upgrades.
func passwordHash(pass, salt string) string {
	select {
	case hashSlots <- struct{}{}:
		defer func() { <-hashSlots }()
	default:
		fail(429, "rate_limited", "Try again later.")
	}
	if salt == "" {
		salt = randomHex(16)
	}
	key, err := scrypt.Key([]byte(pass), []byte(salt), 32768, 8, 3, 64)
	if err != nil {
		panic(err)
	}
	return salt + ":" + hex.EncodeToString(key)
}
func sameString(a, b string) bool {
	return subtle.ConstantTimeCompare([]byte(hashString(a)), []byte(hashString(b))) == 1
}
func cookieName(c *C, name string) string {
	if strings.HasPrefix(c.Origin, "https://") {
		return "__Host-" + name
	}
	return name
}
func writeCookie(c *C, name, value string, age int) {
	http.SetCookie(c.W, &http.Cookie{Name: cookieName(c, name), Value: value, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: strings.HasPrefix(c.Origin, "https://"), MaxAge: age})
}
func readCookie(c *C, name string) string {
	value, e := c.R.Cookie(cookieName(c, name))
	if e != nil || len(value.Value) != 64 {
		return ""
	}
	if _, e = hex.DecodeString(value.Value); e != nil {
		return ""
	}
	return value.Value
}
func sessionUser(c *C) M {
	v := readCookie(c, "oswiigo_session")
	if v == "" {
		return nil
	}
	row := c.DB.One("SELECT u.id,u.name,u.role,u.language FROM users u JOIN sessions s ON u.id=s.user_id WHERE s.digest=? AND s.expires_at>? AND u.banned=0", hashString(v), time.Now().UnixMilli())
	if row != nil {
		row["membership"] = membership(c.DB, num(row["id"]))
	}
	return row
}
func issueSession(c *C, id int64) {
	t := time.Now().UnixMilli()
	db := c.DB
	db.Exec("DELETE FROM sessions WHERE expires_at<=?", t)
	if old := readCookie(c, "oswiigo_session"); old != "" {
		db.Exec("DELETE FROM sessions WHERE digest=?", hashString(old))
	}
	token := ""
	age := -1
	c.User = nil
	if id > 0 {
		age = 14 * 24 * 3600
		token = randomHex(32)
		db.Exec("INSERT INTO sessions(digest,user_id,expires_at) VALUES(?,?,?)", hashString(token), id, t+int64(age)*1000)
		for i, r := range db.All("SELECT digest FROM sessions WHERE user_id=? ORDER BY expires_at DESC,digest DESC", id) {
			if i >= 12 {
				db.Exec("DELETE FROM sessions WHERE digest=?", r["digest"])
			}
		}
		c.User = db.One("SELECT id,name,role,language FROM users WHERE id=?", id)
		c.User["membership"] = membership(db, id)
	}
	c.After = append(c.After, func() { writeCookie(c, "oswiigo_session", token, age) })
}
func clientAddr(r *http.Request) string {
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	// Keep existing deployments' explicit trusted-proxy policy.
	if trusted := os.Getenv("TRUST_PROXY_IP"); trusted != "" {
		if net.ParseIP(ip).Equal(net.ParseIP(trusted)) && net.ParseIP(ip) != nil {
			if addr := net.ParseIP(r.Header.Get("X-Real-IP")); addr != nil {
				return addr.String()
			}
		}
		return ip
	}
	// A hop count requires a network boundary that prevents direct connections.
	if n, e := strconv.Atoi(os.Getenv("TRUST_PROXY_HOPS")); e == nil && n > 0 && n <= 10 {
		list := strings.Split(r.Header.Get("X-Forwarded-For"), ",")
		if len(list) >= n {
			if addr := net.ParseIP(strings.TrimSpace(list[len(list)-n])); addr != nil {
				return addr.String()
			}
		}
	}
	return ip
}

type bucket struct {
	n   int
	end time.Time
}
type challenge struct {
	client, answer string
	end            time.Time
}
type guards struct {
	mu         sync.Mutex
	hits       map[string]bucket
	challenges map[string]challenge
	last       time.Time
}

func newGuards() *guards {
	return &guards{hits: map[string]bucket{}, challenges: map[string]challenge{}}
}
func (g *guards) clean(t time.Time) {
	if t.Sub(g.last) < time.Second*5 {
		return
	}
	g.last = t
	for k, b := range g.hits {
		if !t.Before(b.end) {
			delete(g.hits, k)
		}
	}
	for k, v := range g.challenges {
		if !t.Before(v.end) {
			delete(g.challenges, k)
		}
	}
}
func limited(c *C, d time.Duration) {
	s := max(1, int(d.Seconds())+1)
	c.W.Header().Set("Retry-After", strconv.Itoa(s))
	fail(429, "rate_limited", "Too many attempts. Try again later.")
}
func (g *guards) hit(c *C, key string, limit int, d time.Duration) {
	g.mu.Lock()
	defer g.mu.Unlock()
	t := time.Now()
	g.clean(t)
	b := g.hits[key]
	if !t.Before(b.end) {
		if len(g.hits) >= 20000 {
			limited(c, time.Minute)
		}
		b = bucket{end: t.Add(d)}
	}
	if b.n >= limit {
		limited(c, b.end.Sub(t))
	}
	b.n++
	g.hits[key] = b
}
func (g *guards) code(c *C) M {
	ip := clientAddr(c.R)
	g.hit(c, "challenge:"+ip, 45, time.Minute)
	owner := readCookie(c, "oswiigo_challenge")
	if owner == "" {
		owner = randomHex(32)
		writeCookie(c, "oswiigo_challenge", owner, 1800)
	}
	g.hit(c, "browser:"+owner, 16, time.Minute)
	id := randomHex(24)
	digits := captcha.RandomDigits(5)
	answer := make([]byte, 5)
	for i, d := range digits {
		answer[i] = '0' + d
	}
	t := time.Now()
	end := t.Add(3 * time.Minute)
	g.mu.Lock()
	if len(g.challenges) >= 1000 {
		g.mu.Unlock()
		limited(c, time.Minute)
	}
	g.challenges[id] = challenge{ip + ":" + owner, hashString(id + string(answer)), end}
	g.mu.Unlock()
	var img, aud bytes.Buffer
	if _, e := captcha.NewImage(id, digits, 180, 64).WriteTo(&img); e != nil {
		panic(e)
	}
	if _, e := captcha.NewAudio(id, digits, "en").WriteTo(&aud); e != nil {
		panic(e)
	}
	return M{"id": id, "image": "data:image/png;base64," + base64.StdEncoding.EncodeToString(img.Bytes()), "audio": "data:audio/wav;base64," + base64.StdEncoding.EncodeToString(aud.Bytes()), "expiresAt": end.UnixMilli(), "serverTime": t.UnixMilli()}
}
func (g *guards) check(c *C, email string) func() {
	ip := clientAddr(c.R)
	owner := readCookie(c, "oswiigo_challenge")
	id := str(c.In["captchaId"])
	value := str(c.In["captcha"])
	g.mu.Lock()
	item, ok := g.challenges[id]
	bound := ok && owner != "" && item.client == ip+":"+owner
	if bound {
		delete(g.challenges, id)
	}
	g.mu.Unlock()
	keys := []string{"auth-ip:" + ip, "auth-browser:" + ip + ":" + owner}
	limits := []int{15, 5, 10, 5}
	valid := bound && time.Now().Before(item.end) && sameString(item.answer, hashString(id+value))
	if valid {
		account := hashString(email)
		keys = append(keys, "account:"+account, "pair:"+ip+":"+account)
	}
	for i, k := range keys {
		g.hit(c, k, limits[i], 10*time.Minute)
	}
	if !valid {
		if id == "" || value == "" {
			fail(403, "captcha_required", "Enter the verification code.", "captcha")
		}
		fail(403, "captcha_invalid", "Get a new code and try again.", "captcha")
	}
	return func() {
		g.mu.Lock()
		defer g.mu.Unlock()
		for _, k := range keys[1:] {
			delete(g.hits, k)
		}
		b := g.hits[keys[0]]
		if b.n > 0 {
			b.n--
			g.hits[keys[0]] = b
		}
	}
}

func (g *guards) auth(c *C) M {
	p := c.R.URL.Path
	g.hit(c, p+":"+clientAddr(c.R), 20, time.Minute)
	var out M
	if p == "/api/logout" {
		c.transact(true, func() { issueSession(c, 0); out = state(c) })
		return out
	}
	registering := p == "/api/register"
	if registering && readSite(c.DB)["registrationMode"] == "closed" {
		fail(403, "registration_closed", "Registration is closed.")
	}
	account := credentials(c.In, registering)
	success := g.check(c, str(account["email"]))
	var id int64
	if registering {
		hash := passwordHash(str(account["password"]), "")
		c.transact(true, func() {
			site := readSite(c.DB)
			invite := authorizeSignup(c, site)
			// Keep NULL for visitors who follow the site default. Recheck the
			// policy in this transaction in case it changed during registration.
			var language any
			if preferred := c.In["language"]; preferred != nil && flag(site["multilingual"]) {
				language = choice(preferred, "language", "en", "zh")
			}
			if c.DB.One("SELECT id FROM users WHERE name_key=? OR email=?", keyOf(str(account["username"])), account["email"]) != nil {
				fail(409, "identity_taken", "Username or email is already registered.")
			}
			id = c.DB.Insert("INSERT INTO users(name,name_key,email,password_hash,role,created_at,language) VALUES(?,?,?,?,?,?,?)",
				account["username"], keyOf(str(account["username"])), account["email"], hash, "member", now(), language)
			if invite > 0 && c.DB.Exec("UPDATE invites SET used_at=?,used_by=? WHERE id=? AND "+inviteActive, now(), id, invite, now()) != 1 {
				badInvite()
			}
			issueSession(c, id)
			out = state(c)
		})
	} else {
		row := c.DB.One("SELECT id,password_hash FROM users WHERE email=?", account["email"])
		expected := str(row["password_hash"])
		salt, _, _ := strings.Cut(expected, ":")
		got := passwordHash(str(account["password"]), salt)
		if !sameString(got, expected) || row == nil {
			fail(401, "invalid_credentials", "Email or password is incorrect.")
		}
		id = num(row["id"])
		c.transact(true, func() {
			current := c.DB.One("SELECT banned,password_hash FROM users WHERE id=?", id)
			if current == nil || current["password_hash"] != expected {
				deny()
			}
			if flag(current["banned"]) {
				fail(403, "banned", "Your account is suspended.")
			}
			issueSession(c, id)
			out = state(c)
		})
	}
	success()
	return out
}

const inviteActive = "used_at IS NULL AND revoked_at IS NULL AND expires_at>?"
const inviteFields = "id,created_at AS createdAt,expires_at AS expiresAt,used_at AS usedAt,revoked_at AS revokedAt"

func badInvite() {
	fail(403, "invalid_invite", "This invitation is invalid or no longer available.", "inviteCode")
}
func authorizeSignup(c *C, site M) int64 {
	mode := site["registrationMode"]
	switch mode {
	case "open":
		return 0
	case "closed":
		fail(403, "registration_closed", "Registration is closed.")
	}
	code := strings.TrimSpace(str(c.In["inviteCode"]))
	if code == "" {
		fail(403, "invite_required", "An invitation code is required.", "inviteCode")
	}
	row := c.DB.One("SELECT id FROM invites WHERE digest=? AND "+inviteActive, hashString(code), now())
	if row == nil {
		badInvite()
	}
	return num(row["id"])
}
func inviteInfo(row M) M {
	switch {
	case row["usedAt"] != nil:
		row["status"] = "used"
	case row["revokedAt"] != nil:
		row["status"] = "revoked"
	case str(row["expiresAt"]) <= now():
		row["status"] = "expired"
	default:
		row["status"] = "active"
	}
	return row
}
func invites(c *C) any {
	needAdmin(c)
	p := c.R.URL.Path
	db := c.DB
	if p == "/api/invites" {
		switch c.R.Method {
		case "GET":
			page := int64(1)
			if c.R.URL.Query().Has("page") {
				page = idOf(c.R.URL.Query().Get("page"), "page")
			}
			if page > 1000000 {
				invalid("page")
			}
			rows := db.All("SELECT "+inviteFields+" FROM invites ORDER BY id DESC LIMIT 100 OFFSET ?", (page-1)*100)
			for _, row := range rows {
				inviteInfo(row)
			}
			return M{"invites": rows, "page": page, "pageSize": 100, "total": db.One("SELECT COUNT(*) AS n FROM invites")["n"]}
		case "POST":
			days := num(defaultVal(c.In, "expiresInDays", 7))
			if days < 1 || days > 365 {
				invalid("expiresInDays")
			}
			b := make([]byte, 24)
			rand.Read(b)
			code := base64.RawURLEncoding.EncodeToString(b)
			h := hashString(code)
			db.Exec("INSERT INTO invites(digest,created_at,expires_at) VALUES(?,?,?)", h, now(), stamp(time.Now().AddDate(0, 0, int(days))))
			return M{"invite": inviteInfo(db.One("SELECT "+inviteFields+" FROM invites WHERE digest=?", h)), "code": code}
		}
	} else if c.R.Method == "DELETE" {
		id := idOf(strings.TrimPrefix(p, "/api/invites/"))
		if db.Exec("UPDATE invites SET revoked_at=? WHERE id=? AND "+inviteActive, now(), id, now()) == 0 {
			fail(409, "invite_unavailable", "This invitation is no longer active.")
		}
		return M{"ok": true}
	}
	missing()
	return nil
}

func writeIdentity(c *C) string {
	if c.User != nil {
		return fmt.Sprint(c.User["id"])
	}
	return clientAddr(c.R)
}
