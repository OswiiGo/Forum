package main

import (
	"bytes"
	"image/png"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"sync"
	"time"
)

var diceThumbPath = regexp.MustCompile(`^/avatars/dice-thumb/([0-9]{1,128})\.png$`)

type thumbRequest struct {
	done  chan struct{}
	image []byte
}

type diceThumb struct {
	client  http.Client
	mu      sync.Mutex
	cache   map[string][]byte
	order   []string
	pending map[string]*thumbRequest
}

func newDiceThumb() *diceThumb {
	return &diceThumb{
		client: http.Client{
			Timeout:       5 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		cache:   make(map[string][]byte),
		pending: make(map[string]*thumbRequest),
	}
}

// Create a fresh request for the public number. No session, query or client headers leave the forum.
func (d *diceThumb) load(id string) []byte {
	const limit = 64 << 10
	res, err := d.client.Get("https://dice-thumb.oswiigo.com/v1/" + id + ".png")
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "image/png" || res.ContentLength > limit {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(data) > limit {
		return nil
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width != 512 || cfg.Height != 512 {
		return nil
	}
	reader := bytes.NewReader(data)
	if _, err := png.Decode(reader); err != nil || reader.Len() != 0 {
		return nil
	}
	return data
}

func (d *diceThumb) get(id string) []byte {
	d.mu.Lock()
	if request := d.pending[id]; request != nil {
		d.mu.Unlock()
		<-request.done
		return request.image
	}
	if image := d.cache[id]; image != nil || len(d.pending) >= 32 {
		d.mu.Unlock()
		return image
	}
	request := &thumbRequest{done: make(chan struct{})}
	d.pending[id] = request
	d.mu.Unlock()
	image := d.load(id)
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.pending, id)
	request.image = image
	close(request.done)
	if image != nil {
		if len(d.order) >= 256 {
			delete(d.cache, d.order[0])
			d.order = d.order[1:]
		}
		d.cache[id] = image
		d.order = append(d.order, id)
	}
	return image
}

func (d *diceThumb) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	match := diceThumbPath.FindStringSubmatch(r.URL.RequestURI())
	if match == nil || r.Method != "GET" && r.Method != "HEAD" {
		missing()
	}
	data := d.get(match[1])
	if data == nil {
		w.Header().Set("Retry-After", "5")
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "image/png")
	h.Set("Content-Length", strconv.Itoa(len(data)))
	h.Set("Cache-Control", "public, max-age=31536000, immutable")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	if r.Method == "GET" {
		w.Write(data)
	}
}
