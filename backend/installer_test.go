package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Exercise the same request handler as the ZIP, with an isolated application
// tree and the default private data directory. No test binds an external port.
type installerFixture struct {
	t                       *testing.T
	root, dir, origin, bind string
	server                  *app
}

func installerTree(t *testing.T, external bool) *installerFixture {
	t.Helper()
	for _, name := range []string{"SETUP_TOKEN", "FORUM_DB", "DATABASE_URL", "FORUM_READ_WORKERS", "TRUST_PROXY_HOPS"} {
		t.Setenv(name, "")
	}
	root := t.TempDir()
	f := &installerFixture{t: t, root: root, dir: filepath.Join(root, "data"), bind: "127.0.0.1"}
	if external {
		f.origin, f.bind = "https://forum.example.test", "0.0.0.0"
	}
	f.write("dist/index.html", "forum shell")
	f.write("dist/assets/app.js", "/* app */")
	f.write("install.html", "ZIP installer")
	f.write(".env", "private configuration")
	t.Cleanup(f.stop)
	return f
}

func (f *installerFixture) write(name, body string) {
	f.t.Helper()
	path := filepath.Join(f.root, name)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		f.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0600); err != nil {
		f.t.Fatal(err)
	}
}

func (f *installerFixture) stop() {
	if f.server != nil {
		f.server.close()
		f.server = nil
	}
}

func (f *installerFixture) start() {
	f.t.Helper()
	f.stop()
	a, err := openApp(f.root, f.dir, f.origin, f.bind)
	if err != nil {
		f.t.Fatal(err)
	}
	f.server = a
}

func (f *installerFixture) request(method, path string, input M) *http.Request {
	f.t.Helper()
	var data []byte
	if input != nil {
		var err error
		data, err = json.Marshal(input)
		if err != nil {
			f.t.Fatal(err)
		}
	}
	origin := f.origin
	if origin == "" {
		origin = "http://127.0.0.1:4180"
	}
	r := httptest.NewRequest(method, origin+path, bytes.NewReader(data))
	if f.origin == "" {
		r.RemoteAddr = "127.0.0.1:36000"
	}
	r.Header.Set("Origin", origin)
	r.Header.Set("Content-Type", "application/json")
	return r
}

func (f *installerFixture) check(r *http.Request, want int) *httptest.ResponseRecorder {
	f.t.Helper()
	rec := httptest.NewRecorder()
	f.server.ServeHTTP(rec, r)
	if rec.Code != want {
		f.t.Fatalf("%s %s: got %d, want %d", r.Method, r.URL.Path, rec.Code, want)
	}
	return rec
}

func (f *installerFixture) api(method, path string, in M, want int) M {
	f.t.Helper()
	rec := f.check(f.request(method, path, in), want)
	var out M
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		f.t.Fatalf("%s: %v", path, err)
	}
	return out
}

func (f *installerFixture) page(path string, want int) string {
	f.t.Helper()
	return f.check(f.request("GET", path, nil), want).Body.String()
}

func installerInput() M {
	return M{"database": M{"engine": "sqlite"}, "username": "Owner", "email": "owner@example.test", "password": randomHex(18)}
}

func (f *installerFixture) disabled() {
	f.t.Helper()
	if body := f.page("/install.html", 410); strings.Contains(body, "ZIP installer") || strings.Contains(body, "dev installer") {
		f.t.Fatal("installer served after setup")
	}
	f.check(f.request("HEAD", "/install.html", nil), 410)
	f.page("/dist/install.html", 404)
	f.page("/install.html.disabled", 404)
	f.api("POST", "/api/setup", installerInput(), 409)
	f.api("POST", "/api/setup/database", nil, 409)
	f.api("GET", "/api/setup/environment", nil, 409)
	if f.page("/", 200) != "forum shell" || f.page("/console", 200) != "forum shell" {
		f.t.Fatal("forum shell not available")
	}
	if !regular(filepath.Join(f.dir, "install.lock")) {
		f.t.Fatal("missing installation marker")
	}
}

