package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// A 0.8.3 forum has both identity records, owner data and schema version 6.
// Use the released DDL directly so the fixture never runs the current installer.
func TestDBSQLiteUpgrade(t *testing.T) {
	dbTestEnv(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "forum.sqlite")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	id := uuid()
	legacy := dbOpenLite(path, false)
	defer legacy.Close()
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := legacy.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	for i := 1; i <= 6; i++ {
		exec(dbDDL("sqlite-" + strconv.Itoa(i)))
	}
	exec("ALTER TABLE payment_orders ADD COLUMN providerMode TEXT NOT NULL DEFAULT 'sandbox'")
	exec("PRAGMA application_id=" + strconv.Itoa(dbSQLiteID))
	exec("PRAGMA user_version=6")
	exec("INSERT INTO forum_installation VALUES(1,?)", id)
	exec("INSERT INTO forum_license(id,installation_id) VALUES(1,?)", id)
	exec("INSERT INTO site(id,name,description,language,theme,registration_open,registration_mode) VALUES(1,'Original','','zh','forest',0,'closed')")
	exec("INSERT INTO categories(name,name_key,description,color) VALUES('Help','help','','#CD7816')")
	for _, name := range []string{"admin", "member"} {
		exec("INSERT INTO users(name,name_key,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)", name, name, name+"@example.test", randomHex(24), name, now())
	}
	exec("INSERT INTO memberships(user_id,expires_at) VALUES(2,'2099-01-01T00:00:00.000Z')")
	exec("INSERT INTO topics(category_id,user_id,title,body,created_at,updated_at) VALUES(1,2,'Migration','旧帖',?,?)", now(), now())
	legacy.Close()
	dbPersist(dir, "sqlite", id, nil)

	db := dbTestOpen(t, dir)
	if !db.Installed() || db.id != id || db.One("PRAGMA user_version")["user_version"] != int64(dbSQLiteVersion) {
		t.Fatal("version or binding changed unexpectedly")
	}
	site := readSite(db)
	if site["name"] != "Original" || site["language"] != "zh" || site["multilingual"] != true || site["registrationMode"] != "closed" {
		t.Fatal("existing site preferences lost")
	}
	row := db.One("SELECT u.language,t.body,m.expires_at FROM users u JOIN topics t ON t.user_id=u.id JOIN memberships m ON m.user_id=u.id WHERE u.id=2")
	if row["language"] != nil || row["body"] != "旧帖" || row["expires_at"] != "2099-01-01T00:00:00.000Z" {
		t.Fatal("existing content or membership lost")
	}
	db.Exec("UPDATE site SET multilingual=0")
	db.Exec("UPDATE users SET language='en' WHERE id=2")
	db.Close()
	restart := dbTestOpen(t, dir)
	if readSite(restart)["multilingual"] != false || restart.One("SELECT language FROM users WHERE id=2")["language"] != "en" {
		t.Fatal("preferences reset after restart")
	}
}

func TestDBWizardBinding(t *testing.T) {
	dbTestEnv(t)
	dir := t.TempDir()
	id := uuid()
	settings := dbSettings{Engine: "postgresql", Host: "db.example.test", Port: 5432, Database: "forum", Username: "owner", Password: uuid(), SSL: "verify-full"}
	dbPersist(dir, settings.Engine, id, &settings)
	saved, binding := dbSource(dir)
	if saved == nil || *saved != settings || binding != id {
		t.Fatal("wizard credentials did not round-trip")
	}
	for _, name := range []string{"database.id", "database.enc", "database.key"} {
		data := dbPrivateFile(dir, name)
		if bytes.Contains(data, []byte(settings.Password)) {
			t.Fatal("credential stored without encryption")
		}
	}
	// The binding is authenticated byte for byte, even if the JSON is still
	// valid and decodes to the same ID.
	original := dbPrivateFile(dir, "database.id")
	if err := os.WriteFile(filepath.Join(dir, "database.id"), append(original, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	if v := dbTestPanic(func() { dbSource(dir) }); v != errDBIdentity {
		t.Fatal("binding corruption was ignored")
	}
}

func TestDBMissingFileCannotReinstall(t *testing.T) {
	dbTestEnv(t)
	dir := t.TempDir()
	db := dbTestOpen(t, dir)
	dbTestInstall(db, nil)
	db.Close()
	path := filepath.Join(dir, "forum.sqlite")
	if err := os.Rename(path, path+".offline"); err != nil {
		t.Fatal(err)
	}
	if stale, err := openDB(dir); err == nil {
		stale.Close()
		t.Fatal("a lost database reopened setup")
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("missing database recreated")
	}
}
