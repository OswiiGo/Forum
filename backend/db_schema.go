package main

import (
	"context"
	"database/sql"
	"embed"
	"strconv"
	"strings"
	"time"
)

// The same DDL is compiled into both editions. Preserve the previous markers
// and migrations so an upgrade keeps the site, identity, media and members.
//
//go:embed sql/*.sql
var dbSQL embed.FS

// Keep the on-disk schema marker and MySQL lock identity compatible across upgrades.
const dbProductMarker = "OsWiiGo Forum"

const (
	dbSQLiteID       = 0x4f57474f
	dbSQLiteLegacyID = 0x4f574746
	dbSQLiteVersion  = 7
	dbServerVersion  = 5
	dbBasicTables    = "site users sessions categories topics replies likes saves"
	dbJoinTables     = "invites site_logo"
	dbAdminTables    = "moderator_grants media"
	dbSocialTables   = "follows reposts reply_likes review_settings review_queue review_rejections"
	dbOptionalTables = "payment_plans forum_license license_verification payment_orders payment_receipts payment_refunds payment_events"
	dbUnifiedTables  = "memberships forum_installation user_avatars"
)

func dbDDL(path string) string {
	content, err := dbSQL.ReadFile("sql/" + path + ".sql")
	if err != nil {
		panic(errDBVersion)
	}
	return string(content)
}

type dbTables map[string]bool

func dbNames(rows []M) dbTables {
	found := dbTables{}
	for _, row := range rows {
		found[str(row["name"])] = true
	}
	return found
}

func (t dbTables) require(groups ...string) {
	for _, group := range groups {
		for _, table := range strings.Fields(group) {
			if !t[table] {
				panic(errDBVersion)
			}
		}
	}
}

func (t dbTables) identity(db *DB, legacy, unified bool, expected string) string {
	read := func(table string) string {
		if !t[table] {
			return ""
		}
		return str(db.One("SELECT installation_id FROM " + table + " WHERE id=1")["installation_id"])
	}
	original, copy := read("forum_license"), read("forum_installation")
	if legacy {
		original, copy = copy, original
	}
	if !dbIDPattern.MatchString(original) || (copy != "" || unified) && copy != original || (expected != "" && expected != original) {
		panic(errDBIdentity)
	}
	return original
}

func dbPrepareTx(ctx context.Context, db *DB, conn *sql.Conn, fn func(*DB)) {
	tx, err := conn.BeginTx(ctx, nil)
	checkDB(err)
	defer tx.Rollback()
	fn(&DB{dbStore: db.dbStore, ctx: ctx, runner: tx, tx: tx})
	checkDB(tx.Commit())
}

func dbLiteColumn(db *DB, table, column string) bool {
	return dbNames(db.All("PRAGMA table_info(" + table + ")"))[column]
}

func dbLiteStatus(db *DB, expected string) (int, bool, string) {
	v := int(num(db.One("PRAGMA user_version")["user_version"]))
	marker := num(db.One("PRAGMA application_id")["application_id"])
	found := dbNames(db.All("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'"))
	if v == 0 {
		if expected != "" {
			panic(errDBIdentity)
		}
		if marker != 0 || len(found) > 0 || db.One("SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1") != nil {
			panic(errDBVersion)
		}
		return 0, false, ""
	}
	legacy := v == 1 && marker == dbSQLiteLegacyID
	if v < 1 || v > dbSQLiteVersion || (!legacy && ((v >= 6 && marker != dbSQLiteID) || (v < 6 && marker != 0))) {
		panic(errDBVersion)
	}
	found.require(dbBasicTables)
	if legacy || v >= 3 {
		found.require(dbJoinTables)
	}
	if legacy || v >= 4 {
		found.require(dbAdminTables)
	}
	if legacy || v >= 5 {
		found.require(dbSocialTables)
	}
	if legacy {
		found.require("memberships forum_installation")
	}
	if v >= 6 {
		found.require(dbUnifiedTables, dbOptionalTables, "payment_alternates")
	}
	if db.One("SELECT id FROM site WHERE id=1") == nil || ((v >= 2) != dbLiteColumn(db, "topics", "required_plan_id")) {
		panic(errDBVersion)
	}
	if v >= 7 && (!dbLiteColumn(db, "users", "language") || !dbLiteColumn(db, "site", "multilingual")) {
		panic(errDBVersion)
	}
	return v, legacy, found.identity(db, legacy, v >= 6, expected)
}

