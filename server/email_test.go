package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestEmailLogin(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable PostgreSQL")
	}
	ctx := context.Background()
	db, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec(ctx, schema); err != nil {
		t.Fatal(err)
	}
	router := (&app{db: db}).routes()
	address := token() + "@example.test"
	code := ""
	sendStatus := http.StatusCreated
	previous := socialClient.Transport
	defer func() { socialClient.Transport = previous }()
	socialClient.Transport = exchangeTransport(func(r *http.Request) (*http.Response, error) {
		var payload struct {
			TextContent string
			To          []struct{ Email string }
		}
		if r.URL.String() != "https://api.brevo.com/v3/smtp/email" || r.Header.Get("api-key") != "test-secret" || json.NewDecoder(r.Body).Decode(&payload) != nil || len(payload.To) != 1 || payload.To[0].Email != address {
			t.Fatal("incorrect delivery request")
		}
		code = regexp.MustCompile(`[0-9]{6}`).FindString(payload.TextContent)
		return &http.Response{StatusCode: sendStatus, Body: io.NopCloser(strings.NewReader("{}"))}, nil
	})
	call := func(path, mail, otp string, status int) login {
		t.Helper()
		b, _ := json.Marshal(emailInput{mail, otp})
		r := httptest.NewRequest("POST", "/api/v1/account/email/"+path, strings.NewReader(string(b)))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s: got %d want %d", path, w.Code, status)
		}
		var u login
		if path == "verify" && status == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &u); err != nil {
				t.Fatal(err)
			}
		}
		return u
	}
	t.Setenv("EMAIL_FROM", "sender@example.test")
	t.Setenv("BREVO_API_KEY", "")
	call("send", address, "", 503)
	t.Setenv("BREVO_API_KEY", "test-secret")
	call("send", "invalid", "", 400)
	sendStatus = 503
	call("send", address, "", 502)
	sendStatus = 201
	call("send", address, "", 200)
	call("send", address, "", 429)
	call("verify", "other@example.test", code, 401)
	first := call("verify", strings.ToUpper(address), code, 200)
	if first.ID == "" || first.Provider != "email" || first.Token == "" {
		t.Fatal("missing email session")
	}
	call("verify", address, code, 401)
	resetCooldown := func() {
		t.Helper()
		if _, err := db.Exec(ctx, "update email_codes set sent_at=now()-interval '2 minutes' where email_key=$1", hash(address)); err != nil {
			t.Fatal(err)
		}
	}
	resetCooldown()
	call("send", address, "", 200)
	wrong := "000000"
	if wrong == code {
		wrong = "000001"
	}
	for i := 0; i < 5; i++ {
		call("verify", address, wrong, 401)
	}
	call("verify", address, code, 401)
	resetCooldown()
	call("send", address, "", 200)
	second := call("verify", address, code, 200)
	if first.ID != second.ID || first.Token == second.Token {
		t.Fatal("returning user did not get a fresh session for same account")
	}
}
