package main

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/dchest/captcha"
)

// Supply a fresh challenge only in this fixture. The HTTP handler still checks
// its browser binding and consumes it through the normal registration path.
func languageRegistration(f *installerFixture, account M) *http.Request {
	id, owner := randomHex(24), randomHex(32)
	digits := captcha.RandomDigits(5)
	for i := range digits {
		digits[i] += '0'
	}
	account["captchaId"], account["captcha"] = id, string(digits)
	req := f.request("POST", "/api/register", account)
	req.AddCookie(&http.Cookie{Name: "oswiigo_challenge", Value: owner})

	g := f.server.g
	g.mu.Lock()
	g.challenges[id] = challenge{
		client: clientAddr(req) + ":" + owner,
		answer: hashString(id + string(digits)),
		end:    time.Now().Add(time.Minute),
	}
	g.mu.Unlock()
	return req
}

func TestRegistrationLanguage(t *testing.T) {
	tests := []struct {
		name         string
		multilingual bool
		choice       string
		want         any
		status       int
	}{
		{"explicit choice", true, "zh", "zh", 200},
		{"explicit choice matching site", true, "en", "en", 200},
		{"follow site default", true, "", nil, 200},
		{"site disabled switching after form opened", false, "zh", nil, 200},
		{"unsupported language", true, "invalid", nil, 400},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			f := installerTree(t, false)
			f.start()
			setup := installerInput()
			setup["language"], setup["multilingual"] = "en", tc.multilingual
			f.api("POST", "/api/setup", setup, 200)

			email := randomHex(8) + "@example.test"
			account := M{"username": "Member", "email": email, "password": randomHex(18)}
			if tc.choice != "" {
				account["language"] = tc.choice
			}
			res := f.check(languageRegistration(f, account), tc.status)
			var body M
			if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			row := f.server.db.One("SELECT language FROM users WHERE email=?", email)
			if tc.status != 200 {
				if row != nil || body["field"] != "language" {
					t.Fatal("invalid language must prevent account creation")
				}
				return
			}
			user, ok := body["user"].(M)
			if !ok || row == nil {
				t.Fatal("missing registered user")
			}
			if got, present := user["language"]; !present || got != tc.want || row["language"] != tc.want {
				t.Fatalf("language in response = %v, stored = %v, want %v", got, row["language"], tc.want)
			}
		})
	}
}
