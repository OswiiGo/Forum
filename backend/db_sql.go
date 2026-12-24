package main

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Only application-authored SQL templates reach this layer. Values are passed
// through the database drivers, never concatenated into the statement text.
var (
	dbParameters      = regexp.MustCompile(`'(?:''|[^'])*'|"(?:""|[^"])*"|::|:[a-zA-Z_]\w*|\?`)
	dbAlias           = regexp.MustCompile(`(?i)\bAS\s+([a-zA-Z_]\w*)`)
	dbNameSearch      = regexp.MustCompile(`(?i)instr\(\s*(name_key|email)\s*,\s*(:\w+|\?)\s*\)`)
	dbTextSearch      = regexp.MustCompile(`(?i)instr\(\s*lower\((t\.(?:title|body))\)\s*,\s*lower\((:\w+|\?)\)\s*\)`)
	dbInterval        = regexp.MustCompile("(?i)(?:'[^']*'|\"[^\"]*\"|`[^`]*`|\\binterval\\b)")
	dbIgnoreInsert    = regexp.MustCompile(`(?i)^INSERT\s+OR\s+IGNORE\s+INTO\s+`)
	dbReplaceLogo     = regexp.MustCompile(`(?i)^INSERT\s+OR\s+REPLACE\s+INTO\s+site_logo\b`)
	dbAdminParam      = regexp.MustCompile(`:admin(\s*(?:\)|$|\bOR\b|\bAND\b))`)
	dbInviteReturning = regexp.MustCompile(`(?is)^\s*(INSERT\s+INTO\s+invites\b.*?)\s+RETURNING\s+(.+)$`)
	dbPostgresAliases = func() map[string]string {
		names := strings.Fields("installationId registrationOpen registrationMode logoUrl topicCount createdAt expiresAt usedAt revokedAt userId planId planName amountCents durationDays externalId subscriptionId subscriptionStatus checkoutUrl paidAt providerMode orderId eventId handledAt licenseId")
		aliases := make(map[string]string, len(names))
		for _, name := range names {
			aliases[strings.ToLower(name)] = name
		}
		return aliases
	}()
)

func dbInviteInsert(query string) (string, string, bool) {
	m := dbInviteReturning.FindStringSubmatch(query)
	if m == nil {
		return "", "", false
	}
	return m[1], m[2], true
}

func dbRestoreAliases(names []string, source string) {
	aliases := dbAlias.FindAllStringSubmatch(source, -1)
	for i, name := range names {
		if original, ok := dbPostgresAliases[name]; ok {
			names[i] = original
		}
		for _, pair := range aliases {
			if pair[1] != name && strings.EqualFold(pair[1], name) {
				names[i] = pair[1]
				break
			}
		}
	}
}

func dbCell(value any, kind string) any {
	switch n := value.(type) {
	case []byte:
		switch kind {
		case "BYTEA", "BLOB", "MEDIUMBLOB", "LONGBLOB", "TINYBLOB", "BINARY", "VARBINARY":
			return n
		case "BIGINT", "INT", "SMALLINT", "TINYINT", "MEDIUMINT", "INTEGER", "DECIMAL", "NUMERIC", "UNSIGNED BIGINT", "UNSIGNED INT":
			if v, err := strconv.ParseInt(string(n), 10, 64); err == nil {
				return v
			}
		}
		return string(n)
	case string:
		if kind == "NUMERIC" || kind == "DECIMAL" {
			if v, err := strconv.ParseInt(n, 10, 64); err == nil {
				return v
			}
		}
	case uint64:
		return int64(n)
	case int32:
		return int64(n)
	case int16:
		return int64(n)
	case int:
		return int64(n)
	}
	return value
}

