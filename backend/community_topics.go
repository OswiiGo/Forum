package main

import (
	"strings"
	"time"
)

const (
	topicAuthor = " JOIN users u ON u.id=t.user_id " + boardTierJoin
	topicFrom   = " FROM topics t LEFT JOIN review_queue qt ON qt.topic_id=t.id" + topicAuthor
	// Merge private rejection receipts only for their author. Never use
	// a receipt to reconstruct the rejected body or expose it to search.
	myTopicsFrom = ` FROM (
        SELECT a.id,a.category_id,a.user_id,a.title,a.body,a.pinned,a.locked,a.members_only,a.required_plan_id,
            a.created_at,a.updated_at,
            CASE WHEN q.id IS NULL THEN 'published' ELSE 'pending' END AS review_status
        FROM topics a LEFT JOIN review_queue q ON q.topic_id=a.id WHERE a.user_id=:viewer
        UNION ALL
        SELECT post_id,category_id,user_id,title,'',0,0,0,NULL,created_at,reviewed_at,'rejected'
        FROM review_rejections WHERE user_id=:viewer AND kind='topic'
    ) t` + topicAuthor
	replyColumns = `SELECT r.*,u.name,u.role,
        EXISTS(SELECT 1 FROM follows f WHERE f.target_id=r.user_id AND f.user_id=:viewer) AS following,
        (SELECT COUNT(*) FROM reply_likes l WHERE l.reply_id=r.id) AS likes,
        EXISTS(SELECT 1 FROM reply_likes l WHERE l.reply_id=r.id AND l.user_id=:viewer) AS liked`
	replyFrom = " FROM replies r JOIN users u ON u.id=r.user_id "
)

func boardTopicColumns(visible string, mine bool) string {
	status := "CASE WHEN qt.id IS NULL THEN 'published' ELSE 'pending' END"
	if mine {
		status = "t.review_status"
	}
	return "SELECT " + status + ` AS review_status,
        t.id,t.title,t.category_id,t.user_id,t.created_at,t.updated_at,
        t.pinned,t.locked,t.members_only,t.required_plan_id,u.name,u.role` + boardTierName + `,
        CASE WHEN ` + visible + ` THEN t.body ELSE '' END AS body,
        (SELECT COUNT(*) FROM replies r WHERE r.topic_id=t.id AND ` + publicReply + `) AS replies,
        (SELECT COUNT(*) FROM likes l WHERE l.topic_id=t.id) AS likes,
        EXISTS(SELECT 1 FROM follows f WHERE f.target_id=t.user_id AND f.user_id=:viewer) AS following,
        CASE WHEN ` + visible + ` THEN
        (SELECT COUNT(*) FROM reposts b JOIN users bu ON bu.id=b.user_id AND bu.banned=0 WHERE b.topic_id=t.id)
        ELSE 0 END AS repost_count,
        EXISTS(SELECT 1 FROM reposts b WHERE b.topic_id=t.id AND b.user_id=:viewer) AS reposted,
        EXISTS(SELECT 1 FROM likes l WHERE l.topic_id=t.id AND l.user_id=:viewer) AS liked,
        EXISTS(SELECT 1 FROM saves s WHERE s.topic_id=t.id AND s.user_id=:viewer) AS saved,
        COALESCE((SELECT MAX(r.created_at) FROM replies r WHERE r.topic_id=t.id AND ` + publicReply + `),t.created_at) AS activity`
}

func boardBadge(member M) M {
	if member == nil {
		return nil
	}
	out := M{"name": member["name"], "color": member["color"]}
	if member["planId"] != nil {
		out["planId"] = member["planId"]
	}
	return out
}

func boardAuthor(row M, batch map[int64]M) M {
	return M{"id": row["user_id"], "name": row["name"], "role": row["role"], "following": flag(row["following"]),
		"membership": boardBadge(batch[num(row["user_id"])])}
}

