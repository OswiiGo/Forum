package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Keep sessions and the database real. Provision normal member accounts directly
// so these tests do not depend on solving an interactive registration challenge.
type boardFixture struct {
	t         *testing.T
	app       *app
	server    *httptest.Server
	root, dir string
	cookies   map[int]*http.Cookie
}

const (
	boardGuest = iota
	boardOwner
	boardWriter
	boardReader
	boardHelper
	boardOther
)

func boardSetup(t *testing.T) *boardFixture {
	t.Helper()
	t.Setenv("FORUM_DB", "")
	t.Setenv("DATABASE_URL", "")
	t.Setenv("SETUP_TOKEN", "")
	b := &boardFixture{t: t, root: t.TempDir(), dir: t.TempDir(), cookies: map[int]*http.Cookie{}}
	if err := os.Mkdir(filepath.Join(b.root, "dist"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"dist/index.html", "install.html"} {
		if err := os.WriteFile(filepath.Join(b.root, p), []byte("test"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	b.start()
	t.Cleanup(b.stop)
	b.call(boardOwner, "POST", "setup", M{
		"database": M{"engine": "sqlite"}, "username": "Owner", "password": randomHex(20), "email": "owner@example.test",
	}, 200)
	b.app.db.Tx(func(tx *DB) {
		for i, name := range []string{"Writer", "Reader", "Helper", "Other"} {
			id := tx.Insert("INSERT INTO users(name,name_key,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)",
				name, keyOf(name), keyOf(name)+"@example.test", randomHex(24), "member", now())
			if int(id) != i+boardWriter {
				panic("unexpected user ID")
			}
			rec := httptest.NewRecorder()
			c := &C{DB: tx, R: httptest.NewRequest("GET", b.server.URL, nil), W: rec, Origin: b.server.URL}
			issueSession(c, id)
			for _, action := range c.After {
				action()
			}
			b.cookies[int(id)] = rec.Result().Cookies()[0]
		}
	})
	return b
}

func (b *boardFixture) start() {
	a, err := openApp(b.root, b.dir, "", "127.0.0.1")
	if err != nil {
		b.t.Fatal(err)
	}
	b.app = a
	b.server = httptest.NewServer(a)
}
func (b *boardFixture) stop() {
	b.server.Close()
	b.app.close()
}

func (b *boardFixture) request(who int, method, path, mime string, body []byte, want int) []byte {
	b.t.Helper()
	req, err := http.NewRequest(method, b.server.URL+"/api/"+path, bytes.NewReader(body))
	if err != nil {
		b.t.Fatal(err)
	}
	req.Header.Set("Origin", b.server.URL)
	req.Header.Set("Content-Type", mime)
	if cookie := b.cookies[who]; cookie != nil {
		req.AddCookie(cookie)
	}
	if want == 206 {
		req.Header.Set("Range", "bytes=0-7")
	}
	res, err := b.server.Client().Do(req)
	if err != nil {
		b.t.Fatal(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		b.t.Fatal(err)
	}
	if res.StatusCode != want {
		var response M
		_ = json.Unmarshal(data, &response)
		b.t.Fatalf("%s %s as user %d: want %d, got %d (%v %v)", method, path, who, want, res.StatusCode, response["error"], response["field"])
	}
	if path == "setup" && want == 200 {
		b.cookies[who] = res.Cookies()[0]
	}
	return data
}

func (b *boardFixture) call(who int, method, path string, input M, want int) M {
	b.t.Helper()
	var data []byte
	var err error
	if input != nil {
		data, err = json.Marshal(input)
		if err != nil {
			b.t.Fatal(err)
		}
	}
	var out M
	raw := b.request(who, method, path, "application/json", data, want)
	if err = json.Unmarshal(raw, &out); err != nil {
		b.t.Fatalf("%s %s: %v", method, path, err)
	}
	return out
}
func (b *boardFixture) get(who int, path string) M {
	b.t.Helper()
	return b.call(who, "GET", path, nil, 200)
}
func (b *boardFixture) count(who int, path string, n int) {
	b.t.Helper()
	total := b.get(who, path)["total"]
	if total != float64(n) {
		b.t.Fatalf("%s: user %d sees total %v, want %d", path, who, total, n)
	}
}
func boardItem(m M, key string) M { return m[key].([]any)[0].(M) }
func boardDraft() M {
	return M{"categoryId": 1, "title": "The tide is turning", "body": "Our private coastline"}
}
func boardURL(kind string, row M) string { return fmt.Sprintf("%s/%d", kind, num(row["id"])) }

func TestCommunitySettings(t *testing.T) {
	b := boardSetup(t)
	b.call(boardGuest, "PATCH", "settings", M{"language": "zh"}, 401)
	b.call(boardWriter, "PATCH", "settings", M{"language": "zh"}, 403)
	b.call(boardWriter, "PUT", "me/language", M{"language": "zh"}, 200)
	b.call(boardOwner, "PATCH", "settings", M{"language": "en", "multilingual": false, "registrationMode": "invite"}, 200)
	b.call(boardOwner, "PATCH", "settings", M{"theme": "ink", "registrationOpen": true}, 200)
	b.call(boardReader, "PUT", "me/language", M{"language": "zh"}, 403)
	b.call(boardWriter, "PATCH", "settings", M{"multilingual": true}, 403)
	b.call(boardOwner, "PATCH", "settings", M{"multilingual": "yes"}, 400)
	b.stop()
	b.start()
	s := b.get(boardGuest, "state")["site"].(M)
	if s["multilingual"] != false || s["language"] != "en" || s["theme"] != "ink" || s["registrationMode"] != "invite" {
		t.Fatal("incorrect settings after restart")
	}
	b.call(boardOwner, "PATCH", "settings", M{"multilingual": true}, 200)
	if b.get(boardWriter, "state")["user"].(M)["language"] != "zh" {
		t.Fatal("language preference did not survive restart")
	}
	b.call(boardReader, "PUT", "me/language", M{"language": "zh"}, 200)
	b.call(boardReader, "PUT", "me/language", M{"language": nil}, 200)
	b.call(boardOwner, "PATCH", "settings", M{"registrationOpen": false}, 200)
	if b.get(boardGuest, "state")["site"].(M)["registrationMode"] != "closed" {
		t.Fatal("old clients cannot close registration")
	}
	b.call(boardWriter, "GET", "users", nil, 403)
	b.call(boardReader, "POST", "categories", M{"name": "Journals"}, 403)
	b.call(boardOwner, "POST", "categories", M{"name": "Journals"}, 200)
	b.call(boardOwner, "POST", "categories", M{"name": "journals"}, 409)
	b.call(boardOwner, "PATCH", "categories/5", M{"description": "Keep notes", "color": "#441177"}, 200)
	b.call(boardOwner, "DELETE", "categories/5", nil, 200)
	b.count(boardOwner, "users?q=reader", 1)
}

func TestCommunitySocial(t *testing.T) {
	b := boardSetup(t)
	b.call(boardGuest, "POST", "topics", boardDraft(), 401)
	b.call(boardOwner, "POST", "topics", boardDraft(), 403)
	topic := b.call(boardWriter, "POST", "topics", boardDraft(), 200)["topic"].(M)
	path := boardURL("topics", topic)
	b.call(boardOwner, "DELETE", "categories/1", nil, 409)
	b.call(boardOwner, "POST", path+"/replies", M{"body": "no"}, 403)
	b.call(boardOwner, "POST", path+"/repost", nil, 403)
	b.call(boardWriter, "PATCH", path, M{"pinned": true}, 403)
	b.call(boardReader, "PATCH", path, M{"title": "Overwritten"}, 403)
	b.call(boardReader, "POST", path+"/like", nil, 200)
	b.call(boardReader, "POST", path+"/save", nil, 200)
	b.call(boardReader, "POST", path+"/repost", nil, 200)
	reply := b.call(boardReader, "POST", path+"/replies", M{"body": "Nice!"}, 200)["reply"].(M)
	replyPath := boardURL("replies", reply)
	b.call(boardWriter, "POST", replyPath+"/like", nil, 200)
	detail := b.get(boardReader, path)
	topic = detail["topic"].(M)
	if topic["liked"] != true || topic["saved"] != true || topic["reposted"] != true || num(topic["replyCount"]) != 1 || num(boardItem(detail, "replies")["likeCount"]) != 1 {
		t.Fatal("missing engagement")
	}
	b.count(boardGuest, "topics?sort=popular&q=COASTLINE", 1)
	b.count(boardGuest, "topics?sort=unanswered", 0)
	b.count(boardReader, "topics?sort=saved", 1)
	b.count(boardReader, "topics?sort=mine", 0)
	b.count(boardGuest, "feed", 1)
	b.count(boardHelper, "feed?scope=following", 0)
	b.call(boardHelper, "POST", "profiles/3/follow", nil, 200)
	b.call(boardHelper, "POST", "profiles/4/follow", nil, 400)
	b.count(boardGuest, "profiles/3/followers", 1)
	b.count(boardGuest, "profiles/4/following", 1)
	feed := b.get(boardHelper, "feed?scope=following")
	if num(feed["total"]) != 1 || boardItem(feed, "topics")["repostedBy"].(M)["name"] != "Reader" {
		t.Fatal("expected a single repost in following feed")
	}
	b.call(boardOwner, "PATCH", path, M{"membersOnly": true}, 200)
	b.count(boardHelper, "feed?scope=following", 0)
	b.count(boardGuest, "feed?userId=3", 0)
	b.count(boardGuest, "topics?q=coastline", 0)
	if num(b.get(boardGuest, "profiles/3")["profile"].(M)["repostCount"]) != 0 {
		t.Fatal("private repost count leaked")
	}
	restricted := b.get(boardReader, path)
	if restricted["topic"].(M)["body"] != "" || len(restricted["replies"].([]any)) > 0 {
		t.Fatal("membership check failed")
	}
	b.call(boardReader, "POST", path+"/like", nil, 403)
	b.call(boardReader, "POST", path+"/repost", nil, 200)
	b.call(boardReader, "POST", path+"/repost", nil, 403)
	b.call(boardReader, "PUT", "admin/memberships/3", M{"days": 2}, 403)
	b.app.db.Tx(func(tx *DB) {
		tx.Exec("INSERT INTO memberships(user_id,expires_at) VALUES(?,?)", boardReader, stamp(time.Now().Add(24*time.Hour)))
	})
	b.call(boardOwner, "PUT", "admin/memberships/3", M{"days": 2}, 200)
	b.count(boardReader, "topics?q=coastline", 1)
	if b.get(boardReader, path)["topic"].(M)["body"] != boardDraft()["body"] {
		t.Fatal("membership did not grant access")
	}
	summary := b.get(boardOwner, "admin/overview")
	if len(summary["activity"].([]any)) != 14 || num(summary["stats"].(M)["members"]) != 1 || num(summary["stats"].(M)["replies"]) != 1 {
		t.Fatal("incorrect overview")
	}
	b.call(boardOwner, "DELETE", "admin/memberships/3", nil, 200)
	b.call(boardReader, "DELETE", replyPath, nil, 200)
	b.call(boardOwner, "DELETE", path, nil, 200)
	b.count(boardReader, "topics?sort=saved", 0)
	b.count(boardGuest, "feed", 0)
}

func (b *boardFixture) upload(who int) M {
	b.t.Helper()
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		b.t.Fatal(err)
	}
	var response M
	if err := json.Unmarshal(b.request(who, "POST", "media", "image/png", data.Bytes(), 200), &response); err != nil {
		b.t.Fatal(err)
	}
	return response["media"].(M)
}

func TestCommunityAttachments(t *testing.T) {
	b := boardSetup(t)
	file := b.upload(boardWriter)
	path := strings.TrimPrefix(file["url"].(string), "/api/")
	b.request(boardReader, "GET", path, "", nil, 404)
	post := M{"title": "A photograph", "categoryId": 1, "media": []any{file["id"]}}
	b.call(boardReader, "POST", "topics", post, 400)
	post["media"] = []any{file["id"], uuid()}
	b.call(boardWriter, "POST", "topics", post, 400)
	b.count(boardGuest, "topics", 0)
	post["media"] = []any{file["id"]}
	topic := boardURL("topics", b.call(boardWriter, "POST", "topics", post, 200)["topic"].(M))
	b.request(boardGuest, "GET", path, "", nil, 206)
	b.call(boardWriter, "POST", topic+"/replies", post, 400)
	second := b.upload(boardReader)
	rpath := strings.TrimPrefix(second["url"].(string), "/api/")
	b.call(boardReader, "POST", topic+"/replies", M{"media": []any{second["id"]}}, 200)
	b.request(boardGuest, "GET", rpath, "", nil, 200)
	b.call(boardReader, "PATCH", topic, M{"media": []any{}}, 403)
	b.call(boardOwner, "PATCH", topic, M{"media": []any{}}, 400)
	b.call(boardOwner, "PATCH", topic, M{"membersOnly": true}, 200)
	b.request(boardReader, "GET", path, "", nil, 404)
	b.request(boardReader, "GET", rpath, "", nil, 404)
	b.request(boardWriter, "GET", rpath, "", nil, 200)
	b.call(boardOwner, "POST", "admin/moderators", M{"userId": 3, "categoryId": 1, "permissions": []string{"readRestricted"}}, 200)
	b.request(boardReader, "GET", rpath, "", nil, 200)
	b.call(boardOwner, "DELETE", topic, nil, 200)
	b.request(boardOwner, "GET", path, "", nil, 404)
	b.request(boardOwner, "GET", rpath, "", nil, 404)
	remaining, err := os.ReadDir(filepath.Join(b.dir, "media"))
	if err != nil || len(remaining) > 0 {
		t.Fatalf("unremoved attachments: %d, %v", len(remaining), err)
	}
}

func (b *boardFixture) grant(who, target, category, want int, permissions ...string) M {
	b.t.Helper()
	out := b.call(who, "POST", "admin/moderators", M{"userId": target, "categoryId": category, "permissions": permissions}, want)
	grant, _ := out["grant"].(M)
	return grant
}

func TestCommunityGrants(t *testing.T) {
	b := boardSetup(t)
	path := boardURL("topics", b.call(boardWriter, "POST", "topics", boardDraft(), 200)["topic"].(M))
	other := boardDraft()
	other["categoryId"] = 2
	b.call(boardWriter, "POST", "topics", other, 200)
	b.call(boardReader, "GET", "admin/topics", nil, 403)
	b.grant(boardReader, boardHelper, 1, 403, "pin")
	top := b.grant(boardOwner, boardReader, 1, 200, "delegate", "pin", "lock", "move")
	b.count(boardReader, "admin/topics", 1)
	b.count(boardReader, "admin/moderators/candidates?category=1&q=helper", 1)
	b.count(boardReader, "admin/moderators/candidates?category=1&q=example.test", 0)
	b.call(boardReader, "GET", "admin/moderators/candidates?category=2", nil, 403)
	b.call(boardReader, "GET", "admin/topics?category=2", nil, 403)
	b.call(boardReader, "GET", "admin/review/settings", nil, 403)
	b.call(boardReader, "PATCH", "settings", M{"registrationMode": "closed"}, 403)
	b.grant(boardReader, boardHelper, 1, 403, "delete")
	b.grant(boardReader, boardHelper, 2, 403, "pin")
	child := b.grant(boardReader, boardHelper, 1, 200, "pin", "lock", "delegate")
	b.grant(boardHelper, boardOther, 1, 200, "pin", "lock")
	b.grant(boardOwner, boardHelper, 2, 200, "lock")
	b.count(boardReader, "admin/moderators", 3)
	b.call(boardReader, "PATCH", path, M{"categoryId": 2}, 403)
	b.call(boardReader, "DELETE", path, nil, 403)
	b.call(boardOther, "PATCH", path, M{"pinned": true}, 200)
	b.call(boardOther, "PATCH", path, M{"locked": true}, 200)
	b.call(boardWriter, "POST", path+"/replies", M{"body": "locked"}, 403)
	root := boardURL("admin/moderators", top)
	b.call(boardReader, "DELETE", root, nil, 403)
	b.call(boardReader, "PATCH", boardURL("admin/moderators", child), M{"permissions": []string{"delete"}}, 403)
	out := b.call(boardOwner, "PATCH", root, M{"permissions": []string{"lock", "delegate"}}, 200)
	if num(out["grant"].(M)["descendants"]) != 2 {
		t.Fatal("grant subtree size")
	}
	b.call(boardOwner, "PATCH", root, M{"permissions": []string{"lock", "pin", "delegate"}}, 200)
	b.call(boardOther, "PATCH", path, M{"pinned": false}, 403)
	b.call(boardOther, "PATCH", path, M{"locked": false}, 200)
	b.call(boardOwner, "PATCH", "users/3", M{"banned": true}, 200)
	b.call(boardReader, "GET", "admin/topics", nil, 401)
	b.call(boardOther, "PATCH", path, M{"locked": true}, 403)
	b.call(boardHelper, "PATCH", path, M{"locked": true}, 403)
	b.count(boardOwner, "admin/moderators", 1)
	b.count(boardHelper, "admin/topics?category=2", 1)
}

func (b *boardFixture) enableReview() {
	b.t.Helper()
	settings := M{"enabled": true, "keywords": []string{"Coastline", "ＣＯＡＳＴＬＩＮＥ"}}
	b.call(boardReader, "PUT", "admin/review/settings", settings, 403)
	if len(b.call(boardOwner, "PUT", "admin/review/settings", settings, 200)["keywords"].([]any)) != 1 {
		b.t.Fatal("keywords were not normalized")
	}
}

func (b *boardFixture) decision(path string, id any, decision string, want int) {
	b.t.Helper()
	b.call(boardOwner, "POST", "admin/review/"+path, M{"reviewId": id, "decision": decision}, want)
}

func TestCommunityReview(t *testing.T) {
	b := boardSetup(t)
	b.enableReview()
	submitted := b.call(boardWriter, "POST", "topics", boardDraft(), 200)["topic"].(M)
	if submitted["reviewStatus"] != "pending" {
		t.Fatal("new topic was not held for review")
	}
	path := boardURL("topics", submitted)
	item := boardItem(b.get(boardOwner, "admin/review"), "items")
	if item["kind"] != "topic" || num(item["id"]) != num(submitted["id"]) {
		t.Fatal("wrong queue item")
	}
	decisionPath := boardURL("topic", item)
	b.call(boardReader, "GET", path, nil, 404)
	b.call(boardReader, "POST", path+"/like", nil, 404)
	b.call(boardReader, "GET", "admin/review", nil, 403)
	b.call(boardReader, "POST", "admin/review/"+decisionPath, M{"reviewId": item["reviewId"], "decision": "approve"}, 403)
	b.count(boardGuest, "feed", 0)
	b.count(boardOwner, "admin/topics", 0)
	b.count(boardGuest, "topics?q=coastline", 0)
	b.count(boardWriter, "topics?sort=mine", 1)
	b.call(boardWriter, "DELETE", path, nil, 200)
	b.count(boardOwner, "admin/review", 0)
	b.decision(decisionPath, item["reviewId"], "approve", 409)
	b.count(boardWriter, "topics?sort=mine", 0)

	submitted = b.call(boardWriter, "POST", "topics", boardDraft(), 200)["topic"].(M)
	path = boardURL("topics", submitted)
	item = boardItem(b.get(boardOwner, "admin/review"), "items")
	decisionPath = boardURL("topic", item)
	b.decision(decisionPath, item["reviewId"], "approve", 200)
	b.count(boardGuest, "feed", 1)
	file := b.upload(boardReader)
	filePath := strings.TrimPrefix(file["url"].(string), "/api/")
	r := b.call(boardReader, "POST", path+"/replies", M{"body": "Coast\u200bline", "media": []any{file["id"]}}, 200)["reply"].(M)
	if r["reviewStatus"] != "pending" || num(b.get(boardGuest, path)["total"]) != 0 {
		t.Fatal("pending reply leaked")
	}
	ri := boardItem(b.get(boardOwner, "admin/review"), "items")
	if ri["kind"] != "reply" || ri["author"].(M)["name"] != "Reader" {
		t.Fatal("wrong reply in queue")
	}
	b.request(boardGuest, "GET", filePath, "", nil, 404)
	b.request(boardReader, "GET", filePath, "", nil, 200)
	b.request(boardOwner, "GET", filePath, "", nil, 200)
	b.decision(boardURL("reply", ri), ri["reviewId"], "reject", 200)
	b.request(boardReader, "GET", filePath, "", nil, 404)
	receipt := boardItem(b.get(boardReader, "my/reviews"), "items")
	if receipt["reviewStatus"] != "rejected" || receipt["body"] != "" || len(receipt["media"].([]any)) != 0 {
		t.Fatal("rejected reply content retained")
	}
	b.count(boardWriter, "my/reviews", 0)
	b.call(boardWriter, "PATCH", path, M{"title": "Updated title"}, 200)
	b.decision(decisionPath, item["reviewId"], "approve", 409)
	if boardItem(b.get(boardReader, "my/reviews"), "items")["topicId"] != nil {
		t.Fatal("reply history revealed hidden parent")
	}
	item = boardItem(b.get(boardOwner, "admin/review"), "items")
	b.decision(decisionPath, item["reviewId"], "reject", 200)
	b.stop()
	b.start()
	b.count(boardReader, "my/reviews", 0)
	b.count(boardOwner, "admin/review", 0)
	b.count(boardGuest, "feed", 0)
	b.call(boardReader, "GET", path, nil, 404)
	receipt = boardItem(b.get(boardWriter, "topics?sort=mine"), "topics")
	if receipt["reviewStatus"] != "rejected" || receipt["body"] != "" {
		t.Fatal("incorrect private rejection receipt")
	}
	b.call(boardReader, "DELETE", path, nil, 404)
	b.call(boardWriter, "DELETE", path, nil, 200)
	b.count(boardWriter, "topics?sort=mine", 0)
}

func TestCommunityReviewRace(t *testing.T) {
	b := boardSetup(t)
	b.enableReview()
	for _, withdraw := range []bool{false, true} {
		post := b.call(boardWriter, "POST", "topics", boardDraft(), 200)["topic"].(M)
		review := boardItem(b.get(boardOwner, "admin/review"), "items")
		path := boardURL("topics", post)
		start := make(chan struct{})
		results := make(chan int, 2)
		for _, decision := range []string{"approve", "reject"} {
			payload, _ := json.Marshal(M{"decision": decision, "reviewId": review["reviewId"]})
			req, err := http.NewRequest("POST", b.server.URL+"/api/admin/review/"+boardURL("topic", review), bytes.NewReader(payload))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Origin", b.server.URL)
			req.Header.Set("Content-Type", "application/json")
			req.AddCookie(b.cookies[boardOwner])
			go func() {
				<-start
				res, err := b.server.Client().Do(req)
				if err != nil {
					results <- 0
					return
				}
				res.Body.Close()
				results <- res.StatusCode
			}()
		}
		close(start)
		if withdraw {
			b.call(boardWriter, "DELETE", path, nil, 200)
		}
		successes := 0
		for range 2 {
			switch status := <-results; status {
			case 200:
				successes++
			case 409:
			default:
				t.Fatalf("unexpected review result %d", status)
			}
		}
		if successes > 1 || !withdraw && successes != 1 {
			t.Fatalf("%d concurrent decisions succeeded", successes)
		}
		if !withdraw {
			b.call(boardWriter, "DELETE", path, nil, 200)
		}
		b.count(boardWriter, "topics?sort=mine", 0)
		b.count(boardOwner, "admin/review", 0)
	}
}
