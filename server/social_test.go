package main

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/jackc/pgx/v5/pgxpool"
)

type exchangeTransport func(*http.Request) (*http.Response, error)

func (t exchangeTransport) RoundTrip(r *http.Request) (*http.Response, error) { return t(r) }

func TestSocialSubject(t *testing.T) {
	key, e := rsa.GenerateKey(rand.Reader, 2048)
	if e != nil {
		t.Fatal(e)
	}
	pub, e := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if e != nil {
		t.Fatal(e)
	}
	t.Setenv("LOGIN_CALLBACK_URL", "https://watch.example.test/")
	t.Setenv("ALIPAY_PRIVATE_KEY", base64.StdEncoding.EncodeToString(x509.MarshalPKCS1PrivateKey(key)))
	t.Setenv("ALIPAY_PUBLIC_KEY", base64.StdEncoding.EncodeToString(pub))
	previousTransport, previousKeys := socialClient.Transport, huaweiKeys
	defer func() { socialClient.Transport = previousTransport; huaweiKeys = previousKeys }()
	huaweiKeys = oidc.NewRemoteKeySet(oidc.ClientContext(context.Background(), socialClient), "https://oauth-login.cloud.huawei.com/oauth2/v3/certs")
	sign := func(s string) []byte {
		sum := sha256.Sum256([]byte(s))
		sig, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, sum[:])
		if err != nil {
			t.Fatal(err)
		}
		return sig
	}
	b64 := base64.RawURLEncoding.EncodeToString
	proof := strings.Repeat("a", 64)
	avatarURL := "https://upfile-drcn.platform.hicloud.com/avatar.jpg"
	alipayAvatar := "https://tfs.alipayobjects.com/avatar.jpg"
	qqAvatar := "https://thirdqq.qlogo.cn/test"
	profileCalls := 0
	fixtureSubject := "test-" + token()
	socialClient.Transport = exchangeTransport(func(r *http.Request) (*http.Response, error) {
		var result any
		switch r.URL.Host {
		case "upfile-drcn.platform.hicloud.com", "tfs.alipayobjects.com", "thirdqq.qlogo.cn":
			var img bytes.Buffer
			if err := jpeg.Encode(&img, image.NewRGBA(image.Rect(0, 0, 16, 16)), nil); err != nil {
				t.Fatal(err)
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(&img)}, nil
		case "account.cloud.huawei.com":
			profileCalls++
			if r.ParseForm() != nil || r.Form.Get("getNickName") != "1" || r.Form.Get("access_token") != "fixture" {
				t.Fatal("missing Huawei profile request parameters")
			}
			result = map[string]string{"openID": fixtureSubject, "displayName": "月下", "headPictureURL": avatarURL}
		case "graph.qq.com":
			q := r.URL.Query()
			switch r.URL.Path {
			case "/oauth2.0/token":
				if q.Get("code") != "code" {
					t.Fatal("missing QQ code")
				}
				result = map[string]string{"access_token": "fixture"}
			case "/oauth2.0/me":
				if q.Get("access_token") != "fixture" || q.Get("fmt") != "json" {
					t.Fatal("invalid QQ identity request")
				}
				result = map[string]string{"client_id": "client", "openid": fixtureSubject}
			case "/user/get_user_info":
				if q.Get("access_token") != "fixture" || q.Get("oauth_consumer_key") != "client" || q.Get("openid") != fixtureSubject {
					t.Fatal("invalid QQ profile request")
				}
				profileCalls++
				result = map[string]any{"ret": 0, "nickname": "月下", "figureurl_qq_1": "http://thirdqq.qlogo.cn/test"}
			default:
				t.Fatal("unexpected QQ endpoint")
			}
		case "api.weixin.qq.com":
			if r.URL.Query().Get("code") != "code" {
				t.Fatal("missing code")
			}
			result = map[string]string{"access_token": "fixture", "openid": "subject"}
		case "openapi.alipay.com":
			if r.ParseForm() != nil || r.Form.Get("sign") == "" {
				t.Fatal("missing signed request")
			}
			method := r.Form.Get("method")
			var payload string
			switch method {
			case "alipay.system.oauth.token":
				payload = fmt.Sprintf(`{"access_token":"fixture","open_id":"%s"}`, fixtureSubject)
			case "alipay.user.info.share":
				if r.Form.Get("auth_token") != "fixture" {
					t.Fatal("missing Alipay user authorization")
				}
				profileCalls++
				payload = fmt.Sprintf(`{"code":"10000","nick_name":"月下","avatar":"%s"}`, alipayAvatar)
			default:
				t.Fatal("unexpected Alipay method")
			}
			result = map[string]any{strings.ReplaceAll(method, ".", "_") + "_response": json.RawMessage(payload), "sign": base64.StdEncoding.EncodeToString(sign(payload))}
		case "oauth-login.cloud.huawei.com":
			if strings.HasSuffix(r.URL.Path, "/certs") {
				result = map[string]any{"keys": []map[string]string{{"kid": "test", "alg": "RS256", "kty": "RSA", "n": b64(key.N.Bytes()), "e": b64(big.NewInt(int64(key.E)).Bytes())}}}
			} else {
				if r.ParseForm() != nil || r.Form.Get("code") != "code" {
					t.Fatal("missing form code")
				}
				if r.Form.Get("code_verifier") != proof {
					return &http.Response{StatusCode: 400, Body: io.NopCloser(strings.NewReader(`{"error":"invalid_grant"}`))}, nil
				}
				body := fmt.Sprintf(`{"iss":"https://accounts.huawei.com","aud":"client","sub":"%s","exp":%d}`, fixtureSubject, time.Now().Add(time.Minute).Unix())
				jwt := b64([]byte(`{"alg":"RS256","kid":"test"}`)) + "." + b64([]byte(body))
				result = map[string]string{"access_token": "fixture", "id_token": jwt + "." + b64(sign(jwt))}
			}
		default:
			t.Fatalf("unexpected endpoint %s", r.URL.Host)
		}
		raw, _ := json.Marshal(result)
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": []string{"application/json"}}, Body: io.NopCloser(strings.NewReader(string(raw)))}, nil
	})
	for _, p := range platforms {
		t.Run(p.key, func(t *testing.T) {
			t.Setenv(strings.ToUpper(p.key)+"_APP_ID", "client")
			t.Setenv(strings.ToUpper(p.key)+"_APP_SECRET", "secret")
			if !p.enabled() {
				t.Fatal("provider disabled")
			}
			got, err := p.identify(context.Background(), "code", proof)
			want := "subject"
			if p.key == "huawei" || p.key == "alipay" || p.key == "qq" {
				want = fixtureSubject
			}
			if err != nil || got.Subject != want {
				t.Fatalf("subject=%q err=%v", got.Subject, err)
			}
			if p.key == "huawei" {
				if _, err = p.identify(context.Background(), "code", "different"); err == nil {
					t.Fatal("wrong PKCE verifier accepted")
				}
			}
			if p.key == "huawei" || p.key == "alipay" || p.key == "qq" {
				got, err = got.loadProfile(context.Background())
				wantAvatar, wantScope := avatarURL, "openid profile"
				if p.key == "qq" {
					wantAvatar, wantScope = qqAvatar, "get_user_info"
				}
				if p.key == "alipay" {
					wantAvatar, wantScope = alipayAvatar, "auth_user"
				}
				if err != nil || got.Name != "月下" || got.Avatar != wantAvatar || p.scope != wantScope || !strings.HasPrefix(importProviderAvatar(context.Background(), p.key, got.Avatar), avatarPrefix) {
					t.Fatal("missing authorized profile or avatar")
				}
				t.Run("profile survives next login", func(t *testing.T) {
					before := profileCalls
					testOwnedProfile(t, p.key, proof)
					wantCalls := 1
					if p.key == "alipay" {
						wantCalls++
					} // explicit import below
					if profileCalls != before+wantCalls {
						t.Fatal("unexpected provider profile request count")
					}
				})
			}
		})
	}
}

