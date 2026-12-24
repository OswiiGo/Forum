package main

import (
	"encoding/json"
	"regexp"
	"strings"
	"unicode"
)

var boardDecisionPath = regexp.MustCompile(`^/api/admin/review/(topic|reply)/(\d+)$`)

func boardNormalizeTerm(value string) string {
	normalized := strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, keyOf(value))
	return strings.Join(strings.Fields(normalized), " ")
}

func boardReadKeywords(raw any) []string {
	var terms []string
	if err := json.Unmarshal([]byte(str(raw)), &terms); err != nil {
		panic(err)
	}
	return terms
}

func boardKeywordJSON(terms []string) string {
	encoded, err := json.Marshal(terms)
	if err != nil {
		panic(err)
	}
	return string(encoded)
}

func (f *board) reviewSettings() (bool, []string) {
	row := f.DB.One("SELECT enabled,terms_json FROM review_settings WHERE id=1")
	if row == nil {
		return false, []string{}
	}
	return flag(row["enabled"]), boardReadKeywords(row["terms_json"])
}

func (f *board) configureReview() M {
	enabled := boolean(f.In["enabled"], "enabled")
	raw, ok := f.In["keywords"].([]any)
	if !ok || len(raw) > 200 {
		invalid("keywords")
	}
	seen := map[string]bool{}
	terms := make([]string, 0, len(raw))
	for _, item := range raw {
		value := text(item, "keywords", 1, 80)
		key := boardNormalizeTerm(value)
		if key == "" {
			invalid("keywords")
		}
		if !seen[key] {
			seen[key] = true
			terms = append(terms, value)
		}
	}
	if enabled && len(terms) == 0 {
		invalid("keywords")
	}
	f.DB.Exec("DELETE FROM review_settings WHERE id=1")
	f.DB.Exec("INSERT INTO review_settings(id,enabled,terms_json) VALUES(1,?,?)", boardBit(enabled), boardKeywordJSON(terms))
	return M{"enabled": enabled, "keywords": terms}
}

// Capture the matching rules in the same transaction as the post. Editing or
// disabling the rules later must never release an item already in the queue.
func (f *board) enqueue(kind string, id int64, fields ...string) bool {
	enabled, terms := f.reviewSettings()
	if !enabled {
		return false
	}
	for i, value := range fields {
		fields[i] = boardNormalizeTerm(value)
	}
	matches := []string{}
	for _, term := range terms {
		key := boardNormalizeTerm(term)
		for _, value := range fields {
			if strings.Contains(value, key) {
				matches = append(matches, term)
				break
			}
		}
	}
	if len(matches) == 0 {
		return false
	}
	var topic, reply any
	if kind == "topic" {
		topic = id
	} else {
		reply = id
	}
	f.DB.Exec("INSERT INTO review_queue(id,topic_id,reply_id,matched_json,submitted_at) VALUES(?,?,?,?,?)",
		uuid(), topic, reply, boardKeywordJSON(matches), now())
	return true
}

func (f *board) reviewQueue(page int64) M {
	total := f.DB.One("SELECT COUNT(*) AS n FROM review_queue")["n"]
	rows := f.DB.All(`SELECT q.*,t.id AS parent,t.title,t.category_id,u.id AS author_id,u.name,u.role,
            CASE WHEN q.topic_id IS NULL THEN r.body ELSE t.body END AS body
        FROM review_queue q LEFT JOIN replies r ON r.id=q.reply_id
        JOIN topics t ON t.id=COALESCE(q.topic_id,r.topic_id)
        JOIN users u ON u.id=COALESCE(r.user_id,t.user_id)
        ORDER BY q.submitted_at,q.id LIMIT ? OFFSET ?`, boardPageSize, (page-1)*boardPageSize)
	topics := f.mediaBatch("topic_id", boardIDs(rows, "topic_id"))
	replies := f.mediaBatch("reply_id", boardIDs(rows, "reply_id"))
	items := make([]M, 0, len(rows))
	for _, r := range rows {
		kind, id, files := "topic", r["topic_id"], topics
		if r["reply_id"] != nil {
			kind, id, files = "reply", r["reply_id"], replies
		}
		items = append(items, M{
			"kind": kind, "id": id, "reviewId": r["id"], "topicId": r["parent"],
			"categoryId": r["category_id"], "title": r["title"], "body": r["body"],
			"createdAt": r["submitted_at"], "author": M{"id": r["author_id"], "name": r["name"], "role": r["role"]},
			"matchedKeywords": boardReadKeywords(r["matched_json"]), "media": files.forID(id),
		})
	}
	return boardPage("items", items, total, page, boardPageSize)
}

