package main

import (
	"regexp"
	"time"
)

var boardMediaID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

// Do not infer access from knowing the opaque file ID. Check the parent
// discussion, pending status and current membership in the same DB snapshot.
func mediaAllowed(c *C, topicID, replyID int64) bool {
	var row M
	switch {
	case topicID > 0 && replyID == 0:
		row = c.DB.One(`SELECT t.user_id,t.category_id,t.members_only,t.required_plan_id,
            qt.id AS pending_topic FROM topics t LEFT JOIN review_queue qt ON qt.topic_id=t.id WHERE t.id=?`, topicID)
	case replyID > 0 && topicID == 0:
		row = c.DB.One(`SELECT t.user_id,t.category_id,t.members_only,t.required_plan_id,
            r.user_id AS reply_author,qt.id AS pending_topic,qr.id AS pending_reply
            FROM replies r JOIN topics t ON t.id=r.topic_id
            LEFT JOIN review_queue qt ON qt.topic_id=t.id
            LEFT JOIN review_queue qr ON qr.reply_id=r.id WHERE r.id=?`, replyID)
	}
	if row == nil {
		return false
	}
	if c.User["role"] == "admin" {
		return true
	}
	viewer := num(c.User["id"])
	if row["pending_reply"] != nil {
		return viewer != 0 && viewer == num(row["reply_author"])
	}
	if row["pending_topic"] != nil {
		return replyID == 0 && viewer != 0 && viewer == num(row["user_id"])
	}
	f := &board{C: c, viewer: viewer}
	if flag(row["members_only"]) {
		f.grants = moderationFor(c.DB, c.User)
	}
	return f.canRead(row)
}

type boardMedia map[int64][]M

func (files boardMedia) forID(id any) []M {
	if list := files[num(id)]; list != nil {
		return list
	}
	return []M{}
}

func (f *board) mediaBatch(column string, ids []int64) boardMedia {
	files := boardMedia{}
	if len(ids) == 0 {
		return files
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	for _, file := range f.DB.All("SELECT id,mime,byte_size,"+column+" FROM media WHERE "+column+" IN ("+boardMarkers(len(ids))+") ORDER BY position_index", args...) {
		id := num(file[column])
		files[id] = append(files[id], describeMedia(file))
	}
	return files
}

func boardInvalidMedia() {
	fail(400, "invalid_media", "Choose up to six attachments for this post.")
}

// Call with a freshly inserted or authorized parent. The same transaction
// either links every staged file in order or restores all prior associations.
func (f *board) saveMedia(column string, parent int64, body string) {
	request, present := f.In["media"]
	if !present && body != "" {
		return
	}
	old := map[string]bool{}
	for _, row := range f.DB.All("SELECT id FROM media WHERE "+column+"=?", parent) {
		old[str(row["id"])] = true
	}
	if !present {
		if len(old) == 0 {
			invalid("body")
		}
		return
	}
	list, ok := request.([]any)
	if !ok || len(list) > 6 {
		boardInvalidMedia()
	}
	if len(list) == 0 && body == "" {
		invalid("body")
	}
	cutoff := stamp(time.Now().Add(-time.Hour))
	seen := map[string]bool{}
	var size int64
	for i, value := range list {
		key := str(value)
		if !boardMediaID.MatchString(key) || seen[key] {
			boardInvalidMedia()
		}
		seen[key] = true
		row := f.DB.One("SELECT byte_size FROM media WHERE id=?", key)
		if row == nil {
			boardInvalidMedia()
		}
		size += num(row["byte_size"])
		if size > 64<<20 {
			fail(413, "too_large", "This upload exceeds the size limit.")
		}
		if old[key] {
			f.DB.Exec("UPDATE media SET position_index=? WHERE id=?", i, key)
		} else {
			linked := f.DB.Exec("UPDATE media SET "+column+`=?,position_index=? WHERE id=? AND owner_id=?
                AND created_at>=? AND topic_id IS NULL AND reply_id IS NULL`, parent, i, key, f.viewer, cutoff)
			if linked != 1 {
				boardInvalidMedia()
			}
		}
	}
	for key := range old {
		if !seen[key] {
			f.DB.Exec("DELETE FROM media WHERE id=?", key)
			removeMedia(f.C, key)
		}
	}
}

func (f *board) deletePost(table string, id int64) M {
	where := "reply_id=?"
	args := []any{id}
	if table == "topics" {
		where = "topic_id=? OR reply_id IN (SELECT id FROM replies WHERE topic_id=?)"
		args = append(args, id)
	}
	files := f.DB.All("SELECT id FROM media WHERE "+where, args...)
	if f.DB.Exec("DELETE FROM "+table+" WHERE id=?", id) != 1 {
		missing()
	}
	// removeMedia registers a post-commit callback, never delete on rollback.
	for _, file := range files {
		removeMedia(f.C, str(file["id"]))
	}
	return M{"ok": true}
}