func TestInstallerExternalAccessAndRetry(t *testing.T) {
	f := installerTree(t, true)
	f.start()
	for _, path := range []string{"/", "/index.html", "/console", "/console/settings"} {
		if !strings.Contains(f.page(path, 503), "/install.html") {
			t.Fatalf("%s does not link to the installer", path)
		}
	}
	if f.page("/install.html", 200) != "ZIP installer" {
		t.Fatal("wrong installer entry point")
	}
	f.page("/assets/app.js", 200)
	f.api("GET", "/api/topics", nil, 409)
	f.api("POST", "/api/register", nil, 409)
	f.api("POST", "/api/login", nil, 409)
	state := f.api("GET", "/api/state", nil, 200)
	if state["installed"] != false || state["requiresToken"] != true || state["user"] != nil {
		t.Fatal("invalid initial state")
	}
	file := filepath.Join(f.dir, "setup-token")
	tokenBytes, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	token := strings.TrimSpace(string(tokenBytes))
	if len(token) < 16 {
		t.Fatal("missing private token")
	}
	if st, err := os.Stat(file); err != nil || runtime.GOOS != "windows" && st.Mode().Perm()&0077 != 0 {
		t.Fatal("token permissions are too broad")
	}
	for _, path := range []string{"/api/state", "/api/setup/environment", "/install.html"} {
		if strings.Contains(f.page(path, 200), token) {
			t.Fatalf("private token included in %s", path)
		}
	}
	for _, path := range []string{"/data/setup-token", "/setup-token", "/.env", "/dist/index.html", "/assets/../data/setup-token", "/assets/%2e%2e/.env"} {
		f.page(path, 404)
	}
	for _, path := range []string{"/api/setup", "/api/setup/database"} {
		wrong := installerInput()
		wrong["token"] = randomHex(32)
		for _, input := range []M{installerInput(), wrong} {
			if f.api("POST", path, input, 403)["error"] != "invalid_token" {
				t.Fatal("incorrect setup gate")
			}
		}
	}

	input := installerInput()
	input["token"] = token
	r := f.request("POST", "/api/setup", input)
	r.Host = "different.example.test"
	f.check(r, 421)
	for _, origin := range []string{"", "http://forum.example.test", "https://different.example.test"} {
		r = f.request("POST", "/api/setup", input)
		r.Header.Set("Origin", origin)
		f.check(r, 403)
	}
	r = f.request("POST", "/api/setup", input)
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	f.check(r, 403)

	// A successful connection test and a failed final step must both be retryable.
	if f.api("POST", "/api/setup/database", input, 200)["ok"] != true {
		t.Fatal("SQLite probe failed")
	}
	bad := installerInput()
	bad["token"], bad["password"] = token, ""
	f.api("POST", "/api/setup", bad, 400)
	// The filesystem can change between the connection probe and the final
	// commit. A storage error must leave both setup and its token usable.
	conflict := filepath.Join(f.dir, "forum.sqlite")
	if err := os.Mkdir(conflict, 0700); err != nil {
		t.Fatal(err)
	}
	if f.api("POST", "/api/setup", input, 503)["error"] != "setup_blocked" {
		t.Fatal("database path conflict was not reported")
	}
	if err := os.Remove(conflict); err != nil {
		t.Fatal(err)
	}
	if f.api("GET", "/api/state", nil, 200)["installed"] != false {
		t.Fatal("failed setup opened the forum")
	}
	for _, name := range []string{"install.lock", "database.id", "forum.sqlite"} {
		if _, err := os.Stat(filepath.Join(f.dir, name)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("failed setup published %s", name)
		}
	}
	f.start()
	f.page("/install.html", 200)
	res := f.check(f.request("POST", "/api/setup", input), 200)
	cookies := res.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].Secure || !cookies[0].HttpOnly {
		t.Fatal("missing protected administrator session")
	}
	if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("setup token was retained")
	}
	if !regular(filepath.Join(f.root, "install.html.disabled")) || regular(filepath.Join(f.root, "install.html")) {
		t.Fatal("writable ZIP installer was not retired")
	}
	for _, path := range []string{"/data/forum.sqlite", "/data/database.id", "/data/install.lock", "/data/media", "/database.id", "/install.lock", "/.env"} {
		f.page(path, 404)
	}
	f.disabled()
	// Replacing program files during an upgrade must never reopen setup.
	f.write("install.html", "ZIP installer")
	f.start()
	f.disabled()
	r = f.request("GET", "/api/state", nil)
	r.AddCookie(cookies[0])
	var current M
	if err = json.Unmarshal(f.check(r, 200).Body.Bytes(), &current); err != nil {
		t.Fatal(err)
	}
	if current["installed"] != true || current["user"].(M)["role"] != "admin" || num(current["stats"].(M)["users"]) != 1 {
		t.Fatal("setup did not persist exactly one administrator")
	}
}

