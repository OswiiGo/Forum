package main

func (f *board) profileUser(id int64) M {
	person := f.DB.One("SELECT id,name,role,created_at FROM users WHERE id=? AND banned=0", id)
	if person == nil {
		missing()
	}
	return person
}

func (f *board) connections(id int64, direction string, page int64) M {
	owner, target := "user_id", "target_id"
	if direction == "followers" {
		owner, target = target, owner
	}
	from := " FROM follows f JOIN users u ON u.id=f." + target + " AND u.banned=0 WHERE f." + owner + "=?"
	total := f.DB.One("SELECT COUNT(*) AS n"+from, id)["n"]
	users := f.DB.All(`SELECT u.id,u.name,u.role,EXISTS(
        SELECT 1 FROM follows m WHERE m.user_id=? AND m.target_id=u.id) AS following`+
		from+" ORDER BY f.created_at DESC,u.id DESC LIMIT ? OFFSET ?", f.viewer, id, boardPageSize, (page-1)*boardPageSize)
	batch := memberships(f.DB, boardIDs(users, "id"), true)
	for _, row := range users {
		row["following"] = flag(row["following"])
		row["membership"] = boardBadge(batch[num(row["id"])])
	}
	return boardPage("users", users, total, page, boardPageSize)
}

func (f *board) profile(id int64, action string) M {
	method := f.R.Method
	page := f.page()
	if method == "POST" {
		needUser(f.C)
	}
	person := f.profileUser(id)
	if method == "GET" && (action == "followers" || action == "following") {
		return f.connections(id, action, page)
	}
	if method == "POST" && action == "follow" {
		if f.viewer == id {
			invalid("userId")
		}
		if f.DB.Exec("DELETE FROM follows WHERE user_id=? AND target_id=?", f.viewer, id) == 0 {
			f.DB.Exec("INSERT INTO follows(user_id,target_id,created_at) VALUES(?,?,?)", f.viewer, id, now())
		}
	} else if method != "GET" || action != "" {
		missing()
	}

	// Profile counts must not reveal private reposts or pending topics.
	params, visible := f.visibility()
	params["person"] = id
	counts := f.DB.One(`SELECT
        EXISTS(SELECT 1 FROM follows WHERE user_id=:viewer AND target_id=:person) AS following,
        (SELECT COUNT(*) FROM follows f JOIN users u ON u.id=f.user_id WHERE u.banned=0 AND f.target_id=:person) AS followers,
        (SELECT COUNT(*) FROM follows f JOIN users u ON u.id=f.target_id WHERE u.banned=0 AND f.user_id=:person) AS following_count,
        (SELECT COUNT(*) FROM topics t WHERE t.user_id=:person AND `+publicTopic+`) AS topics,
        (SELECT COUNT(*) FROM reposts b JOIN topics t ON t.id=b.topic_id
            WHERE b.user_id=:person AND `+publicTopic+" AND "+visible+") AS reposts", params)
	return M{"profile": M{
		"id": id, "name": person["name"], "role": person["role"], "createdAt": person["created_at"],
		"membership": boardBadge(membership(f.DB, id)),
		"following":  flag(counts["following"]), "followerCount": counts["followers"],
		"followingCount": counts["following_count"], "topicCount": counts["topics"], "repostCount": counts["reposts"],
	}}
}

func (f *board) feed() M {
	page := f.page()
	scope := choice(f.param("scope", "all"), "scope", "all", "following")
	profile := f.query.Has("userId")
	if profile && scope == "following" {
		invalid("scope")
	}
	if scope == "following" {
		needUser(f.C)
	}
	params, visible := f.visibility()
	if profile {
		id := idOf(f.query.Get("userId"), "userId")
		f.profileUser(id)
		params["person"] = id
	}
	filter := func(author string) string {
		switch {
		case profile:
			return author + "=:person"
		case scope == "following":
			return "EXISTS(SELECT 1 FROM follows f WHERE f.user_id=:viewer AND f.target_id=" + author + ")"
		default:
			return "1=1"
		}
	}
	// Deduplicate before pagination. Rank only reposts in the requested
	// social circle, and always follow the original's current access policy.
	from := topicFrom + `LEFT JOIN (
        SELECT b.topic_id,b.user_id,b.created_at,v.name,v.role,
            ROW_NUMBER() OVER(PARTITION BY b.topic_id ORDER BY b.created_at DESC,b.user_id DESC) AS row_num
        FROM reposts b JOIN users v ON v.id=b.user_id AND v.banned=0 WHERE ` + filter("b.user_id") + `
    ) boost ON boost.topic_id=t.id AND boost.row_num=1 AND ` + visible + `
    WHERE qt.id IS NULL AND (boost.user_id IS NOT NULL OR (u.banned=0 AND ` + filter("t.user_id") + "))"
	columns := boardTopicColumns(visible, false) + `,boost.user_id AS reposter_id,boost.created_at AS reposted_at,
        boost.name AS reposter_name,boost.role AS reposter_role`
	return f.topicPage(page, params, from, columns+from+" ORDER BY COALESCE(boost.created_at,t.created_at) DESC,t.id DESC")
}