func dbDialect(s, engine string) string {
	if engine == "sqlite" {
		return s
	}
	pg := engine == "postgresql"
	s = strings.TrimSpace(s)
	if dbIgnoreInsert.MatchString(s) {
		if pg {
			s = dbIgnoreInsert.ReplaceAllString(s, "INSERT INTO ") + " ON CONFLICT DO NOTHING"
		} else {
			s = dbIgnoreInsert.ReplaceAllString(s, "INSERT IGNORE INTO ")
		}
	}
	if dbReplaceLogo.MatchString(s) {
		s = dbReplaceLogo.ReplaceAllString(s, "INSERT INTO site_logo")
		if pg {
			s += " ON CONFLICT (id) DO UPDATE SET digest=EXCLUDED.digest,mime=EXCLUDED.mime,content=EXCLUDED.content"
		} else {
			s += " ON DUPLICATE KEY UPDATE digest=VALUES(digest),mime=VALUES(mime),content=VALUES(content)"
		}
	}
	if pg {
		s = strings.ReplaceAll(s, "NOT t.members_only", "t.members_only=0")
		s = dbAdminParam.ReplaceAllString(s, ":admin=1$1")
		s = strings.ReplaceAll(s, "INSERT INTO payment_plans VALUES(NULL", "INSERT INTO payment_plans VALUES(DEFAULT")
		s = strings.ReplaceAll(s, "WHERE active=1 OR ?", "WHERE active=1 OR ?=1")
		s = dbTextSearch.ReplaceAllString(s, "strpos(lower($1),lower($2))>0")
		s = dbNameSearch.ReplaceAllString(s, "strpos($1,$2)>0")
		s = strings.ReplaceAll(s, "LIMIT -1 OFFSET 12", "OFFSET 12")
	} else {
		s = strings.ReplaceAll(s, "'/api/logo/' || digest", "CONCAT('/api/logo/',digest)")
		if strings.HasPrefix(s, "DELETE FROM sessions WHERE user_id=? AND digest IN") {
			s = "DELETE FROM sessions WHERE user_id=? AND digest IN (SELECT digest FROM (SELECT digest FROM sessions WHERE user_id=? ORDER BY expires_at DESC,digest DESC LIMIT 18446744073709551615 OFFSET 12) AS older)"
		}
	}
	if strings.Contains(s, "(likes + replies) DESC") {
		if columns, order, ok := strings.Cut(s, " ORDER BY t.pinned DESC, "); ok {
			s = "SELECT * FROM (" + columns + ") AS ranked ORDER BY pinned DESC, " + strings.ReplaceAll(order, "t.id DESC", "id DESC")
		}
	}
	if strings.Contains(s, "interval") {
		s = dbInterval.ReplaceAllStringFunc(s, func(match string) string {
			if !strings.EqualFold(match, "interval") {
				return match
			}
			if pg {
				return `"interval"`
			}
			return "`interval`"
		})
	}
	s = strings.ReplaceAll(s, "strftime('%Y-%m-%dT%H:%M:%fZ','now','-24 hours')", ":_yesterday")
	return strings.ReplaceAll(s, "strftime('%Y-%m-%dT%H:%M:%fZ','now')", ":_now")
}

func (db *DB) bind(source string, args []any) (string, []any) {
	source = dbDialect(source, db.Engine)
	var params M
	if len(args) == 1 {
		params, _ = args[0].(M)
	}
	if params == nil && !strings.Contains(source, ":_") && db.Engine != "postgresql" {
		return source, args
	}
	positional := 0
	values := make([]any, 0, len(args))
	statement := dbParameters.ReplaceAllStringFunc(source, func(token string) string {
		var value any
		switch {
		case token == "?":
			if positional >= len(args) {
				panic(dbFault{code: "missing argument"})
			}
			value = args[positional]
			positional++
		case token == ":_now":
			value = now()
		case token == ":_yesterday":
			value = time.Now().UTC().Add(-24 * time.Hour).Format("2006-01-02T15:04:05.000Z")
		case token[0] == ':' && token != "::":
			var ok bool
			value, ok = params[token[1:]]
			if !ok {
				panic(dbFault{code: "missing parameter " + token})
			}
		default:
			return token
		}
		values = append(values, value)
		if db.Engine == "postgresql" {
			return "$" + strconv.Itoa(len(values))
		}
		return "?"
	})
	if params == nil && positional != len(args) {
		panic(dbFault{code: "unexpected extra argument"})
	}
	return statement, values
}