func TestInstallerDirectoryChecksAndMarker(t *testing.T) {
	f := installerTree(t, false)
	// A file in place of the required directory fails reliably even as root.
	f.write("data/media", "blocked")
	f.start()
	f.page("/install.html", 200)
	env := f.api("GET", "/api/setup/environment", nil, 200)
	if env["media"] != false || env["ready"] != false {
		t.Fatal("invalid media directory did not block setup")
	}
	if f.api("POST", "/api/setup", installerInput(), 503)["error"] != "setup_blocked" {
		t.Fatal("wrong setup failure")
	}
	if err := os.Remove(filepath.Join(f.dir, "media")); err != nil {
		t.Fatal(err)
	}
	f.start()
	if f.api("GET", "/api/setup/environment", nil, 200)["ready"] != true {
		t.Fatal("corrected permissions not recognized")
	}
	f.api("POST", "/api/setup", installerInput(), 200)
	f.disabled()
	f.stop()
	// Simulate a mount containing only the completion marker. Preserve the
	// original data for recovery; do not initialize a replacement database.
	f.write("install.html", "ZIP installer")
	for _, name := range []string{"forum.sqlite", "database.id"} {
		path := filepath.Join(f.dir, name)
		if err := os.Rename(path, path+".saved"); err != nil {
			t.Fatal(err)
		}
	}
	if app, err := openApp(f.root, f.dir, f.origin, f.bind); err == nil {
		app.close()
		t.Fatal("installation marker did not prevent a fresh setup")
	}
	for _, name := range []string{"forum.sqlite", "database.id"} {
		path := filepath.Join(f.dir, name)
		if err := os.Rename(path+".saved", path); err != nil {
			t.Fatal(err)
		}
	}
	f.start()
	f.disabled()
}

func TestInstallerLocalRace(t *testing.T) {
	f := installerTree(t, false)
	f.start()
	if f.api("GET", "/api/state", nil, 200)["requiresToken"] != false {
		t.Fatal("unexpected local token requirement")
	}
	r := f.request("POST", "/api/setup", installerInput())
	r.RemoteAddr = "192.0.2.42:51000"
	f.check(r, 403)
	r = f.request("POST", "/api/setup", installerInput())
	r.Host = "foreign.example.test"
	f.check(r, 403)

	const attempts = 6
	type result struct {
		status int
		name   string
	}
	results := make(chan result, attempts)
	start := make(chan struct{})
	for i := range attempts {
		body := installerInput()
		name := fmt.Sprintf("Community %d", i)
		body["name"] = name
		req := f.request("POST", "/api/setup", body)
		go func() {
			<-start
			rec := httptest.NewRecorder()
			f.server.ServeHTTP(rec, req)
			results <- result{rec.Code, name}
		}()
	}
	close(start)
	winner := ""
	for range attempts {
		res := <-results
		switch res.status {
		case 200:
			if winner != "" {
				t.Error("multiple setups succeeded")
			}
			winner = res.name
		case 409:
		default:
			t.Errorf("unexpected concurrent setup status %d", res.status)
		}
	}
	if winner == "" {
		t.Fatal("no setup succeeded")
	}
	f.start()
	f.disabled()
	state := f.api("GET", "/api/state", nil, 200)
	if state["site"].(M)["name"] != winner || num(state["stats"].(M)["users"]) != 1 || state["user"] != nil {
		t.Fatal("unexpected state after concurrent installation")
	}
}

func TestInstallerReadOnlyDevelopmentBuild(t *testing.T) {
	f := installerTree(t, false)
	f.write("package.json", "{}")
	if a, err := openApp(f.root, f.dir, f.origin, f.bind); err == nil {
		a.close()
		t.Fatal("unbuilt development template accepted as a ZIP installer")
	}
	f.write("dist/install.html", "dev installer")
	path := filepath.Join(f.root, "dist", "install.html")
	if err := os.Chmod(path, 0400); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(path, 0600) })
	if runtime.GOOS != "windows" {
		dist := filepath.Dir(path)
		if err := os.Chmod(dist, 0500); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(dist, 0700) })
	}
	f.start()
	if f.page("/install.html", 200) != "dev installer" {
		t.Fatal("built installer should take precedence over source HTML")
	}
	f.api("POST", "/api/setup", installerInput(), 200)
	if !regular(path) || !regular(filepath.Join(f.root, "install.html")) {
		t.Fatal("development installation changed source or build files")
	}
	f.disabled()
	f.start()
	f.disabled()
}