func dbLiteUpgrade(db *DB, v int, legacy bool, original string) {
	if v >= dbSQLiteVersion {
		return
	}
	if v < 6 {
		if !legacy {
			for step := v + 1; step <= 5; step++ {
				db.Exec(dbDDL("sqlite-" + strconv.Itoa(step)))
			}
		}
		db.Exec(dbDDL("sqlite-6"))
		if legacy {
			db.Exec("ALTER TABLE topics ADD COLUMN required_plan_id INTEGER REFERENCES payment_plans(id)")
		}
		if !dbLiteColumn(db, "payment_orders", "providerMode") {
			db.Exec("ALTER TABLE payment_orders ADD COLUMN providerMode TEXT NOT NULL DEFAULT 'sandbox'")
			db.Exec("UPDATE payment_orders SET providerMode='manual' WHERE provider='admin'")
		}
		if original != "" {
			to := "forum_installation"
			if legacy {
				to = "forum_license"
			}
			db.Exec("INSERT OR IGNORE INTO "+to+"(id,installation_id) VALUES(1,?)", original)
		}
	}
	// Separate statements allow a schema prepared on an older preview build
	// with one of these two columns to retain the existing values.
	if !dbLiteColumn(db, "site", "multilingual") {
		db.Exec("ALTER TABLE site ADD COLUMN multilingual INTEGER NOT NULL DEFAULT 1 CHECK(multilingual IN (0,1))")
	}
	if !dbLiteColumn(db, "users", "language") {
		db.Exec("ALTER TABLE users ADD COLUMN language TEXT CHECK(language IN ('en','zh'))")
	}
	if db.One("PRAGMA foreign_key_check") != nil {
		panic(errDBVersion)
	}
	db.Exec("PRAGMA application_id=" + strconv.Itoa(dbSQLiteID))
	db.Exec("PRAGMA user_version=" + strconv.Itoa(dbSQLiteVersion))
}

// Bootstrap and seed use one BEGIN IMMEDIATE. An unfamiliar disk is rejected
// before WAL mode is changed and checked again with the write lock held.
func dbPrepareLite(store *dbStore, ctx context.Context, conn *sql.Conn, expected string, install *dbSeed) string {
	db := &DB{dbStore: store, ctx: ctx, runner: conn}
	v, _, original := dbLiteStatus(db, expected)
	if v == 0 && install == nil {
		return ""
	}
	if v != 0 && install != nil {
		dbAlready()
	}
	if db.One("PRAGMA journal_mode=WAL")["journal_mode"] != "wal" {
		panic(errDBStorage)
	}
	if v == dbSQLiteVersion {
		return original
	}
	dbPrepareTx(ctx, db, conn, func(tx *DB) {
		current, legacy, id := dbLiteStatus(tx, expected)
		if (current == 0) != (install != nil) {
			panic(errDBConflict)
		}
		dbLiteUpgrade(tx, current, legacy, id)
		if install != nil {
			id = install.apply(tx)
		}
		_, _, original = dbLiteStatus(tx, id)
	})
	return original
}

// PostgreSQL and MySQL reserve the advisory lock only for installation and
// schema checks. Never hold a connection-wide lock during normal operation.
func dbRemoteObjects(db *DB) bool {
	query := "SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() LIMIT 1"
	if db.Engine == "postgresql" {
		query = `SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f','S') LIMIT 1`
	}
	return db.One(query) != nil
}

func dbRemoteTables(db *DB) dbTables {
	schema := "DATABASE()"
	if db.Engine == "postgresql" {
		schema = "'public'"
	}
	return dbNames(db.All("SELECT table_name AS name FROM information_schema.tables WHERE table_schema=" + schema))
}

func dbRemoteColumn(db *DB, table, column string) bool {
	schema := "DATABASE()"
	if db.Engine == "postgresql" {
		schema = "'public'"
	}
	return db.One("SELECT 1 FROM information_schema.columns WHERE table_schema="+schema+" AND table_name=? AND column_name=?", table, column) != nil
}

