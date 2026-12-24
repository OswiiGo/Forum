package main

import "strings"

const isFull = false

func edition(*DB) string                 { return "free" }
func hasSubscription(*DB, int64) bool    { return false }
func startBilling(*DB, string) func()    { return func() {} }
func extraRoute(*C, *guards) (any, bool) { return nil, false }
func memberCount(db *DB) int64 {
	return num(db.One("SELECT COUNT(*) AS n FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.banned=0 AND m.expires_at>?", now())["n"])
}
func membership(db *DB, id int64) M { return memberships(db, []int64{id}, true)[id] }
func memberships(db *DB, ids []int64, expiry bool) map[int64]M {
	out := map[int64]M{}
	if len(ids) == 0 {
		return out
	}
	args := []any{now()}
	for _, id := range ids {
		args = append(args, id)
	}
	rows := db.All("SELECT user_id,expires_at FROM memberships WHERE expires_at>? AND user_id IN ("+strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")+")", args...)
	for _, row := range rows {
		m := M{"name": "Supporter", "color": "#395BC0"}
		if expiry {
			m["expiresAt"] = row["expires_at"]
		}
		out[num(row["user_id"])] = m
	}
	return out
}
func webhookRequest(path string) bool { return false }