func (f *board) topics(rows []M) []M {
	batch := memberships(f.DB, boardIDs(rows, "user_id"), true)
	allowed := make([]int64, 0, len(rows))
	for _, row := range rows {
		if f.canRead(row) && row["review_status"] != "rejected" {
			allowed = append(allowed, num(row["id"]))
		}
	}
	files := f.mediaBatch("topic_id", allowed)
	results := make([]M, 0, len(rows))
	for _, row := range rows {
		restricted := !f.canRead(row)
		item := M{
			"id": row["id"], "title": row["title"], "reviewStatus": row["review_status"],
			"categoryId": row["category_id"], "author": boardAuthor(row, batch),
			"createdAt": row["created_at"], "updatedAt": row["updated_at"], "lastActivityAt": row["activity"],
			"replyCount": num(row["replies"]), "likeCount": num(row["likes"]),
			"liked": flag(row["liked"]), "saved": flag(row["saved"]),
			"reposted": flag(row["reposted"]), "repostCount": num(row["repost_count"]),
			"repostedAt": row["reposted_at"], "repostedBy": nil,
			"pinned": flag(row["pinned"]), "locked": flag(row["locked"]),
			"membersOnly": flag(row["members_only"]), "restricted": restricted,
			"body": "", "media": []M{},
		}
		if !restricted && row["review_status"] != "rejected" {
			item["body"] = row["body"]
			item["media"] = files.forID(row["id"])
			if row["reposter_id"] != nil {
				item["repostedBy"] = M{"id": row["reposter_id"], "name": row["reposter_name"], "role": row["reposter_role"]}
			}
		}
		boardTierFields(item, row)
		results = append(results, item)
	}
	return results
}

func (f *board) replies(rows []M) []M {
	batch := memberships(f.DB, boardIDs(rows, "user_id"), true)
	files := f.mediaBatch("reply_id", boardIDs(rows, "id"))
	results := make([]M, 0, len(rows))
	for _, row := range rows {
		results = append(results, M{
			"id": row["id"], "topicId": row["topic_id"], "likeCount": num(row["likes"]),
			"liked": flag(row["liked"]), "reviewStatus": defaultVal(row, "review_status", "published"),
			"media": files.forID(row["id"]), "body": row["body"], "author": boardAuthor(row, batch),
			"createdAt": row["created_at"], "updatedAt": row["updated_at"],
		})
	}
	return results
}

func (f *board) getTopic(id, page int64) M {
	params, visible := f.visibility()
	params["id"] = id
	row := f.DB.One(boardTopicColumns(visible, false)+topicFrom+"WHERE t.id=:id AND (qt.id IS NULL OR t.user_id=:viewer)", params)
	if row == nil && f.viewer != 0 {
		row = f.DB.One(`SELECT post_id AS id,category_id,user_id,title,created_at,reviewed_at AS updated_at
            FROM review_rejections WHERE post_id=? AND user_id=? AND kind='topic'`, id, f.viewer)
		if row != nil {
			row["name"], row["role"] = f.User["name"], f.User["role"]
			row["review_status"], row["activity"] = "rejected", row["updated_at"]
		}
	}
	if row == nil {
		missing()
	}
	topic := f.topics([]M{row})[0]
	if page == 0 {
		return M{"topic": topic}
	}
	result := M{"topic": topic, "replies": []M{}, "myReviews": []M{}, "page": page, "pageSize": boardReplyPageSize, "total": int64(0)}
	if topic["reviewStatus"] != "published" {
		return result
	}
	result["total"] = topic["replyCount"]
	if flag(topic["restricted"]) {
		return result
	}
	if f.viewer != 0 {
		result["myReviews"] = f.myReviews(1, boardReplyPageSize, id)["items"]
	}
	params["n"], params["offset"] = boardReplyPageSize, (page-1)*boardReplyPageSize
	rows := f.DB.All(replyColumns+replyFrom+`WHERE r.topic_id=:id AND `+publicReply+` ORDER BY r.id LIMIT :n OFFSET :offset`, params)
	result["replies"] = f.replies(rows)
	return result
}

func (f *board) getReply(id int64) M {
	row := f.DB.One(replyColumns+`,
        CASE WHEN q.id IS NULL THEN 'published' ELSE 'pending' END AS review_status`+
		replyFrom+" LEFT JOIN review_queue q ON q.reply_id=r.id WHERE r.id=:id", M{"viewer": f.viewer, "id": id})
	if row == nil {
		missing()
	}
	return f.replies([]M{row})[0]
}

