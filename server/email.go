package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"net/mail"
	"os"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
)

var digits = regexp.MustCompile(`^[0-9]{6}$`)

func emailEnabled() bool {
	return os.Getenv("BREVO_API_KEY") != "" && validMailbox(os.Getenv("EMAIL_FROM")) != ""
}

func validMailbox(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	addr, err := mail.ParseAddress(s)
	if err != nil || addr.Address != s || len(s) > 254 || strings.ContainsAny(s, "\r\n") {
		return ""
	}
	return s
}

type emailInput struct{ Email, Code string }

func readEmail(r *http.Request) (emailInput, error) {
	var in emailInput
	if !emailEnabled() {
		return in, fault{503, "邮箱登录尚未启用"}
	}
	if err := body(r, &in); err != nil {
		return in, err
	}
	in.Email = validMailbox(in.Email)
	if in.Email == "" {
		return in, bad("请输入有效的邮箱地址")
	}
	return in, nil
}

func emailDigest(key, code string) []byte {
	mac := hmac.New(sha256.New, []byte(os.Getenv("BREVO_API_KEY")))
	fmt.Fprintf(mac, "yueying-email-code:%s:%s", key, code)
	return mac.Sum(nil)
}

func deliverCode(ctx context.Context, address, code string) error {
	payload := map[string]any{
		"sender":      map[string]string{"name": "月映", "email": os.Getenv("EMAIL_FROM")},
		"to":          []map[string]string{{"email": address}},
		"subject":     "月映登录验证码",
		"textContent": "你的月映登录验证码是 " + code + "，10 分钟内有效。如非本人操作，请忽略这封邮件。",
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.brevo.com/v3/smtp/email", bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("api-key", os.Getenv("BREVO_API_KEY"))
	resp, err := socialClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		return fmt.Errorf("mail service returned %d", resp.StatusCode)
	}
	return nil
}

func (a *app) sendEmailCode(w http.ResponseWriter, r *http.Request, _ identity) error {
	in, err := readEmail(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	key := hash(in.Email)
	if err = a.limit(ctx, "email-send:"+key, 5); err != nil {
		return err
	}
	if err = a.limit(ctx, "email-send:global", 20); err != nil {
		return err
	}
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return err
	}
	code := fmt.Sprintf("%06d", n.Int64())
	digest := emailDigest(key, code)
	tx, err := a.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	res, err := tx.Exec(ctx, `insert into email_codes values($1,$2,now(),now()+interval '10 minutes',0)
	on conflict(email_key) do update set digest=excluded.digest,sent_at=excluded.sent_at,expires_at=excluded.expires_at,attempts=0
	where email_codes.sent_at <= now()-interval '60 seconds'`, key, digest)
	if err != nil {
		return err
	}
	if res.RowsAffected() == 0 {
		return fault{429, "请等待 60 秒再获取验证码"}
	}
	if err = deliverCode(ctx, in.Email, code); err != nil {
		return fault{502, "验证码发送失败，请稍后重试"}
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	return respond(w, true)
}

func (a *app) verifyEmailCode(w http.ResponseWriter, r *http.Request, _ identity) error {
	in, err := readEmail(r)
	if err != nil {
		return err
	}
	invalid := fault{401, "验证码错误或已失效，请重新获取"}
	if !digits.MatchString(in.Code) {
		return invalid
	}
	ctx := r.Context()
	key := hash(in.Email)
	tx, err := a.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var digest []byte
	err = tx.QueryRow(ctx, `update email_codes set attempts=attempts+1 where email_key=$1 and attempts<5 and expires_at>now() returning digest`, key).Scan(&digest)
	if errors.Is(err, pgx.ErrNoRows) {
		return invalid
	}
	if err != nil {
		return err
	}
	if !hmac.Equal(digest, emailDigest(key, in.Code)) {
		if err = tx.Commit(ctx); err != nil {
			return err
		}
		return invalid
	}
	if _, err = tx.Exec(ctx, "update email_codes set attempts=5 where email_key=$1", key); err != nil {
		return err
	}
	u := account{Provider: "email"}
	err = tx.QueryRow(ctx, `insert into accounts(email_key,display_name) values($1,'月映用户')
	on conflict(email_key) do update set email_key=excluded.email_key returning id::text,display_name,avatar_url`, key).Scan(&u.ID, &u.Name, &u.Avatar)
	if err != nil {
		return err
	}
	session, err := newSession(ctx, tx, u)
	if err != nil {
		return err
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	return respond(w, session)
}
