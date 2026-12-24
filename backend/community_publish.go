package main

// The article, moderation decision and attachment ownership transition share
// a single transaction. A failed validation cannot publish a partial article.
func (f *board) createTopic() M {
	needUser(f.C)
	if f.admin {
		deny()
	}
	if v := f.In["membersOnly"]; v != nil && boolean(v, "membersOnly") {
		deny()
	}
	if f.In["requiredPlanId"] != nil {
		invalid("requiredPlanId")
	}
	title := text(f.In["title"], "title", 2, 140)
	body := text(defaultVal(f.In, "body", ""), "body", 0, 20000)
	category := f.validateCategory(f.In["categoryId"])
	at := now()
	id := f.DB.Insert("INSERT INTO topics(category_id,user_id,title,body,created_at,updated_at) VALUES(?,?,?,?,?,?)", category, f.viewer, title, body, at, at)
	f.saveMedia("topic_id", id, body)
	f.enqueue("topic", id, title, body)
	return f.getTopic(id, 0)
}

func (f *board) topicRoute(id int64, action string) M {
	method := f.R.Method
	if method == "GET" && action == "" {
		return f.getTopic(id, f.page())
	}
	needUser(f.C)
	if method == "POST" && action == "replies" && f.admin {
		deny()
	}
	topic := f.DB.One("SELECT t.*,q.id AS pending FROM topics t LEFT JOIN review_queue q ON q.topic_id=t.id WHERE t.id=?", id)
	deleting := method == "DELETE" && action == ""
	if topic == nil {
		if deleting {
			return f.removeReceipt("topic", id)
		}
		missing()
	}
	if deleting && (f.admin || num(topic["user_id"]) == f.viewer) {
		return f.deletePost("topics", id)
	}
	if topic["pending"] != nil {
		missing()
	}
	if method == "POST" {
		switch action {
		case "repost":
			if f.admin {
				deny()
			}
			// Withdrawal remains available when membership has expired.
			if f.DB.Exec("DELETE FROM reposts WHERE user_id=? AND topic_id=?", f.viewer, id) == 0 {
				f.requireReadable(topic)
				f.DB.Exec("INSERT INTO reposts(topic_id,user_id,created_at) VALUES(?,?,?)", id, f.viewer, now())
			}
			return f.getTopic(id, 0)
		case "like", "save":
			table := "saves"
			if action == "like" {
				f.requireReadable(topic)
				table = "likes"
			}
			if f.DB.Exec("DELETE FROM "+table+" WHERE topic_id=? AND user_id=?", id, f.viewer) == 0 {
				f.DB.Exec("INSERT INTO "+table+"(topic_id,user_id) VALUES(?,?)", id, f.viewer)
			}
			return f.getTopic(id, 0)
		case "replies":
			f.requireReadable(topic)
			if flag(topic["locked"]) {
				fail(403, "locked", "This topic is locked.")
			}
			at := now()
			body := text(defaultVal(f.In, "body", ""), "body", 0, 20000)
			reply := f.DB.Insert("INSERT INTO replies(topic_id,user_id,body,created_at,updated_at) VALUES(?,?,?,?,?)", id, f.viewer, body, at, at)
			f.saveMedia("reply_id", reply, body)
			f.enqueue("reply", reply, body)
			return M{"reply": f.getReply(reply)}
		}
	}
	if action != "" {
		missing()
	}
	f.requireReadable(topic)
	if deleting {
		f.requireAction(topic, topic, "delete")
		return f.deletePost("topics", id)
	}
	if method != "PATCH" {
		missing()
	}
	return f.editTopic(id, topic)
}

