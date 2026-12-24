package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	_ "golang.org/x/image/webp"
	"image"
	_ "image/jpeg"
	"image/png"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const mib = 1024 * 1024

var avatarPattern = regexp.MustCompile(`^/api/avatar/([1-9]\d{0,15})/([a-f0-9]{64})$`)
var logoPattern = regexp.MustCompile(`^/api/logo/([a-f0-9]{64})$`)
var uploadSlots = make(chan struct{}, 8)

func attachAvatars(db *DB, reply any) {
	people := map[int64][]M{}
	var scan func(string, any)
	scan = func(key string, v any) {
		switch data := v.(type) {
		case M:
			switch key {
			case "user", "profile", "users", "author", "repostedBy", "grantor":
				if id := num(data["id"]); id > 0 {
					people[id] = append(people[id], data)
				}
			}
			for k, item := range data {
				scan(k, item)
			}
		case []M:
			for _, row := range data {
				scan(key, row)
			}
		case []any:
			for _, row := range data {
				scan(key, row)
			}
		}
	}
	scan("", reply)
	if len(people) == 0 {
		return
	}
	args := []any{}
	for id := range people {
		args = append(args, id)
	}
	rows := db.All("SELECT user_id,digest FROM user_avatars WHERE user_id IN ("+strings.TrimSuffix(strings.Repeat("?,", len(args)), ",")+")", args...)
	for _, r := range rows {
		for _, person := range people[num(r["user_id"])] {
			person["avatarUrl"] = fmt.Sprintf("/api/avatar/%v/%v", r["user_id"], r["digest"])
		}
	}
}
func secureMedia(c *C, kind string) {
	h := c.W.Header()
	h.Set("Content-Type", kind)
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("Content-Security-Policy", "default-src 'none'; media-src 'self'; img-src 'self'; sandbox; frame-ancestors 'none'")
}
func serveIcon(c *C) {
	p := c.R.URL.Path
	var row M
	if m := avatarPattern.FindStringSubmatch(p); m != nil {
		row = c.DB.One("SELECT mime,content FROM user_avatars WHERE user_id=? AND digest=?", idOf(m[1]), m[2])
	}
	if m := logoPattern.FindStringSubmatch(p); m != nil {
		row = c.DB.One("SELECT mime,content FROM site_logo WHERE id=1 AND digest=?", m[1])
	}
	b, ok := row["content"].([]byte)
	kind := str(row["mime"])
	if !ok || !(kind == "image/png" || kind == "image/jpeg" || kind == "image/webp") {
		missing()
	}
	secureMedia(c, kind)
	http.ServeContent(c.W, c.R, "", time.Time{}, bytes.NewReader(b))
}
func iconBytes(input, field string) []byte {
	bad := func() { fail(400, "invalid_"+field, "Choose a valid PNG, JPEG or WebP file.", "dataUrl") }
	header, data, ok := strings.Cut(input, ",")
	if !ok {
		bad()
	}
	b, e := base64.StdEncoding.DecodeString(data)
	if e != nil {
		bad()
	}
	if len(b) > 512<<10 {
		fail(413, "too_large", "Image exceeds 512 KiB.", "dataUrl")
	}
	cfg, format, e := image.DecodeConfig(bytes.NewReader(b))
	if e != nil || header != "data:image/"+format+";base64" || cfg.Width > 2048 || cfg.Height > 2048 || cfg.Width < 1 || cfg.Height < 1 {
		bad()
	}
	img, _, e := image.Decode(bytes.NewReader(b))
	if e != nil {
		bad()
	}
	// Re-encode to remove metadata, animation and untrusted container payloads.
	var clean bytes.Buffer
	if e = png.Encode(&clean, img); e != nil {
		bad()
	}
	if clean.Len() > 512<<10 {
		fail(413, "too_large", "Use a smaller image.", "dataUrl")
	}
	return clean.Bytes()
}
func changeIcon(c *C) any {
	avatar := c.R.URL.Path == "/api/me/avatar"
	kind := "logo"
	if avatar {
		needUser(c)
		kind = "avatar"
	} else {
		needAdmin(c)
	}
	if c.R.Method != "PUT" && c.R.Method != "DELETE" {
		missing()
	}
	id := num(c.User["id"])
	var url any
	if avatar {
		c.DB.Exec("DELETE FROM user_avatars WHERE user_id=?", id)
	} else {
		c.DB.Exec("DELETE FROM site_logo WHERE id=1")
	}
	if c.R.Method == "PUT" {
		if len(c.In) != 1 {
			invalid("dataUrl")
		}
		b := iconBytes(str(c.In["dataUrl"]), kind)
		digest := hashString(string(b))
		if avatar {
			c.DB.Exec("INSERT INTO user_avatars(user_id,digest,mime,content) VALUES(?,?,?,?)", id, digest, "image/png", b)
			url = fmt.Sprintf("/api/avatar/%d/%s", id, digest)
		} else {
			c.DB.Exec("INSERT INTO site_logo(id,digest,mime,content) VALUES(1,?,?,?)", digest, "image/png", b)
		}
	}
	if avatar {
		return M{"avatarUrl": url}
	}
	return state(c)
}
func describeMedia(row M) M {
	return M{"id": row["id"], "url": "/api/media/" + str(row["id"]), "type": row["mime"], "size": row["byte_size"]}
}
func removeMedia(c *C, id string) {
	if boardMediaID.MatchString(id) {
		c.After = append(c.After, func() { _ = os.Remove(filepath.Join(c.Dir, "media", id)) })
	}
}

