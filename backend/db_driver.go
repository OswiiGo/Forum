package main

import (
	"context"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"database/sql/driver"
	"encoding/pem"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/go-sql-driver/mysql"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
)

func dbReaders(engine string) int {
	n := 4
	if engine == "sqlite" {
		n = 2
	}
	if custom := os.Getenv("FORUM_READ_WORKERS"); custom != "" {
		i, err := strconv.Atoi(custom)
		if err != nil || i < 0 || i > 8 {
			panic(errDBConfig)
		}
		n = i
	}
	return n
}

func dbOpenLite(path string, readOnly bool) *sql.DB {
	path = filepath.ToSlash(path)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	files := url.URL{Scheme: "file", Path: path}
	opts := url.Values{}
	count := 1
	opts.Set("_pragma", "busy_timeout(5000)")
	opts.Add("_pragma", "foreign_keys(ON)")
	opts.Add("_pragma", "trusted_schema(OFF)")
	if readOnly {
		opts.Set("mode", "ro")
		opts.Add("_pragma", "query_only(ON)")
		count = dbReaders("sqlite")
	} else {
		// The file has already been created with 0600. Reconnecting must never
		// recreate a lost database behind the operator's back.
		opts.Set("mode", "rw")
		opts.Set("_txlock", "immediate")
		opts.Add("_pragma", "synchronous(FULL)")
	}
	files.RawQuery = opts.Encode()
	pool, err := sql.Open("sqlite", files.String())
	checkDB(err)
	pool.SetMaxOpenConns(count)
	pool.SetMaxIdleConns(count)
	return pool
}

func dbTLS(s *dbSettings) *tls.Config {
	if s.SSL == "disable" {
		return nil
	}
	c := &tls.Config{ServerName: s.Host, MinVersion: tls.VersionTLS12}
	if f := os.Getenv("DB_SSL_CA_FILE"); f != "" {
		data, err := os.ReadFile(f)
		if err != nil {
			panic(errDBConfig)
		}
		c.RootCAs = x509.NewCertPool()
		if !c.RootCAs.AppendCertsFromPEM(data) {
			panic(errDBConfig)
		}
	}
	return c
}

func dbPostgres(s *dbSettings) driver.Connector {
	// Assign fields directly. A password must never be parsed as part of a DSN
	// and a server supplied by the installer cannot select driver options.
	cfg, err := pgx.ParseConfig("host=localhost user=forum password=unused database=forum port=5432 sslmode=disable")
	if err != nil {
		panic(errDBConfig)
	}
	cfg.Host = s.Host
	cfg.Port = uint16(s.Port)
	cfg.Database = s.Database
	cfg.User = s.Username
	cfg.Password = s.Password
	cfg.TLSConfig = dbTLS(s)
	cfg.Fallbacks = nil
	cfg.ConnectTimeout = 5 * time.Second
	cfg.RuntimeParams = map[string]string{
		"application_name": "OswiiGo Forum", "search_path": "public", "client_encoding": "UTF8",
		"lock_timeout": "5000", "statement_timeout": "7000", "idle_in_transaction_session_timeout": "15000",
	}
	return stdlib.GetConnector(*cfg)
}

func dbMySQL(s *dbSettings) driver.Connector {
	cfg := mysql.NewConfig()
	cfg.Net = "tcp"
	cfg.Addr = net.JoinHostPort(s.Host, strconv.Itoa(s.Port))
	cfg.DBName = s.Database
	cfg.User = s.Username
	cfg.Passwd = s.Password
	cfg.TLS = dbTLS(s)
	cfg.Logger = &mysql.NopLogger{}
	cfg.Timeout = 5 * time.Second
	cfg.ReadTimeout = 10 * time.Second
	cfg.WriteTimeout = 10 * time.Second
	cfg.Params = map[string]string{
		"sql_mode":                 "'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION,ONLY_FULL_GROUP_BY'",
		"innodb_lock_wait_timeout": "5", "max_execution_time": "7000",
	}
	if err := cfg.Apply(mysql.Charset("utf8mb4", "utf8mb4_0900_bin")); err != nil {
		panic(errDBConfig)
	}
	if file := os.Getenv("DB_MYSQL_PUBLIC_KEY_FILE"); cfg.TLS == nil && file != "" {
		data, err := os.ReadFile(file)
		if err != nil {
			panic(errDBConfig)
		}
		block, _ := pem.Decode(data)
		if block == nil {
			panic(errDBConfig)
		}
		key, err := x509.ParsePKIXPublicKey(block.Bytes)
		rsaKey, ok := key.(*rsa.PublicKey)
		if err != nil || !ok {
			panic(errDBConfig)
		}
		// NewConnector copies the server key from mysql's registry.
		cfg.ServerPubKey = uuid()
		mysql.RegisterServerPubKey(cfg.ServerPubKey, rsaKey)
		defer mysql.DeregisterServerPubKey(cfg.ServerPubKey)
	}
	c, err := mysql.NewConnector(cfg)
	if err != nil {
		panic(errDBConfig)
	}
	return c
}

const dbCheckIdentity = "SELECT f.installation_id FROM forum_installation f JOIN forum_license l ON f.id=l.id AND f.installation_id=l.installation_id WHERE f.id=1"

// database/sql may open a new connection after a failover or an idle timeout.
// Validate every replacement against the original identity before use.
type dbConnector struct {
	driver.Connector
	identity atomic.Pointer[string]
}

func (c *dbConnector) Connect(ctx context.Context) (driver.Conn, error) {
	conn, err := c.Connector.Connect(ctx)
	if err != nil {
		return nil, errDBOffline
	}
	expected := c.identity.Load()
	if expected == nil {
		return conn, nil
	}
	if dbMatches(ctx, conn, *expected) {
		return conn, nil
	}
	conn.Close()
	return nil, errDBIdentity
}

func dbMatches(ctx context.Context, conn driver.Conn, id string) bool {
	query, ok := conn.(driver.QueryerContext)
	if !ok {
		return false
	}
	rows, err := query.QueryContext(ctx, dbCheckIdentity, nil)
	if err != nil {
		return false
	}
	defer rows.Close()
	values := make([]driver.Value, 1)
	if rows.Next(values) != nil {
		return false
	}
	switch value := values[0].(type) {
	case []byte:
		return string(value) == id
	case string:
		return value == id
	default:
		return false
	}
}

func dbOpenRemote(s *dbSettings) (*sql.DB, *dbConnector) {
	c := &dbConnector{}
	if s.Engine == "postgresql" {
		c.Connector = dbPostgres(s)
	} else {
		c.Connector = dbMySQL(s)
	}
	count := dbReaders(s.Engine) + 1
	pool := sql.OpenDB(c)
	pool.SetMaxOpenConns(count)
	pool.SetMaxIdleConns(count)
	pool.SetConnMaxIdleTime(3 * time.Minute)
	pool.SetConnMaxLifetime(30 * time.Minute)
	return pool, c
}