func (f *board) editTopic(id int64, topic M) M {
	original := num(topic["category_id"])
	category := original
	if v, ok := f.In["categoryId"]; ok {
		category = f.validateCategory(v)
	}
	moving := category != original
	own := num(topic["user_id"]) == f.viewer
	if moving && !f.admin {
		ownMove := own && !flag(topic["locked"]) && !flag(topic["pinned"]) && !flag(topic["members_only"])
		// A delegated move must be allowed at both ends and may not
		// smuggle in unrelated changes based on source-only rights.
		if !ownMove && (!f.can(original, "move") || !f.can(category, "move") || len(f.In) != 1) {
			deny()
		}
	}
	_, setTitle := f.In["title"]
	_, setBody := f.In["body"]
	_, setMedia := f.In["media"]
	if setTitle || setBody || setMedia {
		f.requireAction(topic, topic, "edit")
	}
	restricted := func(key, column, permission string) bool {
		current := flag(topic[column])
		raw, ok := f.In[key]
		if !ok {
			return current
		}
		desired := boolean(raw, key)
		if desired != current && !f.admin && (permission == "" || moving || !f.can(original, permission)) {
			deny()
		}
		return desired
	}
	title, body := str(topic["title"]), str(topic["body"])
	if setTitle {
		title = text(f.In["title"], "title", 2, 140)
	}
	if setBody {
		body = text(f.In["body"], "body", 0, 20000)
	}
	updated := str(topic["updated_at"])
	changed := title != topic["title"] || body != topic["body"]
	if changed || setMedia {
		updated = now()
	}
	membersOnly := restricted("membersOnly", "members_only", "")
	tier := f.requiredTier(topic["required_plan_id"], membersOnly)
	pin := restricted("pinned", "pinned", "pin")
	lock := restricted("locked", "locked", "lock")
	f.DB.Exec(`UPDATE topics SET title=?,body=?,category_id=?,pinned=?,locked=?,members_only=?,required_plan_id=?,updated_at=? WHERE id=?`,
		title, body, category, boardBit(pin), boardBit(lock), boardBit(membersOnly), tier, updated, id)
	f.saveMedia("topic_id", id, body)
	if changed && f.enqueue("topic", id, title, body) && !own {
		return M{"topic": M{"id": id, "reviewStatus": "pending"}}
	}
	return f.getTopic(id, 0)
}

func (f *board) replyRoute(id int64, action string) M {
	method := f.R.Method
	if action != "" && method != "POST" {
		missing()
	}
	needUser(f.C)
	row := f.DB.One("SELECT r.*,q.id AS pending FROM replies r LEFT JOIN review_queue q ON q.reply_id=r.id WHERE r.id=?", id)
	if row == nil {
		if method == "DELETE" {
			return f.removeReceipt("reply", id)
		}
		missing()
	}
	own := f.viewer == num(row["user_id"])
	if method == "DELETE" && (own || f.admin) {
		return f.deletePost("replies", id)
	}
	if row["pending"] != nil {
		missing()
	}
	topic := f.DB.One("SELECT t.* FROM topics t WHERE t.id=? AND "+publicTopic, row["topic_id"])
	if topic == nil {
		missing()
	}
	if action == "like" {
		f.requireReadable(topic)
		if f.DB.Exec("DELETE FROM reply_likes WHERE user_id=? AND reply_id=?", f.viewer, id) == 0 {
			f.DB.Exec("INSERT INTO reply_likes(reply_id,user_id) VALUES(?,?)", id, f.viewer)
		}
		return M{"reply": f.getReply(id)}
	}
	if method == "DELETE" {
		f.requireAction(topic, row, "deleteReplies")
		return f.deletePost("replies", id)
	}
	f.requireAction(topic, row, "editReplies")
	if method != "PATCH" {
		missing()
	}
	body := text(defaultVal(f.In, "body", row["body"]), "body", 0, 20000)
	f.DB.Exec("UPDATE replies SET body=?,updated_at=? WHERE id=?", body, now(), id)
	f.saveMedia("reply_id", id, body)
	if body != row["body"] && f.enqueue("reply", id, body) && !own {
		return M{"reply": M{"id": id, "topicId": row["topic_id"], "reviewStatus": "pending"}}
	}
	return M{"reply": f.getReply(id)}
}
