package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
)

// The JSON binding and ciphertext layout are shared with 0.8.3. In particular,
// AES-GCM authenticates the exact bytes of database.id, not re-serialized JSON.
type dbBinding struct {
	Version int    `json:"version"`
	Engine  string `json:"engine"`
	ID      string `json:"id"`
	Wizard  bool   `json:"wizard"`
}

type dbSettings struct {
	Engine   string `json:"engine"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Username string `json:"username"`
	Password string `json:"password"`
	Database string `json:"database"`
	SSL      string `json:"ssl"`
}

var (
	dbIDPattern    = regexp.MustCompile(`(?i)^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$`)
	dbNamePattern  = regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,63}$`)
	dbReservedName = regexp.MustCompile(`(?i)^(?:information_schema|mysql|sys|performance_schema|template[01]|postgres|\.\.?)$`)
	dbHostPattern  = regexp.MustCompile(`(?i)^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$`)
	dbBadChars     = regexp.MustCompile(`[\x00-\x1f\x7f]`)
)

func (s *dbSettings) validate() {
	if s.Engine != "mysql" && s.Engine != "postgresql" {
		panic(errDBConfig)
	}
	if s.Port < 1 || s.Port > 65535 || len(s.Host) > 253 ||
		(net.ParseIP(s.Host) == nil && !dbHostPattern.MatchString(s.Host)) ||
		!dbNamePattern.MatchString(s.Database) || dbReservedName.MatchString(s.Database) ||
		s.Username == "" || len(s.Username) > 256 || s.Password == "" || len(s.Password) > 1024 ||
		dbBadChars.MatchString(s.Username+s.Password) {
		panic(errDBConfig)
	}
	switch s.SSL {
	case "":
		s.SSL = "verify-full"
	case "verify-full":
	case "disable":
		if os.Getenv("DB_SSL_CA_FILE") != "" || (s.Host != "127.0.0.1" && s.Host != "::1" && s.Host != "localhost") {
			panic(errDBConfig)
		}
	default:
		panic(errDBConfig)
	}
}

func dbFromEnv() *dbSettings {
	engine := strings.ToLower(os.Getenv("FORUM_DB"))
	if engine == "" || engine == "sqlite" {
		return nil
	}
	address := os.Getenv("DATABASE_URL")
	u, err := url.Parse(address)
	if err != nil || u.User == nil || !strings.HasPrefix(u.Path, "/") || strings.ContainsAny(address, "?#") ||
		(u.Scheme != engine && !(engine == "postgresql" && u.Scheme == "postgres")) {
		panic(errDBConfig)
	}
	port := 5432
	if engine == "mysql" {
		port = 3306
	}
	if u.Port() != "" {
		port, err = strconv.Atoi(u.Port())
		if err != nil {
			panic(errDBConfig)
		}
	}
	password, _ := u.User.Password()
	s := &dbSettings{Engine: engine, Host: u.Hostname(), Port: port, Username: u.User.Username(), Password: password, Database: u.Path[1:], SSL: os.Getenv("DB_SSL")}
	s.validate()
	return s
}

func (db *DB) selection(input M) *dbSettings {
	if db.closed.Load() {
		panic(errDBOffline)
	}
	if db.Installed() || dbStat(db.Dir, "database.id") != nil {
		dbAlready()
	}
	if dbStat(db.Dir, "database.enc") != nil || dbStat(db.Dir, "database.key") != nil {
		panic(errDBIdentity)
	}
	if db.preset != nil {
		if input != nil && (len(input) != 1 || input["engine"] != db.preset.Engine) {
			panic(errDBConfig)
		}
		return db.preset
	}
	if input == nil || (len(input) == 1 && input["engine"] == "sqlite") {
		return nil
	}
	for k := range input {
		switch k {
		case "host", "username", "password", "database", "port", "engine", "ssl":
		default:
			panic(errDBConfig)
		}
	}
	if _, ok := input["port"].(string); ok {
		panic(errDBConfig)
	}
	if v, ok := input["ssl"]; ok && str(v) == "" {
		panic(errDBConfig)
	}
	s := &dbSettings{Engine: str(input["engine"]), Host: str(input["host"]), Port: int(num(input["port"])), Username: str(input["username"]), Password: str(input["password"]), Database: str(input["database"]), SSL: str(input["ssl"])}
	s.validate()
	return s
}

func dbStat(dir, name string) os.FileInfo {
	f, err := os.Lstat(filepath.Join(dir, name))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil || !f.Mode().IsRegular() {
		panic(errDBStorage)
	}
	return f
}

