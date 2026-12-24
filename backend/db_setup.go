package main

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"time"
)

// Startup, legacy migration and the installer all verify the binding under
// the same directory lease. External databases also take an advisory lock.
func dbLease(dir string) *os.File {
	const name = ".database.guard"
	dbStat(dir, name)
	f, err := os.OpenFile(filepath.Join(dir, name), os.O_RDWR|os.O_CREATE, 0600)
	if err != nil {
		panic(errDBStorage)
	}
	if !dbTryLease(f) {
		f.Close()
		panic(errDBConflict)
	}
	return f
}

func openDB(dir string) (db *DB, err error) {
	defer func() {
		if p := recover(); p != nil {
			db = nil
			switch p {
			case errDBConfig, errDBConflict, errDBIdentity, errDBVersion, errDBStorage:
				err = p.(error)
			default:
				err = errDBOffline
			}
		}
	}()
	dir, err = filepath.Abs(dir)
	if err != nil || os.MkdirAll(dir, 0700) != nil {
		return nil, errDBStorage
	}
	lease := dbLease(dir)
	defer lease.Close()
	cfg, expected := dbSource(dir)
	store := &dbStore{Dir: dir, Engine: "sqlite", preset: cfg}
	if cfg != nil {
		store.Engine = cfg.Engine
	}
	db = &DB{dbStore: store, ctx: context.Background()}
	dbReaders(store.Engine)
	if cfg != nil || dbStat(dir, "forum.sqlite") != nil {
		db.activate(cfg, expected, nil)
	}
	return db, nil
}

func dbAlready() { fail(409, "already_installed", "The forum has already been set up.") }

func dbSetupFailure() {
	if p := recover(); p != nil {
		if _, ok := p.(apiError); ok {
			panic(p)
		}
		switch p {
		case errDBConfig:
			fail(400, "invalid_database", "Check the database settings and TLS mode.", "database")
		case errDBConflict, errDBVersion:
			fail(409, "database_in_use", "Choose an empty database dedicated to this forum.")
		case errDBStorage, errDBIdentity:
			fail(503, "setup_blocked", "Check the data directory permissions and restore the matching database and settings.")
		default:
			fail(503, "database_unavailable", "The forum database is unavailable. Check the connection and try again.")
		}
	}
}

func (db *DB) TestConnection(input M) M {
	db.setup.Lock()
	defer db.setup.Unlock()
	defer dbSetupFailure()
	cfg := db.selection(input)
	ctx, cancel := context.WithTimeout(db.ctx, 12*time.Second)
	defer cancel()
	if cfg == nil {
		// Exercise file creation, the SQLite driver and the WAL directory without
		// creating the forum database or altering an existing installation.
		probe, err := os.CreateTemp(db.Dir, ".db-probe-*")
		if err != nil {
			panic(errDBStorage)
		}
		name := probe.Name()
		defer os.Remove(name)
		defer os.Remove(name + "-wal")
		defer os.Remove(name + "-shm")
		if probe.Close() != nil {
			panic(errDBStorage)
		}
		pool := dbOpenLite(name, false)
		defer pool.Close()
		_, err = pool.ExecContext(ctx, "PRAGMA journal_mode=WAL; CREATE TABLE probe(id INTEGER PRIMARY KEY); INSERT INTO probe VALUES(1)")
		checkDB(err)
		return M{"ok": true, "database": "sqlite"}
	}
	pool, _ := dbOpenRemote(cfg)
	defer pool.Close()
	test := &DB{dbStore: &dbStore{Engine: cfg.Engine}, runner: pool, ctx: ctx}
	if db.preset == nil && dbRemoteObjects(test) {
		panic(errDBConflict)
	}
	test.One("SELECT 1")
	return M{"ok": true, "database": cfg.Engine}
}

type dbSeed struct {
	site, admin M
	hash        string
	wizard      *dbSettings
	id          int64
}

func (db *DB) Install(input, site, admin M, hash string) int64 {
	db.setup.Lock()
	defer db.setup.Unlock()
	defer dbSetupFailure()
	lease := dbLease(db.Dir)
	defer lease.Close()
	cfg := db.selection(input)
	seed := &dbSeed{site: site, admin: admin, hash: hash}
	if db.preset == nil {
		seed.wizard = cfg
	}
	db.activate(cfg, "", seed)
	return seed.id
}

