package main

import (
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// All operations run inside the caller's request transaction, including
// permission checks, aggregate counts, and creation/removal of review records.
type board struct {
	*C
	viewer int64
	admin  bool
	query  url.Values
	grants []M
}

const (
	boardPageSize      = 20
	boardReplyPageSize = 50
	publicTopic        = "NOT EXISTS (SELECT 1 FROM review_queue qt WHERE qt.topic_id=t.id)"
	publicReply        = "NOT EXISTS (SELECT 1 FROM review_queue qr WHERE qr.reply_id=r.id)"
	publicCounts       = `SELECT (SELECT COUNT(*) FROM users) AS users,
        (SELECT COUNT(*) FROM topics t WHERE ` + publicTopic + `) AS topics,
        (SELECT COUNT(*) FROM replies r JOIN topics t ON t.id=r.topic_id
        WHERE ` + publicTopic + " AND " + publicReply + ") AS replies"
)

var (
	boardGrantPath   = regexp.MustCompile(`^/api/admin/memberships/(\d+)$`)
	boardProfilePath = regexp.MustCompile(`^/api/profiles/(\d+)(?:/(followers|following|follow))?$`)
	boardTopicPath   = regexp.MustCompile(`^/api/topics/(\d+)(?:/(replies|like|save|repost))?$`)
	boardReplyPath   = regexp.MustCompile(`^/api/replies/(\d+)(?:/(like))?$`)
	boardAdminPath   = regexp.MustCompile(`^/api/(categories|users)(?:/(\d+))?$`)
	boardColor       = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)
)

func newBoard(c *C) *board {
	return &board{C: c, viewer: num(c.User["id"]), admin: c.User["role"] == "admin", query: c.R.URL.Query()}
}

func forumRoute(c *C) any {
	f := newBoard(c)
	method, path := c.R.Method, c.R.URL.Path
	if match := boardGrantPath.FindStringSubmatch(path); match != nil {
		return f.changeMembership(idOf(match[1]))
	}
	if path == "/api/my/reviews" || strings.HasPrefix(path, "/api/admin/review") {
		return f.reviewRoute()
	}
	if strings.HasPrefix(path, "/api/admin/moderators") {
		return f.moderatorRoute()
	}
	if match := boardAdminPath.FindStringSubmatch(path); match != nil {
		needAdmin(c)
		var id int64
		if match[2] != "" {
			id = idOf(match[2])
		}
		if match[1] == "users" {
			return f.userRoute(id)
		}
		return f.categoryRoute(id)
	}
	if path == "/api/settings" && method == "PATCH" {
		return f.updateSettings()
	}
	f.grants = moderationFor(c.DB, c.User)
	if match := boardProfilePath.FindStringSubmatch(path); match != nil {
		return f.profile(idOf(match[1]), match[2])
	}
	if match := boardTopicPath.FindStringSubmatch(path); match != nil {
		return f.topicRoute(idOf(match[1]), match[2])
	}
	if match := boardReplyPath.FindStringSubmatch(path); match != nil {
		return f.replyRoute(idOf(match[1]), match[2])
	}
	if method == "GET" {
		switch path {
		case "/api/feed":
			return f.feed()
		case "/api/admin/overview":
			needAdmin(c)
			return f.overview()
		case "/api/admin/topics":
			needUser(c)
			filter := choice(f.param("filter", "all"), "filter", "all", "pinned", "locked", "unanswered", "members")
			return f.listTopics(filter, true)
		case "/api/topics":
			return f.listTopics("all", false)
		}
	}
	if path == "/api/topics" && method == "POST" {
		return f.createTopic()
	}
	missing()
	return nil
}

func boardBit(v bool) int64 {
	if v {
		return 1
	}
	return 0
}

func boardMarkers(count int) string { return strings.Repeat("?,", count-1) + "?" }
func boardIDs(rows []M, key string) []int64 {
	ids := make([]int64, 0, len(rows))
	for _, row := range rows {
		if id := num(row[key]); id != 0 {
			ids = append(ids, id)
		}
	}
	return ids
}

func (f *board) param(key, fallback string) string {
	if !f.query.Has(key) {
		return fallback
	}
	return f.query.Get(key)
}

func (f *board) page() int64 {
	p := idOf(f.param("page", "1"), "page")
	if p > 1000000 {
		invalid("page")
	}
	return p
}

func (f *board) search() string {
	return text(f.query.Get("q"), "q", 0, 120)
}

func (f *board) filterCategory() int64 {
	if !f.query.Has("category") {
		return 0
	}
	return idOf(f.query.Get("category"), "category")
}