func dbRemoteMarker(db *DB) {
	const definition = "(id INTEGER PRIMARY KEY CHECK(id=1), product VARCHAR(32) NOT NULL, version INTEGER NOT NULL, installed INTEGER NOT NULL CHECK(installed IN (0,1)))"
	if db.Engine == "postgresql" {
		db.Exec("CREATE TABLE forum_schema " + definition)
		db.Exec("INSERT INTO forum_schema VALUES(1,'" + dbProductMarker + "',0,0)")
	} else {
		db.Exec("CREATE TABLE forum_schema " + definition + " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin AS SELECT 1 AS id, '" + dbProductMarker + "' AS product, 0 AS version, 0 AS installed")
	}
}

func dbRemoteStatus(db *DB, found dbTables, expected string) (int, bool, string) {
	allowed := dbTables{"forum_schema": true, "payment_alternates": true}
	for _, group := range []string{dbBasicTables, dbJoinTables, dbAdminTables, dbSocialTables, dbUnifiedTables, dbOptionalTables} {
		for _, table := range strings.Fields(group) {
			allowed[table] = true
		}
	}
	for table := range found {
		if !allowed[table] {
			panic(errDBVersion)
		}
	}
	found.require("forum_schema")
	row := db.One("SELECT product,version,installed FROM forum_schema WHERE id=1")
	v := int(num(row["version"]))
	legacy := row["product"] == dbProductMarker+" Free"
	if v < 0 || v > dbServerVersion || (!legacy && row["product"] != dbProductMarker) || (legacy && v > 1) {
		panic(errDBVersion)
	}
	if v > 0 {
		found.require(dbBasicTables, dbJoinTables)
		if legacy {
			found.require(dbAdminTables, dbSocialTables, "forum_installation memberships")
		} else {
			found.require(dbOptionalTables)
		}
	}
	if v >= 2 {
		found.require(dbAdminTables, "payment_alternates")
	}
	if v >= 3 {
		found.require(dbSocialTables)
	}
	if v >= 4 {
		found.require(dbUnifiedTables)
	}
	if v >= 5 && (!dbRemoteColumn(db, "site", "multilingual") || !dbRemoteColumn(db, "users", "language")) {
		panic(errDBVersion)
	}
	installed := flag(row["installed"])
	if installed != (found["site"] && db.One("SELECT id FROM site WHERE id=1") != nil) || (v == 0 && installed) {
		panic(errDBVersion)
	}
	if !installed {
		if expected != "" {
			panic(errDBIdentity)
		}
		for _, table := range []string{"users", "forum_installation", "forum_license"} {
			if found[table] && db.One("SELECT id FROM "+table+" LIMIT 1") != nil {
				panic(errDBVersion)
			}
		}
		return v, legacy, ""
	}
	return v, legacy, found.identity(db, legacy, v >= 4, expected)
}

func dbRemoteLink(db *DB) {
	if !dbRemoteColumn(db, "topics", "required_plan_id") {
		db.Exec("ALTER TABLE topics ADD COLUMN required_plan_id BIGINT")
	}
	var constraint M
	if db.Engine == "postgresql" {
		constraint = db.One(`SELECT 1 FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_attribute a ON a.attrelid=c.conrelid AND c.conkey=ARRAY[a.attnum]
      JOIN pg_catalog.pg_attribute b ON b.attrelid=c.confrelid AND c.confkey=ARRAY[b.attnum]
      WHERE c.contype='f' AND c.conrelid='public.topics'::regclass AND a.attname='required_plan_id'
        AND c.confrelid='public.payment_plans'::regclass AND b.attname='id'`)
	} else {
		constraint = db.One(`SELECT 1 FROM information_schema.key_column_usage
      WHERE table_schema=DATABASE() AND table_name='topics' AND column_name='required_plan_id'
        AND referenced_table_schema=DATABASE() AND referenced_table_name='payment_plans' AND referenced_column_name='id'`)
	}
	if constraint == nil {
		db.Exec("ALTER TABLE topics ADD FOREIGN KEY (required_plan_id) REFERENCES payment_plans(id)")
	}
}