func dbPrivateFile(dir, name string) []byte {
	f := dbStat(dir, name)
	if f == nil || f.Size() > 32768 || (runtime.GOOS != "windows" && f.Mode().Perm()&0077 != 0) {
		panic(errDBIdentity)
	}
	file, err := os.Open(filepath.Join(dir, name))
	if err != nil {
		panic(errDBStorage)
	}
	defer file.Close()
	current, err := file.Stat()
	if err != nil || !os.SameFile(f, current) {
		panic(errDBStorage)
	}
	data, err := io.ReadAll(io.LimitReader(file, 32769))
	if err != nil || int64(len(data)) != f.Size() {
		panic(errDBStorage)
	}
	return data
}

func dbSeal(key []byte) cipher.AEAD {
	if len(key) != 32 {
		panic(errDBIdentity)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		panic(errDBIdentity)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		panic(errDBIdentity)
	}
	return gcm
}

func dbSource(dir string) (*dbSettings, string) {
	cfg := dbFromEnv()
	sqlite := dbStat(dir, "forum.sqlite")
	key, enc := dbStat(dir, "database.key"), dbStat(dir, "database.enc")
	if dbStat(dir, "database.id") == nil {
		if key != nil || enc != nil || (cfg != nil && sqlite != nil && sqlite.Size() != 0) {
			panic(errDBIdentity)
		}
		return cfg, ""
	}
	raw := dbPrivateFile(dir, "database.id")
	var binding dbBinding
	if json.Unmarshal(raw, &binding) != nil || binding.Version != 1 || !dbIDPattern.MatchString(binding.ID) {
		panic(errDBIdentity)
	}
	if binding.Wizard {
		if cfg != nil || binding.Engine == "sqlite" {
			panic(errDBIdentity)
		}
		gcm := dbSeal(dbPrivateFile(dir, "database.key"))
		data := dbPrivateFile(dir, "database.enc")
		if len(data) < 28 {
			panic(errDBIdentity)
		}
		body := append(append([]byte{}, data[28:]...), data[12:28]...)
		plain, err := gcm.Open(nil, data[:12], body, raw)
		var s dbSettings
		if err != nil || json.Unmarshal(plain, &s) != nil {
			panic(errDBIdentity)
		}
		s.validate()
		cfg = &s
	} else if key != nil || enc != nil {
		panic(errDBIdentity)
	}
	if cfg == nil {
		if binding.Engine != "sqlite" || sqlite == nil || sqlite.Size() == 0 {
			panic(errDBIdentity)
		}
	} else if cfg.Engine != binding.Engine {
		panic(errDBIdentity)
	}
	return cfg, binding.ID
}

// Publish through a same-directory link so a concurrent installer cannot
// replace an existing binding. The destination is never visible half-written.
func dbPublish(dir, name string, data []byte) {
	f, err := os.CreateTemp(dir, "."+name+"-*")
	if err != nil {
		panic(errDBStorage)
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		panic(errDBStorage)
	}
	if err = os.Link(f.Name(), filepath.Join(dir, name)); err != nil {
		if errors.Is(err, os.ErrExist) {
			panic(errDBConflict)
		}
		panic(errDBStorage)
	}
}

func dbPersist(dir, engine, id string, wizard *dbSettings) {
	if !dbIDPattern.MatchString(id) {
		panic(errDBIdentity)
	}
	record, err := json.Marshal(dbBinding{Version: 1, Engine: engine, ID: id, Wizard: wizard != nil})
	if err != nil {
		panic(errDBStorage)
	}
	if wizard != nil {
		key, iv := make([]byte, 32), make([]byte, 12)
		rand.Read(key)
		rand.Read(iv)
		input, err := json.Marshal(wizard)
		if err != nil {
			panic(errDBConfig)
		}
		sealed := dbSeal(key).Seal(nil, iv, input, record)
		cut := len(sealed) - 16
		out := append(append(iv, sealed[cut:]...), sealed[:cut]...)
		dbPublish(dir, "database.key", key)
		dbPublish(dir, "database.enc", out)
	}
	dbPublish(dir, "database.id", record)
	// Credentials and the identity must reach disk before the seed transaction.
	if runtime.GOOS != "windows" {
		d, err := os.Open(dir)
		if err != nil {
			panic(errDBStorage)
		}
		defer d.Close()
		if d.Sync() != nil {
			panic(errDBStorage)
		}
	}
}