func (f *board) listTopics(filter string, staff bool) M {
	page, category := f.page(), f.filterCategory()
	sort := choice(f.param("sort", "latest"), "sort", "latest", "newest", "unanswered", "popular", "mine", "saved")
	if sort == "mine" || sort == "saved" {
		needUser(f.C)
	}
	mine := sort == "mine" && !staff
	params, visible := f.visibility()
	filters := []string{}
	if category != 0 {
		params["category"] = category
		filters = append(filters, "t.category_id=:category")
	}
	if q := f.search(); q != "" {
		params["q"] = q
		filters = append(filters, "(instr(lower(t.title),lower(:q)) OR ("+visible+" AND instr(lower(t.body),lower(:q))))")
	}
	if staff && !f.admin {
		granted := f.scope(params, "")
		if granted == "" {
			deny()
		}
		if category != 0 {
			found := false
			for _, g := range f.grants {
				if num(g["categoryId"]) == category {
					found = true
					break
				}
			}
			if !found {
				deny()
			}
		}
		filters = append(filters, granted)
	}
	from := topicFrom
	if mine {
		from = myTopicsFrom
	} else {
		filters = append(filters, "qt.id IS NULL")
	}
	if staff && sort == "mine" {
		filters = append(filters, "t.user_id=:viewer")
	}
	if sort == "saved" {
		filters = append(filters, "EXISTS(SELECT 1 FROM saves s WHERE s.topic_id=t.id AND s.user_id=:viewer)")
	}
	switch filter {
	case "pinned":
		filters = append(filters, "t.pinned=1")
	case "locked":
		filters = append(filters, "t.locked=1")
	case "members":
		filters = append(filters, "t.members_only=1")
	}
	if filter == "unanswered" || sort == "unanswered" {
		filters = append(filters, "NOT EXISTS(SELECT 1 FROM replies r WHERE r.topic_id=t.id AND "+publicReply+")")
	}
	if len(filters) > 0 {
		from += " WHERE " + strings.Join(filters, " AND ")
	}
	selectRows := boardTopicColumns(visible, mine) + from
	order := " ORDER BY t.pinned DESC, activity DESC, t.id DESC"
	switch {
	case mine:
		order = " ORDER BY t.updated_at DESC, t.id DESC"
	case sort == "newest":
		order = " ORDER BY t.pinned DESC, t.id DESC"
	case sort == "popular":
		// PostgreSQL requires a derived table for alias arithmetic.
		selectRows = "SELECT * FROM (" + selectRows + ") AS ranked"
		order = " ORDER BY ranked.pinned DESC, (ranked.likes + ranked.replies) DESC, ranked.activity DESC, ranked.id DESC"
	}
	return f.topicPage(page, params, from, selectRows+order)
}

func (f *board) topicPage(page int64, params M, from, sql string) M {
	total := f.DB.One("SELECT COUNT(*) AS n"+from, params)["n"]
	params["n"], params["offset"] = boardPageSize, (page-1)*boardPageSize
	rows := f.DB.All(sql+" LIMIT :n OFFSET :offset", params)
	return boardPage("topics", f.topics(rows), total, page, boardPageSize)
}

func (f *board) overview() M {
	stats := f.DB.One(publicCounts)
	stats["members"] = memberCount(f.DB)
	// One row per active day per metric. Fill missing UTC dates locally.
	end := time.Now().UTC()
	activity := make([]M, 14)
	dates := make(map[string]M, len(activity))
	for i := range activity {
		day := end.AddDate(0, 0, i-13).Format("2006-01-02")
		activity[i] = M{"date": day, "users": 0, "topics": 0, "replies": 0}
		dates[day] = activity[i]
	}
	counts := []string{}
	for _, def := range []struct{ metric, from, col, where string }{
		{"users", "users a", "a.created_at", "1=1"},
		{"topics", "topics t", "t.created_at", publicTopic},
		{"replies", "replies r JOIN topics t ON t.id=r.topic_id", "r.created_at", publicTopic + " AND " + publicReply},
	} {
		counts = append(counts, "SELECT '"+def.metric+"' AS metric,SUBSTR("+def.col+",1,10) AS stamp,COUNT(*) AS n FROM "+def.from+
			" WHERE "+def.col+">=:start AND "+def.col+"<=:endDate AND "+def.where+" GROUP BY SUBSTR("+def.col+",1,10)")
	}
	for _, r := range f.DB.All(strings.Join(counts, " UNION ALL "), M{"start": activity[0]["date"], "endDate": stamp(end)}) {
		if day := dates[str(r["stamp"])]; day != nil {
			day[str(r["metric"])] = r["n"]
		}
	}
	params, visible := f.visibility()
	recent := f.topics(f.DB.All(boardTopicColumns(visible, false)+topicFrom+" WHERE qt.id IS NULL ORDER BY activity DESC,t.id DESC LIMIT 6", params))
	categories := f.DB.All(`SELECT c.id,c.name,c.color,COUNT(t.id) AS topics FROM categories c
        LEFT JOIN topics t ON t.category_id=c.id AND ` + publicTopic + ` GROUP BY c.id ORDER BY c.id`)
	return M{"stats": stats, "activity": activity, "recent": recent, "categories": categories}
}