var fileLimits = map[string]int64{"image/jpeg": 8, "image/png": 8, "image/webp": 8, "image/gif": 8, "audio/mp4": 24, "audio/mpeg": 24, "audio/ogg": 24, "audio/wav": 24, "video/mp4": 48, "video/webm": 48}
var mp4Header = regexp.MustCompile(`^ftyp(iso[0-9m]|mp4[12v]|M4[AVB] |avc1|dash|MSNV)`)

func supportedMedia(kind string, header []byte) bool {
	if len(header) < 16 {
		return false
	}
	switch kind {
	case "audio/mp4", "video/mp4":
		return mp4Header.Match(header[4:])
	case "audio/mpeg":
		return bytes.HasPrefix(header, []byte("ID3")) || (header[0] == 0xff && header[1]&0xe0 == 0xe0)
	case "audio/ogg":
		return bytes.HasPrefix(header, []byte("OggS\x00")) && (bytes.Contains(header, []byte("OpusHead")) || bytes.Contains(header, []byte("vorbis")) || bytes.Contains(header, []byte("FLAC")))
	case "audio/wav":
		return string(header[:4]) == "RIFF" && string(header[8:12]) == "WAVE"
	case "video/webm":
		return bytes.HasPrefix(header, []byte{0x1a, 0x45, 0xdf, 0xa3}) && bytes.Contains(header, []byte("webm"))
	}
	return strings.HasPrefix(kind, "image/") && http.DetectContentType(header) == kind
}
func upload(c *C) M {
	select {
	case uploadSlots <- struct{}{}:
		defer func() { <-uploadSlots }()
	default:
		limited(c, time.Second)
	}
	typ, _, _ := mime.ParseMediaType(c.R.Header.Get("Content-Type"))
	aliases := map[string]string{"application/ogg": "audio/ogg", "audio/mp3": "audio/mpeg", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/x-m4a": "audio/mp4", "audio/m4a": "audio/mp4", "video/x-m4v": "video/mp4"}
	if t := aliases[typ]; t != "" {
		typ = t
	}
	limit := fileLimits[typ] * mib
	if limit == 0 || c.R.Header.Get("Content-Encoding") != "" {
		fail(415, "unsupported_media", "Choose a supported file.")
	}
	if c.R.ContentLength > limit {
		fail(413, "too_large", "File too large.")
	}
	owner := idOf(c.User["id"])
	id := uuid()
	f, e := os.OpenFile(filepath.Join(c.Dir, "media", id), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if e != nil {
		fail(503, "media_unavailable", "Check media directory permissions.")
	}
	saved := false
	defer func() {
		f.Close()
		if !saved {
			os.Remove(f.Name())
		}
	}()
	n, err := io.Copy(f, io.LimitReader(c.R.Body, limit+1))
	if err != nil {
		fail(400, "upload_failed", "Upload interrupted.")
	}
	if n > limit {
		fail(413, "too_large", "File too large.")
	}
	b := make([]byte, min(n, 512))
	if _, err = f.ReadAt(b, 0); err != nil || !supportedMedia(typ, b) {
		fail(415, "unsupported_media", "File does not match its type.")
	}
	if f.Sync() != nil || f.Close() != nil {
		fail(503, "media_unavailable", "Could not store file.")
	}
	c.transact(true, func() {
		if num(c.User["id"]) != owner {
			deny()
		}
		const staged = "topic_id IS NULL AND reply_id IS NULL"
		for _, row := range c.DB.All("SELECT id FROM media WHERE "+staged+" AND created_at<? LIMIT 100", stamp(time.Now().Add(-24*time.Hour))) {
			if c.DB.Exec("DELETE FROM media WHERE id=? AND "+staged, row["id"]) == 1 {
				removeMedia(c, str(row["id"]))
			}
		}
		q := c.DB.One("SELECT COUNT(*) AS n,COALESCE(SUM(byte_size),0) AS bytes FROM media WHERE owner_id=? AND "+staged, owner)
		if num(q["n"]) >= 24 || num(q["bytes"])+n > 128*mib {
			fail(429, "media_quota", "Unpublished upload limit reached.")
		}
		c.DB.Exec("INSERT INTO media(id,owner_id,mime,byte_size,created_at) VALUES(?,?,?,?,?)", id, owner, typ, n, now())
	})
	saved = true
	return M{"media": describeMedia(M{"id": id, "mime": typ, "byte_size": n})}
}
func serveMedia(c *C, id string) {
	if !boardMediaID.MatchString(id) {
		missing()
	}
	var row M
	c.transact(false, func() {
		row = c.DB.One("SELECT mime,byte_size,owner_id,topic_id,reply_id FROM media WHERE id=?", id)
		if row == nil || fileLimits[str(row["mime"])] == 0 {
			missing()
		}
		t, r := num(row["topic_id"]), num(row["reply_id"])
		if t == 0 && r == 0 {
			if num(row["owner_id"]) != num(c.User["id"]) || c.User == nil {
				missing()
			}
		} else if !mediaAllowed(c, t, r) {
			missing()
		}
	})
	path := filepath.Join(c.Dir, "media", id)
	if !regular(path) {
		missing()
	}
	f, e := os.Open(path)
	if e != nil {
		missing()
	}
	defer f.Close()
	st, e := f.Stat()
	if e != nil || st.Size() != num(row["byte_size"]) {
		missing()
	}
	secureMedia(c, str(row["mime"]))
	http.ServeContent(c.W, c.R, "", time.Time{}, f)
}
