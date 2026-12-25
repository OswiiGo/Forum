package main

import (
	"bytes"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type thumbTransport func(*http.Request) (*http.Response, error)

func (transport thumbTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return transport(r)
}

func TestDiceThumb(t *testing.T) {
	var pngData bytes.Buffer
	if err := png.Encode(&pngData, image.NewGray(image.Rect(0, 0, 512, 512))); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	forum := &app{external: true, thumbs: newDiceThumb()}
	forum.thumbs.client.Transport = thumbTransport(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if r.URL.Host != "dice-thumb.oswiigo.com" || r.URL.Scheme != "https" || r.URL.RawQuery != "" || r.Method != "GET" {
			t.Error("unexpected upstream URL or method")
		}
		if r.Header.Get("Cookie") != "" || r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("Referer") != "" {
			t.Error("forwarded private headers")
		}
		data := pngData.Bytes()
		status := 200
		h := http.Header{"Content-Type": {"image/png"}}
		switch r.URL.Path {
		case "/v1/00123.png":
			time.Sleep(10 * time.Millisecond)
		case "/v1/1.png":
			status = 302
			h.Set("Location", "https://example.test/")
		case "/v1/2.png":
			data = data[:len(data)-1]
		case "/v1/3.png":
			h.Set("Content-Type", "text/html")
		case "/v1/4.png":
			data = make([]byte, 65537)
		default:
			t.Error("unexpected upstream path")
		}
		return &http.Response{StatusCode: status, Header: h, Body: io.NopCloser(bytes.NewReader(data))}, nil
	})
	request := func(method, suffix string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://example.test/avatars/dice-thumb/"+suffix, nil)
		req.Header.Set("Cookie", "private=fixture")
		req.Header.Set("Referer", "https://example.test")
		req.Header.Set("X-Forwarded-For", "192.0.2.1")
		req.Header.Set("Origin", "http://example.test")
		res := httptest.NewRecorder()
		forum.ServeHTTP(res, req)
		return res
	}
	for _, suffix := range []string{"1.svg", "x.png", "1.png?extra=1", strings.Repeat("1", 129) + ".png"} {
		if res := request("GET", suffix); res.Code != 404 {
			t.Fatalf("invalid route returned %d", res.Code)
		}
	}
	if request("POST", "1.png").Code != 404 || calls.Load() != 0 {
		t.Fatal("unexpected request for invalid route")
	}
	var concurrent sync.WaitGroup
	for range 6 {
		concurrent.Go(func() {
			res := request("GET", "00123.png")
			if res.Code != 200 || res.Header().Get("Content-Type") != "image/png" || !bytes.Equal(res.Body.Bytes(), pngData.Bytes()) || !strings.Contains(res.Header().Get("Cache-Control"), "immutable") {
				t.Error("incorrect public PNG response")
			}
		})
	}
	concurrent.Wait()
	head := request("HEAD", "00123.png")
	if head.Code != 200 || head.Body.Len() != 0 || head.Header().Get("Content-Length") != strconv.Itoa(pngData.Len()) || calls.Load() != 1 {
		t.Error("unexpected HEAD response or cache miss")
	}
	for _, suffix := range []string{"1.png", "2.png", "3.png", "4.png", "4.png"} {
		res := request("GET", suffix)
		if res.Code != 503 || !strings.Contains(res.Header().Get("Cache-Control"), "no-store") {
			t.Errorf("bad upstream response for %s returned %d", suffix, res.Code)
		}
	}
	if calls.Load() != 6 {
		t.Error("followed redirect or stored an invalid response")
	}
}
