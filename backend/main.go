package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/joho/godotenv"
)

const version = "0.9.0"

type app struct {
	thumbs                              *diceThumb
	gate                                sync.RWMutex
	db                                  *DB
	root, dir, token, origin            string
	external, dataOK, mediaOK, assetsOK bool
	stop                                func()
	g                                   *guards
}

func loopback(host string) bool {
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
}
func insidePath(base, child string) bool {
	rel, e := filepath.Rel(base, child)
	return e == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
func regular(p string) bool {
	st, e := os.Lstat(p)
	return e == nil && st.Mode().IsRegular() && st.Size() > 0
}
func openApp(root, dir, origin, host string) (*app, error) {
	if root == "" || dir == "" || insidePath(filepath.Join(root, "dist"), dir) || insidePath(dir, root) {
		return nil, errors.New("use a separate private DATA_DIR outside dist")
	}
	if origin != "" {
		u, err := url.Parse(origin)
		if err != nil || u.Hostname() == "" || u.User != nil || !(u.Scheme == "https" || u.Scheme == "http") || u.RawQuery != "" || u.Fragment != "" || u.ForceQuery || u.Path != "" && u.Path != "/" {
			return nil, errors.New("set PUBLIC_ORIGIN to the complete website origin without a path")
		}
		origin = u.Scheme + "://" + strings.ToLower(u.Host)
	}
	a := &app{root: root, dir: dir, origin: origin, external: origin != "" || !loopback(host), g: newGuards(), thumbs: newDiceThumb()}
	a.assetsOK = regular(filepath.Join(root, "dist", "index.html"))
	a.dataOK = probeDirectory(dir)
	a.mediaOK = a.dataOK && probeDirectory(filepath.Join(dir, "media"))
	_, markerErr := os.Lstat(filepath.Join(dir, "install.lock"))
	marked := !errors.Is(markerErr, os.ErrNotExist)
	if !a.dataOK || !a.mediaOK {
		if marked {
			return nil, errors.New("cannot access installed DATA_DIR or media; check directory ownership and permissions")
		}
		return a, nil
	}
	db, err := openDB(dir)
	if err != nil {
		return nil, err
	}
	a.db = db
	if a.ready() {
		a.complete()
		return a, nil
	}
	if marked {
		db.Close()
		return nil, errors.New("installation marker found but database not ready; restore the matching data and configuration")
	}
	if !regular(a.installerFile()) {
		db.Close()
		return nil, errors.New("no installer and no installed forum; check the DATA_DIR mount and release files")
	}
	if err = a.loadToken(); err != nil {
		db.Close()
		return nil, err
	}
	return a, nil
}
func (a *app) close() {
	if a.stop != nil {
		a.stop()
	}
	if a.db != nil {
		_ = a.db.Close()
	}
}
func (a *app) ready() bool { return a.db != nil && a.db.Installed() }
func (c *C) transact(write bool, fn func()) {
	original := c.DB
	run := original.Read
	if write {
		run = original.Tx
	}
	run(func(tx *DB) {
		c.DB = tx
		defer func() { c.DB = original }()
		c.User = sessionUser(c)
		fn()
	})
}
func reply(w http.ResponseWriter, status int, body any) {
	data, err := json.Marshal(body)
	if err != nil {
		panic(err)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(data)
}
func handleFailure(w http.ResponseWriter) {
	value := recover()
	if value == nil {
		return
	}
	if value == http.ErrAbortHandler {
		panic(value)
	}
	e, ok := value.(apiError)
	if !ok {
		e = apiError{500, "internal", "The server could not complete this request.", ""}
		if isUnique(value) {
			e = apiError{409, "conflict", "This record already exists.", ""}
		} else if _, sqlError := value.(dbFault); sqlError || value == errDBOffline || value == errDBIdentity || value == context.DeadlineExceeded {
			e = apiError{503, "database_unavailable", "The database is temporarily unavailable.", ""}
		}
		log.Printf("Request failed (%T, HTTP %d)", value, e.Status)
	}
	if e.Status == 503 {
		w.Header().Set("Retry-After", "2")
	}
	body := M{"message": e.Message, "error": e.Code}
	if e.Field != "" {
		body["field"] = e.Field
	}
	reply(w, e.Status, body)
}

var staticName = regexp.MustCompile(`^/(assets|fonts|avatars)/[a-zA-Z0-9_./-]+\.(css|js|woff2?|png|webp|svg|jpg|ico)$`)

func assetPath(p string) bool {
	return !strings.Contains(p, "..") && !strings.Contains(p, "/.") && (p == "/favicon.svg" || staticName.MatchString(p))
}
func servePublic(c *C, file string) {
	if c.R.Method != "GET" && c.R.Method != "HEAD" || !regular(file) {
		missing()
	}
	http.ServeFile(c.W, c.R, file)
}
func (a *app) page(c *C) {
	p := c.R.URL.Path
	if c.R.Method != "GET" && c.R.Method != "HEAD" {
		missing()
	}
	if assetPath(p) {
		if strings.HasPrefix(p, "/assets/") {
			c.W.Header().Set("Cache-Control", "public,max-age=31536000,immutable")
		}
		servePublic(c, filepath.Join(a.root, "dist", p))
		return
	}
	if p == installer {
		if a.ready() {
			statusPage(c, 410, "Installation is complete", "The installer is disabled for this forum.", "/", "Open forum")
			return
		}
		if !a.assetsOK {
			statusPage(c, 503, "Application files missing", "Restore the dist folder from the release and restart the service.", installer, "Retry")
			return
		}
		servePublic(c, a.installerFile())
		return
	}
	if p != "/" && p != "/index.html" && p != "/console" && !strings.HasPrefix(p, "/console/") {
		missing()
	}
	if !a.ready() {
		statusPage(c, 503, "Installation required", "The forum will open after the server administrator completes setup.", installer, "Open installer")
		return
	}
	if p == "/index.html" {
		http.Redirect(c.W, c.R, "/", http.StatusFound)
		return
	}
	servePublic(c, filepath.Join(a.root, "dist", "index.html"))
}
func (a *app) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	defer handleFailure(w)
	h := w.Header()
	h.Set("Cache-Control", "private, no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Content-Security-Policy", "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; form-action 'self'")
	p := r.URL.Path
	if strings.Contains(p, "\\") || strings.Contains(p, "//") || strings.Contains(p, "..") || strings.ContainsRune(p, 0) {
		missing()
	}
	host := strings.ToLower(r.Host)
	if !a.external && (!loopback(host) || !loopback(r.RemoteAddr)) {
		deny()
	}
	origin := a.origin
	if origin == "" {
		origin = "http://" + host
	} else if !strings.HasSuffix(origin, "://"+host) {
		fail(421, "invalid_origin", "Use the configured host and forward the original Host header.")
	}
	write := r.Method != "GET" && r.Method != "HEAD"
	hook := r.Method == "POST" && webhookRequest(p)
	if write && !hook {
		fetch := r.Header.Get("Sec-Fetch-Site")
		if r.Header.Get("Origin") != origin || fetch != "" && fetch != "same-origin" && fetch != "none" {
			fail(403, "invalid_origin", "Use the configured forum origin.")
		}
	}
	if strings.HasPrefix(p, "/avatars/dice-thumb/") {
		a.thumbs.ServeHTTP(w, r)
		return
	}
	c := &C{R: r, W: w, Dir: a.dir, Origin: origin, In: M{}}
	api := strings.HasPrefix(p, "/api/")
	// Never wait for a client's request body under the single-use setup lock.
	if api && write && p != "/api/media" {
		limit := int64(128 << 10)
		if hook {
			limit = 1 << 20
		} else if p == "/api/logo" || p == "/api/me/avatar" {
			limit = 700 << 10
		}
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
		if err != nil {
			fail(413, "too_large", "Request too large.")
		}
		c.Raw = raw
		if !hook && len(raw) > 0 {
			typ, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if typ != "application/json" {
				fail(415, "invalid_type", "Send JSON.")
			}
			if json.Unmarshal(raw, &c.In) != nil || c.In == nil {
				fail(400, "invalid_json", "Invalid request.")
			}
		}
	}
	if write && !a.ready() && (p == "/api/setup" || p == "/api/setup/database") {
		a.gate.Lock()
		defer a.gate.Unlock()
	} else {
		a.gate.RLock()
		defer a.gate.RUnlock()
	}
	if !api {
		a.page(c)
		return
	}
	if a.db != nil {
		c.DB = a.db.WithContext(r.Context())
	}
	result := a.route(c, write)
	for _, action := range c.After {
		action()
	}
	if result != nil {
		reply(w, 200, result)
	}
}
func (a *app) route(c *C, write bool) any {
	r := c.R
	p := r.URL.Path
	if p == "/api/health" && !write {
		if c.DB == nil || a.ready() && c.DB.Ping() != nil {
			panic(errDBOffline)
		}
		return M{"ok": true, "installed": a.ready(), "version": version}
	}
	if p == "/api/setup" || strings.HasPrefix(p, "/api/setup/") {
		if a.ready() {
			fail(409, "already_installed", "Installation is complete.")
		}
		if p == "/api/setup/environment" && !write {
			return a.environment(c.Origin)
		}
		if (p == "/api/setup" || p == "/api/setup/database") && r.Method == "POST" {
			return a.install(c)
		}
		missing()
	}
	if !a.ready() {
		if p == "/api/state" && !write {
			return a.setupState(c)
		}
		fail(409, "not_installed", "Complete installation first.")
	}
	if p == "/api/auth/challenge" && !write {
		return a.g.code(c)
	}
	if r.Method == "POST" && (p == "/api/login" || p == "/api/register" || p == "/api/logout") {
		result := a.g.auth(c)
		attachAvatars(c.DB, result)
		return result
	}
	if p == "/api/media" && r.Method == "POST" {
		c.User = sessionUser(c)
		needUser(c)
		a.g.hit(c, "media:"+writeIdentity(c), 32, time.Minute)
		return upload(c)
	}
	if !write && strings.HasPrefix(p, "/api/media/") {
		serveMedia(c, strings.TrimPrefix(p, "/api/media/"))
		return nil
	}
	if !write && (strings.HasPrefix(p, "/api/logo/") || strings.HasPrefix(p, "/api/avatar/")) {
		serveIcon(c)
		return nil
	}
	if isFull {
		if result, ok := extraRoute(c, a.g); ok {
			return result
		}
	}
	if write {
		c.User = sessionUser(c)
		a.g.hit(c, "write:"+writeIdentity(c), 90, time.Minute)
		if p == "/api/logo" || p == "/api/me/avatar" {
			a.g.hit(c, p+":"+writeIdentity(c), 12, time.Minute)
		}
	}
	var out any
	c.transact(write, func() {
		switch {
		case p == "/api/state" && !write:
			out = state(c)
		case p == "/api/me/language" && r.Method == "PUT":
			needUser(c)
			if !flag(readSite(c.DB)["multilingual"]) {
				fail(403, "language_locked", "The administrator has disabled language selection.")
			}
			var lang any
			if value, exists := c.In["language"]; !exists {
				invalid("language")
			} else if value != nil {
				lang = choice(value, "language", "en", "zh")
			}
			c.DB.Exec("UPDATE users SET language=? WHERE id=?", lang, c.User["id"])
			out = M{"language": lang}
		case p == "/api/me/avatar" || p == "/api/logo":
			out = changeIcon(c)
		case p == "/api/invites" || strings.HasPrefix(p, "/api/invites/"):
			out = invites(c)
		default:
			out = forumRoute(c)
		}
		attachAvatars(c.DB, out)
	})
	return out
}
func main() {
	root, err := os.Getwd()
	if err != nil {
		log.Fatal(err)
	}
	if regular(filepath.Join(root, ".env")) {
		if godotenv.Load(filepath.Join(root, ".env")) != nil {
			log.Fatal("Invalid .env configuration")
		}
	}
	host, port, dir := os.Getenv("HOST"), os.Getenv("PORT"), os.Getenv("DATA_DIR")
	if host == "" {
		host = "127.0.0.1"
	}
	if port == "" {
		port = "4180"
	}
	if n, e := strconv.Atoi(port); e != nil || n < 1 || n > 65535 {
		log.Fatal("Invalid PORT")
	}
	if dir == "" {
		dir = "data"
	}
	dir, err = filepath.Abs(dir)
	if err != nil {
		log.Fatal(err)
	}
	a, err := openApp(root, dir, os.Getenv("PUBLIC_ORIGIN"), host)
	if err != nil {
		log.Fatal(err)
	}
	defer a.close()
	addr := net.JoinHostPort(host, port)
	srv := http.Server{Addr: addr, Handler: a, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 2 * time.Minute, IdleTimeout: 60 * time.Second, WriteTimeout: 3 * time.Minute, MaxHeaderBytes: 32768}
	stop, done := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer done()
	log.Printf("OswiiGo Forum %s listening on %s", version, addr)
	if !a.ready() {
		log.Print("Open /install.html to set up the forum. Keep the private data directory outside the web root.")
	}
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		<-stop.Done()
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()
	if e := srv.ListenAndServe(); e != nil && !errors.Is(e, http.ErrServerClosed) {
		log.Fatal(e)
	}
	<-drained
	fmt.Println("Forum stopped")
}