func boardPage(name string, rows []M, total any, page int64, size int64) M {
	if rows == nil {
		rows = []M{}
	}
	return M{name: rows, "total": total, "page": page, "pageSize": size}
}

func (f *board) can(category any, permission string) bool {
	if f.admin {
		return true
	}
	for _, grant := range f.grants {
		if num(grant["categoryId"]) == num(category) && slices.Contains(grant["permissions"].([]string), permission) {
			return true
		}
	}
	return false
}

func (f *board) member() M {
	member, _ := f.User["membership"].(M)
	return member
}

func (f *board) canRead(row M) bool {
	if !flag(row["members_only"]) || f.can(row["category_id"], "readRestricted") {
		return true
	}
	if f.viewer == 0 {
		return false
	}
	if num(row["user_id"]) == f.viewer {
		return true
	}
	return entitled(f.member(), row["required_plan_id"])
}

func (f *board) requireReadable(topic M) {
	if !f.canRead(topic) {
		fail(403, "membership_required", "Active membership required.")
	}
}

func (f *board) requireAction(topic, resource M, permission string) {
	f.requireReadable(topic)
	if f.can(topic["category_id"], permission) {
		return
	}
	if f.viewer != num(resource["user_id"]) {
		deny()
	}
	if flag(topic["locked"]) {
		fail(403, "locked", "This topic is locked.")
	}
}

// On a scoped staff request, the SQL predicate must limit both the rows and
// the count. Use bind parameters for every category, including delegated ones.
func (f *board) scope(params M, permission string) string {
	markers := make([]string, 0, len(f.grants))
	for _, g := range f.grants {
		if permission != "" && !slices.Contains(g["permissions"].([]string), permission) {
			continue
		}
		key := "scope" + permission + strconv.Itoa(len(markers))
		params[key] = g["categoryId"]
		markers = append(markers, ":"+key)
	}
	if len(markers) == 0 {
		return ""
	}
	return "t.category_id IN (" + strings.Join(markers, ",") + ")"
}

// Apply the same visibility rule before search, sort, profile counts, reposts
// and reading text. Never fetch restricted bodies into an ineligible result.
func (f *board) visibility() (M, string) {
	params := M{"viewer": f.viewer}
	if f.admin {
		return params, "1=1"
	}
	visible := "t.members_only=0 OR t.user_id=:viewer"
	if member := f.member(); member != nil {
		visible += " OR " + entitlementSQL(member, params)
	}
	if scope := f.scope(params, "readRestricted"); scope != "" {
		visible += " OR " + scope
	}
	return params, "(" + visible + ")"
}

func (f *board) updateSettings() M {
	needAdmin(f.C)
	current := readSite(f.DB)
	patch := maps.Clone(current)
	maps.Copy(patch, f.In)
	// Preserve invitation-only when an older client resends an unchanged true.
	if _, ok := f.In["registrationMode"]; !ok {
		if v, ok := f.In["registrationOpen"]; ok && boolean(v, "registrationOpen") != flag(current["registrationOpen"]) {
			patch["registrationMode"] = "closed"
			if flag(v) {
				patch["registrationMode"] = "open"
			}
		}
	}
	site := siteFields(patch)
	f.DB.Exec(`UPDATE site SET name=?,description=?,language=?,theme=?,registration_open=?,registration_mode=?,multilingual=? WHERE id=1`,
		site["name"], site["description"], site["language"], site["theme"], boardBit(flag(site["registrationOpen"])), site["registrationMode"], boardBit(flag(site["multilingual"])))
	return state(f.C)
}

func (f *board) validateCategory(value any) int64 {
	id := idOf(value, "categoryId")
	if f.DB.One("SELECT 1 FROM categories WHERE id=?", id) == nil {
		invalid("categoryId")
	}
	return id
}

