package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func dbTestEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{"FORUM_DB", "DATABASE_URL", "FORUM_READ_WORKERS", "DB_SSL", "DB_SSL_CA_FILE", "DB_MYSQL_PUBLIC_KEY_FILE", "SETUP_TOKEN"} {
		t.Setenv(key, "")
	}
}

func dbTestOpen(t *testing.T, dir string) *DB {
	t.Helper()
	db, err := openDB(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func dbTestInstall(db *DB, settings M) int64 {
	return db.Install(settings, siteFields(M{"name": "DB test", "multilingual": false}), M{"username": "Owner", "email": "owner@example.test"}, randomHex(24))
}

func dbTestPanic(fn func()) (v any) {
	defer func() { v = recover() }()
	fn()
	return nil
}

func dbTestAPIError(t *testing.T, code string, fn func()) {
	t.Helper()
	e := dbTestPanic(fn)
	api, ok := e.(apiError)
	if !ok || api.Code != code {
		t.Fatalf("expected %s, received %T (%s)", code, e, api.Code)
	}
}

func TestDefaultSiteBrand(t *testing.T) {
	dbTestEnv(t)
	if siteFields(M{})["name"] != "OswiiGo Forum" {
		t.Fatal("incorrect default site name")
	}
	db := dbTestOpen(t, t.TempDir())
	dbTestInstall(db, nil)
	for stored, want := range map[string]string{"OsWiiGo Forum": "OswiiGo Forum", "OsWiiGo Forum Club": "OsWiiGo Forum Club"} {
		db.Exec("UPDATE site SET name=? WHERE id=1", stored)
		if readSite(db)["name"] != want || db.One("SELECT name FROM site WHERE id=1")["name"] != stored {
			t.Fatalf("unexpected site name for %q", stored)
		}
	}
}

func TestDBInstallAndReopen(t *testing.T) {
	dbTestEnv(t)
	dir := filepath.Join(t.TempDir(), "store ?+% # 数据")
	db := dbTestOpen(t, dir)
	if db.Installed() || db.Locked() {
		t.Fatal("preinstalled")
	}
	if db.TestConnection(M{"engine": "sqlite"})["database"] != "sqlite" {
		t.Fatal("probe")
	}
	if _, err := os.Stat(filepath.Join(dir, "forum.sqlite")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("probe created persistent storage")
	}
	if dbTestInstall(db, nil) != 1 || !db.Installed() || !db.Locked() {
		t.Fatal("missing initial administrator or binding")
	}
	dbTestAPIError(t, "already_installed", func() { dbTestInstall(db, nil) })
	dbTestAPIError(t, "already_installed", func() { db.TestConnection(nil) })
	dbTestSnapshot(t, db)
	db.Close()
	next := dbTestOpen(t, dir)
	if !next.Installed() || readSite(next)["name"] != "Updated" || readSite(next)["multilingual"] != false {
		t.Fatal("restart failed")
	}
	next.Exec("UPDATE forum_installation SET installation_id=?", uuid())
	next.Close()
	if stale, err := openDB(dir); err == nil {
		stale.Close()
		t.Fatal("opened a mismatched installation")
	}
}

func dbTestSnapshot(t *testing.T, db *DB) {
	t.Helper()
	db.Read(func(tx *DB) {
		before := tx.One("SELECT name FROM site")["name"]
		db.Tx(func(w *DB) { w.Exec("UPDATE site SET name='Updated'") })
		if tx.One("SELECT name FROM site")["name"] != before {
			t.Fatal("read changed inside snapshot")
		}
	})
	e := dbTestPanic(func() {
		db.Tx(func(w *DB) {
			w.Exec("UPDATE site SET name='Uncommitted'")
			w.Tx(func(inner *DB) { inner.Exec("INSERT INTO site SELECT * FROM site") })
		})
	})
	if !isUnique(e) || readSite(db)["name"] != "Updated" {
		t.Fatalf("expected unique-key rollback, got %T", e)
	}
}

func TestDBSetupIsSingleUseAcrossHandles(t *testing.T) {
	dbTestEnv(t)
	dir := t.TempDir()
	a, b := dbTestOpen(t, dir), dbTestOpen(t, dir)
	var wg sync.WaitGroup
	results := make(chan any, 2)
	for _, db := range []*DB{a, b} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			results <- dbTestPanic(func() { dbTestInstall(db, nil) })
		}()
	}
	wg.Wait()
	close(results)
	success := 0
	for result := range results {
		if result == nil {
			success++
			continue
		}
		if err, ok := result.(apiError); !ok || err.Status != 409 {
			t.Fatalf("expected installation conflict: %T", result)
		}
	}
	if success != 1 {
		t.Fatalf("%d successful installations", success)
	}
	if count := dbTestOpen(t, dir).One("SELECT COUNT(*) AS n FROM users")["n"]; count != int64(1) {
		t.Fatal("unexpected owner count")
	}
}

func TestDBUnrelatedDatabaseUntouched(t *testing.T) {
	dbTestEnv(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "forum.sqlite")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	pool := dbOpenLite(path, false)
	if _, err := pool.Exec("CREATE TABLE notes(value TEXT); INSERT INTO notes VALUES('unrelated')"); err != nil {
		t.Fatal(err)
	}
	pool.Close()
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if db, err := openDB(dir); err == nil {
		db.Close()
		t.Fatal("unrelated database accepted")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("unrelated database modified")
	}
}

func TestDBConfigAndParameters(t *testing.T) {
	dbTestEnv(t)
	db := dbTestOpen(t, t.TempDir())
	for _, bad := range []M{
		{}, {"engine": "sqlite", "host": "localhost"},
		{"engine": "mysql", "host": "example.invalid", "port": 3306, "ssl": "disable", "username": "u", "password": uuid(), "database": "forum"},
		{"engine": "postgresql", "host": "localhost", "port": 5432, "ssl": "disable", "username": "u", "password": uuid(), "database": "postgres"},
	} {
		dbTestAPIError(t, "invalid_database", func() { db.TestConnection(bad) })
	}
	for _, engine := range []string{"sqlite", "postgresql", "mysql"} {
		target := &DB{dbStore: &dbStore{Engine: engine}, ctx: context.Background()}
		value := "A ? :q ' text 美"
		stmt, args := target.bind("SELECT ':q?' AS literal WHERE instr(name_key,:q) OR instr(email,:q)", []any{M{"q": value, "unused": true}})
		if len(args) != 2 || args[0] != value || args[1] != value || strings.Contains(stmt, value) || !strings.Contains(stmt, "':q?'") {
			t.Fatal("unsafe parameter compilation")
		}
	}
	t.Setenv("FORUM_DB", "postgresql")
	invalidURI := "postgres://u:" + uuid() + "@remote.invalid/forum?sslmode=disable"
	t.Setenv("DATABASE_URL", invalidURI)
	if _, err := openDB(t.TempDir()); !errors.Is(err, errDBConfig) {
		t.Fatal("unsafe URI accepted")
	}
}