func testOwnedProfile(t *testing.T, provider, proof string) {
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
	app := app{db: db}
	router := app.routes()
	call := func(path, bearer string, body any, status int) map[string]string {
		t.Helper()
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest("POST", "/api/v1/account/"+path, bytes.NewReader(raw))
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s: status %d", path, res.Code)
		}
		if status != 200 {
			return nil
		}
		var data map[string]string
		if err := json.Unmarshal(res.Body.Bytes(), &data); err != nil {
			t.Fatal(err)
		}
		return data
	}
	login := func() map[string]string {
		state := call("oauth/start", "", map[string]string{"provider": provider, "challenge": hash(proof)}, 200)["state"]
		return call("oauth/finish", "", map[string]string{"state": state, "code": "code", "verifier": proof}, 200)
	}
	first := login()
	defer func() {
		for _, table := range []string{"account_sessions", "social_identities"} {
			_, _ = db.Exec(ctx, "delete from "+table+" where account_id=$1", first["id"])
		}
		_, _ = db.Exec(ctx, "delete from accounts where id=$1", first["id"])
	}()
	if first["name"] != "月下" || !strings.HasPrefix(first["avatarUrl"], avatarPrefix) {
		t.Fatal("profile not imported into account")
	}
	call("me", "", map[string]string{"name": "游客"}, 401)
	call("me", first["token"], map[string]string{"name": "  "}, 400)
	call("me", first["token"], map[string]string{"name": "月映昵称", "avatar": ""}, 200)
	second := login()
	if second["id"] != first["id"] || second["name"] != "月映昵称" || second["avatarUrl"] != "" {
		t.Fatal("repeat OAuth login overwrote local profile")
	}
	if provider == "alipay" {
		request := map[string]any{"provider": provider, "challenge": hash(proof), "importProfile": true}
		call("oauth/start", "", request, 400)
		state := call("oauth/start", second["token"], request, 200)["state"]
		completed := call("oauth/finish", second["token"], map[string]string{"state": state, "code": "code", "verifier": proof}, 200)
		if completed["id"] != first["id"] || completed["name"] != "月映昵称" || completed["avatarUrl"] != first["avatarUrl"] {
			t.Fatal("explicit import must keep custom nickname and fill only missing avatar")
		}
	}
}