func (f *board) categoryRoute(id int64) M {
	method := f.R.Method
	fields := M{"description": "", "color": "#3372D6"}
	if id != 0 {
		row := f.DB.One("SELECT name,description,color FROM categories WHERE id=?", id)
		if row == nil {
			missing()
		}
		maps.Copy(fields, row)
	}
	switch {
	case id != 0 && method == "DELETE":
		if f.DB.One("SELECT 1 FROM topics WHERE category_id=? LIMIT 1", id) != nil {
			fail(409, "category_not_empty", "Move the topics before deleting this category.")
		}
		if f.DB.One("SELECT 1 FROM categories WHERE id!=? LIMIT 1", id) == nil {
			fail(409, "last_category", "Keep at least one category.")
		}
		f.DB.Exec("DELETE FROM categories WHERE id=?", id)
	case id != 0 && method == "PATCH", id == 0 && method == "POST":
		maps.Copy(fields, f.In)
		name := text(fields["name"], "name", 1, 40)
		description := text(fields["description"], "description", 0, 240)
		color := text(fields["color"], "color", 7, 7)
		if !boardColor.MatchString(color) {
			invalid("color")
		}
		key := keyOf(name)
		if f.DB.One("SELECT 1 FROM categories WHERE name_key=? AND id!=?", key, id) != nil {
			fail(409, "category_exists", "Choose a different category name.", "name")
		}
		if id != 0 {
			f.DB.Exec("UPDATE categories SET name=?,name_key=?,description=?,color=? WHERE id=?", name, key, description, color, id)
		} else {
			f.DB.Exec("INSERT INTO categories(name,name_key,description,color) VALUES(?,?,?,?)", name, key, description, color)
		}
	default:
		missing()
	}
	return state(f.C)
}

func (f *board) changeMembership(id int64) M {
	needAdmin(f.C)
	revoke := f.R.Method == "DELETE"
	if !revoke && f.R.Method != "PUT" {
		missing()
	}
	days := int64(30)
	for key, item := range f.In {
		if revoke || key != "days" {
			invalid("days")
		}
		if _, ok := item.(string); ok {
			invalid("days")
		}
		days = idOf(item, "days")
		if days > 3650 {
			invalid("days")
		}
	}
	target := f.DB.One("SELECT role,banned FROM users WHERE id=?", id)
	if target == nil {
		missing()
	}
	if target["role"] != "member" || (!revoke && flag(target["banned"])) {
		deny()
	}
	current := f.DB.One("SELECT expires_at FROM memberships WHERE user_id=? AND expires_at>?", id, now())
	if current == nil && !canIssueGeneral {
		fail(409, "membership_expired", "This general membership is no longer active.")
	}
	if current != nil {
		changed := f.DB.Exec("DELETE FROM memberships WHERE user_id=? AND expires_at=?", id, current["expires_at"])
		if changed != 1 {
			fail(409, "membership_changed", "Membership changed. Refresh before trying again.")
		}
	} else {
		f.DB.Exec("DELETE FROM memberships WHERE user_id=? AND expires_at<=?", id, now())
	}
	if revoke {
		return M{"membership": nil}
	}
	start := time.Now().UTC()
	if current != nil {
		prior, err := time.Parse(time.RFC3339Nano, str(current["expires_at"]))
		if err != nil {
			panic(err)
		}
		start = prior
	}
	expiry := stamp(start.AddDate(0, 0, int(days)))
	f.DB.Exec("INSERT INTO memberships(user_id,expires_at) VALUES(?,?)", id, expiry)
	return M{"membership": boardGeneralBadge(expiry)}
}

func boardGeneralBadge(expiresAt any) M {
	return M{"name": "Supporter", "color": "#395BC0", "expiresAt": expiresAt}
}

func (f *board) userRoute(id int64) M {
	if f.R.Method == "GET" && id == 0 {
		page := f.page()
		params := M{"q": keyOf(f.search()), "now": now(), "n": boardPageSize, "offset": (page - 1) * boardPageSize}
		const from = " FROM users WHERE instr(name_key,:q) OR instr(email,:q)"
		total := f.DB.One("SELECT COUNT(*) AS n"+from, params)["n"]
		rows := f.DB.All("SELECT id,name,role,email,banned,created_at AS createdAt"+generalMembershipColumn+from+" ORDER BY id DESC LIMIT :n OFFSET :offset", params)
		batch := memberships(f.DB, boardIDs(rows, "id"), true)
		for _, row := range rows {
			row["banned"] = flag(row["banned"])
			row["membership"] = batch[num(row["id"])]
			if row["general_expiry"] != nil {
				row["generalMembership"] = boardGeneralBadge(row["general_expiry"])
			}
			delete(row, "general_expiry")
		}
		return boardPage("users", rows, total, page, boardPageSize)
	}
	if f.R.Method != "PATCH" || id == 0 {
		missing()
	}
	target := f.DB.One("SELECT role FROM users WHERE id=?", id)
	if target == nil {
		missing()
	}
	if target["role"] == "admin" {
		deny()
	}
	banned := boolean(f.In["banned"], "banned")
	if banned {
		boardBeforeBan(f.DB, id)
	}
	f.DB.Exec("UPDATE users SET banned=? WHERE id=?", boardBit(banned), id)
	if banned {
		f.revokeUser(id)
		f.DB.Exec("DELETE FROM sessions WHERE user_id=?", id)
	}
	return M{"ok": true}
}