// A transient bootstrap handle is not published to other handlers until
// verification, initial records and any upgrade have committed.
func (db *DB) activate(cfg *dbSettings, expected string, seed *dbSeed) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(db.ctx), 60*time.Second)
	defer cancel()
	target := &dbStore{Dir: db.Dir, Engine: "sqlite"}
	var pool *sql.DB
	var connector *dbConnector
	file := filepath.Join(db.Dir, "forum.sqlite")
	if cfg == nil {
		if dbStat(db.Dir, "forum.sqlite") == nil {
			if expected != "" || seed == nil {
				panic(errDBIdentity)
			}
			f, err := os.OpenFile(file, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0600)
			if err != nil {
				panic(errDBStorage)
			}
			if f.Close() != nil {
				panic(errDBStorage)
			}
		}
		pool = dbOpenLite(file, false)
	} else {
		if f := dbStat(db.Dir, "forum.sqlite"); f != nil && f.Size() != 0 && expected == "" {
			panic(errDBIdentity)
		}
		target.Engine = cfg.Engine
		pool, connector = dbOpenRemote(cfg)
	}
	published := false
	defer func() {
		if !published {
			pool.Close()
		}
	}()
	conn, err := pool.Conn(ctx)
	checkDB(err)
	defer conn.Close()
	var id string
	if cfg == nil {
		id = dbPrepareLite(target, ctx, conn, expected, seed)
		if id != "" && os.Chmod(file, 0600) != nil {
			panic(errDBStorage)
		}
	} else {
		id = dbPrepareRemote(target, ctx, conn, expected, seed)
	}
	if id == "" {
		if expected != "" || seed != nil {
			panic(errDBIdentity)
		}
		return
	}
	if expected == "" && seed == nil {
		dbPersist(db.Dir, target.Engine, id, nil)
	}
	if connector != nil {
		connector.identity.Store(&id)
	}
	reader := pool
	if cfg == nil && dbReaders("sqlite") > 0 {
		reader = dbOpenLite(file, true)
		if err := reader.PingContext(ctx); err != nil {
			reader.Close()
			panic(errDBOffline)
		}
	}
	db.Engine = target.Engine
	db.writer, db.reader, db.id = pool, reader, id
	published = true
	db.installed.Store(true)
}

func (s *dbSeed) apply(db *DB) string {
	id := uuid()
	db.Exec("INSERT INTO forum_installation(id,installation_id) VALUES(1,?)", id)
	db.Exec("INSERT INTO forum_license(id,installation_id) VALUES(1,?)", id)
	site := s.site
	mode := str(site["registrationMode"])
	if mode == "" {
		if flag(site["registrationOpen"]) {
			mode = "open"
		} else {
			mode = "closed"
		}
	}
	registration, multilingual := 1, 1
	if mode == "closed" {
		registration = 0
	}
	if value, ok := site["multilingual"]; ok && !flag(value) {
		multilingual = 0
	}
	db.Exec(`INSERT INTO site(name,description,language,theme,registration_open,registration_mode,multilingual,id)
      VALUES(?,?,?,?,?,?,?,1)`, site["name"], str(site["description"]), site["language"], site["theme"], registration, mode, multilingual)
	categories := [][5]string{
		{"General", "综合讨论", "#3372D6", "Questions, stories and conversations", "交流经验，分享见闻"},
		{"Introductions", "新人报到", "#16866C", "Introduce yourself to the community", "向社区介绍自己"},
		{"Help", "互助问答", "#CD7816", "Ask a question or offer a solution", "提出问题，分享解决方法"},
		{"Feedback", "意见建议", "#8655BD", "Ideas for improving the forum", "一起完善论坛"},
	}
	for _, cat := range categories {
		name, desc := cat[0], cat[3]
		if site["language"] == "zh" {
			name, desc = cat[1], cat[4]
		}
		db.Exec("INSERT INTO categories(name,name_key,description,color) VALUES(?,?,?,?)", name, keyOf(name), desc, cat[2])
	}
	name := str(s.admin["username"])
	if name == "" {
		name = str(s.admin["name"])
	}
	if name == "" || s.hash == "" || str(s.admin["email"]) == "" {
		panic(errDBConfig)
	}
	s.id = db.Insert("INSERT INTO users(name,name_key,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)", name, keyOf(name), s.admin["email"], s.hash, "admin", now())
	if s.id <= 0 {
		panic(errDBIdentity)
	}
	// Persist the identity before COMMIT. If its result is uncertain, a restart
	// must verify this exact installation, never fall back to a new wizard.
	dbPersist(db.Dir, db.Engine, id, s.wizard)
	return id
}
