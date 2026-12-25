package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// A writable public root is never required. The database and the private
// completion marker are authoritative even in read-only containers.
const installer = "/install.html"

func probeDirectory(dir string) bool {
	if os.MkdirAll(dir, 0700) != nil {
		return false
	}
	st, e := os.Lstat(dir)
	if e != nil || !st.IsDir() {
		return false
	}
	f, e := os.CreateTemp(dir, ".check-*")
	if e != nil {
		return false
	}
	defer os.Remove(f.Name())
	_, err := f.WriteString("ok")
	closeErr := f.Close()
	return err == nil && closeErr == nil
}
func privateFile(path, value string) error {
	f, e := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if e != nil {
		return e
	}
	if _, e = f.WriteString(value + "\n"); e == nil {
		e = f.Sync()
	}
	if closeErr := f.Close(); e == nil {
		e = closeErr
	}
	return e
}
func (a *app) loadToken() error {
	if !a.external && os.Getenv("SETUP_TOKEN") == "" {
		return nil
	}
	token := os.Getenv("SETUP_TOKEN")
	if token == "" {
		p := filepath.Join(a.dir, "setup-token")
		if e := privateFile(p, randomHex(32)); e != nil && !errors.Is(e, os.ErrExist) {
			return e
		}
		st, e := os.Lstat(p)
		if e != nil || !st.Mode().IsRegular() || st.Size() > 1024 {
			return errors.New("invalid private setup-token file")
		}
		b, e := os.ReadFile(p)
		if e != nil {
			return e
		}
		token = strings.TrimSpace(string(b))
	}
	if len(token) < 16 {
		return errors.New("SETUP_TOKEN must be at least 16 characters")
	}
	a.token = token
	return nil
}
func (a *app) environment(origin string) M {
	return M{"runtime": "Go " + strings.TrimPrefix(runtime.Version(), "go"), "system": runtime.GOOS + " / " + runtime.GOARCH, "origin": origin, "assets": a.assetsOK, "data": a.dataOK, "media": a.mediaOK, "ready": a.db != nil && a.dataOK && a.mediaOK && a.assetsOK}
}
func (a *app) setupState(c *C) M {
	engine := "sqlite"
	locked := false
	if a.db != nil {
		if a.db.Engine != "" {
			engine = a.db.Engine
		}
		locked = a.db.Locked()
	}
	return M{"installed": false, "database": engine, "databaseLocked": locked, "requiresToken": a.token != "", "site": nil, "edition": "free", "user": nil, "moderation": []M{}, "categories": []M{}, "stats": M{"users": 0, "topics": 0, "replies": 0}, "environment": a.environment(c.Origin)}
}

// Vite compiles the development template into dist. A distribution ships
// just the built page at the root. Never serve or rename the JSX template.
func (a *app) installerFile() string {
	built := filepath.Join(a.root, "dist", "install.html")
	if regular(built) || regular(filepath.Join(a.root, "package.json")) {
		return built
	}
	return filepath.Join(a.root, "install.html")
}
func (a *app) complete() {
	a.token = ""
	// The marker is a second guard against inadvertently resetting an installed site.
	if e := privateFile(filepath.Join(a.dir, "install.lock"), "installed"); e != nil && !errors.Is(e, os.ErrExist) {
		fmt.Fprintln(os.Stderr, "Unable to write install.lock. Database installation guard is active.")
	}
	os.Remove(filepath.Join(a.dir, "setup-token"))
	// Never require write permission to the program directory.
	p := filepath.Join(a.root, "install.html")
	if st, e := os.Lstat(p); e == nil && st.Mode().IsRegular() && p == a.installerFile() {
		if _, e = os.Lstat(p + ".disabled"); errors.Is(e, os.ErrNotExist) {
			_ = os.Rename(p, p+".disabled")
		}
	}
	a.stop = startBilling(a.db, a.dir)
}
func (a *app) install(c *C) M {
	if a.ready() {
		fail(409, "already_installed", "The forum is already installed.")
	}
	if a.db == nil || !a.assetsOK {
		fail(503, "setup_blocked", "Complete the server checks first.")
	}
	a.g.hit(c, "setup:"+clientAddr(c.R), 15, time.Minute)
	if a.token != "" && !sameString(a.token, str(c.In["token"])) {
		fail(403, "invalid_token", "Check the setup token.", "token")
	}
	d, ok := c.In["database"].(M)
	if !ok && c.In["database"] != nil {
		invalid("database")
	}
	if d != nil {
		engine := choice(d["engine"], "engine", "sqlite", "postgresql", "mysql")
		if engine != "sqlite" && !strings.HasPrefix(c.Origin, "https://") && !loopback(c.R.Host) {
			fail(400, "invalid_database", "Use HTTPS for database credentials.")
		}
	}
	if c.R.URL.Path == "/api/setup/database" {
		return c.DB.TestConnection(d)
	}
	site := siteFields(c.In)
	admin := credentials(c.In, true)
	id := c.DB.Install(d, site, admin, passwordHash(str(admin["password"]), ""))
	if id < 1 {
		fail(409, "already_installed", "The forum is already installed.")
	}
	a.complete()
	var result M
	c.transact(true, func() { issueSession(c, id); result = state(c) })
	return result
}
func statusPage(c *C, code int, title, copy, link, label string) {
	c.W.Header().Set("Content-Type", "text/html; charset=utf-8")
	c.W.Header().Set("Cache-Control", "no-store")
	c.W.WriteHeader(code)
	if c.R.Method == "HEAD" {
		return
	}
	// Only constant, server-supplied strings are permitted here.
	io.WriteString(c.W, `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>`+title+`</title><style>body{margin:0 auto;padding:12vh 6vw;max-width:34rem;font:16px/1.6 system-ui,sans-serif;color:#152040}b,a{color:#075cd6}h1{line-height:1.2;letter-spacing:-.04em}p{color:#516282}a{display:inline-block;padding:10px 0}</style><main><b>OswiiGo Forum</b><h1>`+title+`</h1><p>`+copy+`</p><a href="`+link+`">`+label+`</a></main></html>`)
}