func dbRemoteUpgrade(db *DB, found dbTables, v int) {
	// MySQL DDL implicitly commits. Each step is independently resumable; the
	// version is published in the final transaction with the installation ID.
	if v < 4 {
		lookup := "SELECT table_name AS relation_name,index_name AS name FROM information_schema.statistics WHERE table_schema=DATABASE()"
		if db.Engine == "postgresql" {
			lookup = "SELECT tablename AS relation_name,indexname AS name FROM pg_indexes WHERE schemaname='public'"
		}
		indexes := map[string]bool{}
		for _, row := range db.All(lookup) {
			indexes[str(row["relation_name"])+"."+str(row["name"])] = true
		}
		for _, sqlText := range strings.Split(dbDDL(db.Engine), ";") {
			sqlText = strings.TrimSpace(sqlText)
			if sqlText == "" {
				continue
			}
			if strings.HasPrefix(sqlText, "CREATE INDEX ") {
				fields := strings.Fields(sqlText)
				table, _, _ := strings.Cut(fields[4], "(")
				if indexes[table+"."+fields[2]] {
					continue
				}
			}
			check := db.connection()
			_, err := check.ExecContext(db.ctx, sqlText)
			checkDB(err)
		}
		if found["topics"] {
			dbRemoteLink(db)
		}
	}
	if !dbRemoteColumn(db, "site", "multilingual") {
		db.Exec("ALTER TABLE site ADD COLUMN multilingual INTEGER NOT NULL DEFAULT 1 CHECK(multilingual IN (0,1))")
	}
	if !dbRemoteColumn(db, "users", "language") {
		db.Exec("ALTER TABLE users ADD COLUMN language VARCHAR(2) CHECK(language IN ('en','zh'))")
	}
}

func dbPrepareRemote(store *dbStore, ctx context.Context, conn *sql.Conn, expected string, install *dbSeed) string {
	db := &DB{dbStore: store, ctx: ctx, runner: conn}
	acquire := "SELECT GET_LOCK(SHA2(CONCAT('" + dbProductMarker + ":',DATABASE()),256),0) AS held"
	release := "SELECT RELEASE_LOCK(SHA2(CONCAT('" + dbProductMarker + ":',DATABASE()),256))"
	if db.Engine == "postgresql" {
		acquire = "SELECT pg_try_advisory_lock(hashtext(current_database()),188376744) AS held"
		release = "SELECT pg_advisory_unlock(hashtext(current_database()),188376744)"
	}
	if !flag(db.One(acquire)["held"]) {
		panic(errDBConflict)
	}
	defer func() {
		// The connection is discarded if releasing the advisory lock fails.
		unlock, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		_, err := conn.ExecContext(unlock, release)
		checkDB(err)
	}()
	if db.Engine == "postgresql" {
		// PostgreSQL can publish all DDL and seed records atomically. A failed
		// install must leave the empty target usable by a later setup attempt.
		var id string
		dbPrepareTx(ctx, db, conn, func(tx *DB) { id = dbRemoteInit(tx, conn, expected, install) })
		return id
	}
	return dbRemoteInit(db, conn, expected, install)
}

func dbRemoteInit(db *DB, conn *sql.Conn, expected string, install *dbSeed) string {
	fresh := install != nil && install.wizard != nil
	if fresh && dbRemoteObjects(db) {
		panic(errDBConflict)
	}
	found := dbRemoteTables(db)
	if fresh && len(found) > 0 {
		panic(errDBConflict)
	}
	if len(found) == 0 {
		if expected != "" {
			panic(errDBIdentity)
		}
		if install == nil {
			return ""
		}
		dbRemoteMarker(db)
		found["forum_schema"] = true
	}
	v, legacy, id := dbRemoteStatus(db, found, expected)
	if install != nil && id != "" {
		dbAlready()
	}
	if install == nil && id == "" {
		return ""
	}
	if v < dbServerVersion {
		dbRemoteUpgrade(db, found, v)
	}
	if v < dbServerVersion || install != nil {
		commit := func(tx *DB) {
			if id != "" && v < 4 {
				destination := "forum_installation"
				if legacy {
					destination = "forum_license"
				}
				if tx.One("SELECT id FROM "+destination+" WHERE id=1") == nil {
					tx.Exec("INSERT INTO "+destination+"(id,installation_id) VALUES(1,?)", id)
				}
			}
			if install != nil {
				id = install.apply(tx)
			}
			tx.Exec("UPDATE forum_schema SET product='"+dbProductMarker+"',version=?,installed=1 WHERE id=1", dbServerVersion)
			dbRemoteStatus(tx, dbRemoteTables(tx), id)
		}
		if db.tx != nil {
			commit(db)
		} else {
			dbPrepareTx(db.ctx, db, conn, commit)
		}
	}
	return id
}
