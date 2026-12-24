package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"github.com/go-sql-driver/mysql"
	"github.com/jackc/pgx/v5/pgconn"
	"modernc.org/sqlite"
)

// A handle is cheap to copy per request. Only the shared store owns connections.
// The installer publishes the pools and identity before marking it ready.
type dbStore struct {
	Engine, Dir    string
	setup          sync.Mutex
	installed      atomic.Bool
	closed         atomic.Bool
	writer, reader *sql.DB
	id             string
	preset         *dbSettings
}

type dbRunner interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

type DB struct {
	*dbStore
	ctx    context.Context
	runner dbRunner
	tx     *sql.Tx
}

func (db *DB) WithContext(ctx context.Context) *DB {
	c := *db
	c.ctx = ctx
	return &c
}

func (db *DB) Installed() bool { return db.installed.Load() }
func (db *DB) Locked() bool    { return db.Installed() || db.preset != nil }
func (db *DB) Close() error {
	db.setup.Lock()
	defer db.setup.Unlock()
	if db.closed.Swap(true) {
		return nil
	}
	var err error
	if db.reader != nil && db.reader != db.writer {
		err = db.reader.Close()
	}
	if db.writer != nil {
		err = errors.Join(err, db.writer.Close())
	}
	return err
}

func (db *DB) Ping() error {
	if db.closed.Load() {
		return errDBOffline
	}
	if !db.Installed() {
		return nil
	}
	ctx, cancel := context.WithTimeout(db.ctx, 4*time.Second)
	defer cancel()
	if err := db.writer.PingContext(ctx); err != nil {
		return errDBOffline
	}
	return nil
}

var (
	errDBOffline  = errors.New("database unavailable, check the server and connection settings")
	errDBConflict = errors.New("database already in use, choose an empty forum database")
	errDBIdentity = errors.New("database does not match this installation, restore the matching database and data directory")
	errDBConfig   = errors.New("invalid database settings, check the engine, host, credentials and TLS configuration")
	errDBVersion  = errors.New("unknown or incomplete database schema, use a compatible release and a complete backup")
	errDBStorage  = errors.New("cannot access the private database files, check the data directory and permissions")
)

// Driver errors may include credentials, SQL or parts of submitted content.
// Keep only a category and a code for logging and for unique-key handlers.
type dbFault struct {
	code   string
	unique bool
}

func (e dbFault) Error() string { return "database operation failed (" + e.code + ")" }
func isUnique(v any) bool {
	e, ok := v.(dbFault)
	return ok && e.unique
}

func checkDB(err error) {
	if err == nil {
		return
	}
	var pg *pgconn.PgError
	var my *mysql.MySQLError
	var lite *sqlite.Error
	switch {
	case errors.As(err, &pg):
		panic(dbFault{pg.Code, pg.Code == "23505"})
	case errors.As(err, &my):
		panic(dbFault{fmt.Sprintf("mysql-%d", my.Number), my.Number == 1062})
	case errors.As(err, &lite):
		panic(dbFault{fmt.Sprintf("sqlite-%d", lite.Code()), lite.Code() == 2067 || lite.Code() == 1555})
	default:
		panic(errDBOffline)
	}
}

func (db *DB) connection() dbRunner {
	if db.closed.Load() {
		panic(errDBOffline)
	}
	if db.runner != nil {
		return db.runner
	}
	if !db.Installed() {
		panic(errDBOffline)
	}
	return db.writer
}

// Reads take a repeatable snapshot. SQLite uses a separate read-only pool,
// leaving its single immediate writer free to commit under WAL.
func (db *DB) Read(fn func(*DB)) { db.transaction(true, fn) }
func (db *DB) Tx(fn func(*DB))   { db.transaction(false, fn) }

func (db *DB) transaction(read bool, fn func(*DB)) {
	if db.tx != nil {
		fn(db)
		return
	}
	if db.closed.Load() || !db.Installed() {
		panic(errDBOffline)
	}
	ctx, cancel := context.WithTimeout(db.ctx, 30*time.Second)
	defer cancel()
	pool := db.writer
	opts := &sql.TxOptions{ReadOnly: read}
	if read {
		pool = db.reader
	}
	if db.Engine != "sqlite" {
		if read {
			opts.Isolation = sql.LevelRepeatableRead
		} else {
			opts.Isolation = sql.LevelReadCommitted
		}
	}
	tx, err := pool.BeginTx(ctx, opts)
	checkDB(err)
	defer tx.Rollback()
	scoped := &DB{dbStore: db.dbStore, ctx: ctx, runner: tx, tx: tx}
	// Permission changes, review decisions and media ownership can span several
	// tables. Serialize these changes for this installation, only during writes.
	if !read && db.Engine != "sqlite" {
		row := scoped.One("SELECT installation_id FROM forum_installation WHERE id=1 FOR UPDATE")
		if row["installation_id"] != db.id {
			panic(errDBIdentity)
		}
	}
	fn(scoped)
	checkDB(tx.Commit())
}

func (db *DB) Exec(source string, args ...any) int64 {
	res := db.execResult(source, args)
	n, err := res.RowsAffected()
	checkDB(err)
	return n
}

func (db *DB) execResult(source string, args []any) sql.Result {
	statement, values := db.bind(source, args)
	ctx, cancel := context.WithTimeout(db.ctx, 10*time.Second)
	defer cancel()
	res, err := db.connection().ExecContext(ctx, statement, values...)
	checkDB(err)
	return res
}

func (db *DB) Insert(source string, args ...any) int64 {
	if db.Engine == "postgresql" {
		return num(db.One(source+" RETURNING id", args...)["id"])
	}
	res := db.execResult(source, args)
	n, err := res.LastInsertId()
	checkDB(err)
	return n
}

func (db *DB) One(source string, args ...any) M {
	if db.Engine == "mysql" {
		if insert, fields, ok := dbInviteInsert(source); ok {
			id := db.Insert(insert, args...)
			return db.One("SELECT "+fields+" FROM invites WHERE id=?", id)
		}
	}
	rows := db.collect(source, args, true)
	if len(rows) == 0 {
		return nil
	}
	return rows[0]
}

func (db *DB) All(source string, args ...any) []M { return db.collect(source, args, false) }

func (db *DB) collect(source string, args []any, first bool) []M {
	statement, values := db.bind(source, args)
	ctx, cancel := context.WithTimeout(db.ctx, 10*time.Second)
	defer cancel()
	rows, err := db.connection().QueryContext(ctx, statement, values...)
	checkDB(err)
	defer rows.Close()
	out := []M{}
	var names []string
	var types []*sql.ColumnType
	var vals, dest []any
	for rows.Next() {
		if names == nil {
			names, err = rows.Columns()
			checkDB(err)
			types, err = rows.ColumnTypes()
			checkDB(err)
			if db.Engine == "postgresql" {
				// Keep the driver-owned column metadata immutable.
				names = append([]string(nil), names...)
				dbRestoreAliases(names, source)
			}
			vals = make([]any, len(names))
			dest = make([]any, len(names))
			for i := range vals {
				dest[i] = &vals[i]
			}
		}
		checkDB(rows.Scan(dest...))
		row := make(M, len(names))
		for i, key := range names {
			if key != "rowid" {
				row[key] = dbCell(vals[i], types[i].DatabaseTypeName())
			}
		}
		out = append(out, row)
		if first {
			break
		}
	}
	checkDB(rows.Close())
	checkDB(rows.Err())
	return out
}