func (f *board) decide(kind string, id int64) M {
	decision := choice(f.In["decision"], "decision", "approve", "reject")
	review := text(f.In["reviewId"], "reviewId", 1, 36)
	table, column := "topics", "topic_id"
	if kind == "reply" {
		table, column = "replies", "reply_id"
	}
	// Claim the specific submitted version. A previous withdrawal or decision
	// has removed it, even if the same topic has since re-entered review.
	if f.DB.Exec("DELETE FROM review_queue WHERE id=? AND "+column+"=?", review, id) != 1 {
		fail(409, "review_closed", "This submission is no longer awaiting review.")
	}
	if decision == "approve" {
		return M{"ok": true}
	}
	post := f.DB.One("SELECT * FROM "+table+" WHERE id=?", id)
	if post == nil {
		missing()
	}
	// A private receipt contains no rejected body, media or matched keywords.
	f.DB.Exec(`INSERT INTO review_rejections(kind,post_id,user_id,topic_id,category_id,title,created_at,reviewed_at)
        VALUES(?,?,?,?,?,?,?,?)`, kind, id, post["user_id"], post["topic_id"], post["category_id"], str(post["title"]), post["created_at"], now())
	return f.deletePost(table, id)
}

func (f *board) removeReceipt(kind string, id int64) M {
	if f.DB.Exec("DELETE FROM review_rejections WHERE kind=? AND post_id=? AND user_id=?", kind, id, f.viewer) != 1 {
		missing()
	}
	return M{"ok": true}
}

// Hide the parent title and link while the parent topic itself is under review.
func (f *board) myReviews(page, size, parent int64) M {
	needUser(f.C)
	params := M{"owner": f.viewer, "n": size, "offset": (page - 1) * size}
	filter := ""
	if parent > 0 {
		params["parent"] = parent
		filter = " AND r.topic_id=:parent"
	}
	source := ` FROM (
        SELECT r.id,r.topic_id,r.body,r.created_at,q.submitted_at AS changed,'pending' AS review_status
        FROM replies r JOIN review_queue q ON q.reply_id=r.id WHERE r.user_id=:owner` + filter + `
        UNION ALL
        SELECT r.post_id,r.topic_id,'',r.created_at,r.reviewed_at,'rejected'
        FROM review_rejections r WHERE r.kind='reply' AND r.user_id=:owner` + filter + `
    ) x`
	total := f.DB.One("SELECT COUNT(*) AS n"+source, params)["n"]
	if num(total) == 0 {
		return boardPage("items", nil, total, page, size)
	}
	rows := f.DB.All(`SELECT x.*,t.title,q.id AS hidden`+source+`
        JOIN topics t ON t.id=x.topic_id LEFT JOIN review_queue q ON q.topic_id=x.topic_id
        ORDER BY x.changed DESC,x.id DESC LIMIT :n OFFSET :offset`, params)
	pending := []int64{}
	for _, r := range rows {
		if r["review_status"] == "pending" {
			pending = append(pending, num(r["id"]))
		}
	}
	files := f.mediaBatch("reply_id", pending)
	items := make([]M, 0, len(rows))
	for _, r := range rows {
		if r["hidden"] != nil {
			r["topic_id"], r["title"] = nil, ""
		}
		items = append(items, M{
			"id": r["id"], "topicId": r["topic_id"], "title": r["title"],
			"author": M{"id": f.viewer, "name": f.User["name"], "role": f.User["role"], "membership": f.member()},
			"body":   r["body"], "createdAt": r["created_at"], "updatedAt": r["changed"],
			"media": files.forID(r["id"]), "reviewStatus": r["review_status"],
		})
	}
	return boardPage("items", items, total, page, size)
}

func (f *board) reviewRoute() M {
	path, method := f.R.URL.Path, f.R.Method
	page := f.page()
	if path == "/api/my/reviews" && method == "GET" {
		return f.myReviews(page, boardPageSize, 0)
	}
	needAdmin(f.C)
	if path == "/api/admin/review/settings" {
		switch method {
		case "GET":
			enabled, terms := f.reviewSettings()
			return M{"enabled": enabled, "keywords": terms}
		case "PUT":
			return f.configureReview()
		}
	}
	if method == "GET" && path == "/api/admin/review" {
		return f.reviewQueue(page)
	}
	if match := boardDecisionPath.FindStringSubmatch(path); match != nil && method == "POST" {
		return f.decide(match[1], idOf(match[2]))
	}
	missing()
	return nil
}
