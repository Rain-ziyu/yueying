package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

// Only signaling crosses the authenticated HTTP gateway. ICE/SRTP flows
// directly between the device and the SFU (or its TURN relay).
type mediaService struct {
	upstream   *url.URL
	key        string
	signer     jose.Signer
	signingKey []byte
	sessions   sync.Map // public SFU participant identity -> *mediaSession
}

func mediaFromEnv() (*mediaService, error) {
	address, key, secret := os.Getenv("LIVEKIT_INTERNAL_URL"), os.Getenv("LIVEKIT_API_KEY"), os.Getenv("LIVEKIT_API_SECRET")
	if address == "" && key == "" && secret == "" {
		return nil, nil
	}
	u, err := url.Parse(address)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.Trim(u.Path, "/") != "" || key == "" || len(secret) < 32 {
		return nil, errors.New("configure LIVEKIT_INTERNAL_URL as an HTTP(S) origin, LIVEKIT_API_KEY and a 32-byte or longer LIVEKIT_API_SECRET together")
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.HS256, Key: []byte(secret)}, (&jose.SignerOptions{}).WithType("JWT"))
	if err != nil {
		return nil, err
	}
	return &mediaService{upstream: u, key: key, signer: signer, signingKey: []byte(secret)}, nil
}

type mediaSession struct {
	service                *mediaService
	id, room, name, ticket string
	ctx                    context.Context
	cancel                 context.CancelFunc
	updates                chan mediaPermissions
	ready                  bool // protected by liveRoom's lock
}

type mediaPermissions struct{ Mic, Camera bool }

func (s *mediaService) open(room, name string) *mediaSession {
	ctx, cancel := context.WithCancel(context.Background())
	m := &mediaSession{service: s, room: room, id: token(), name: name, ticket: token(), ctx: ctx, cancel: cancel, updates: make(chan mediaPermissions, 1)}
	s.sessions.Store(m.id, m)
	go m.run()
	return m
}

func (m *mediaSession) close() {
	m.service.sessions.Delete(m.id)
	m.cancel()
}

func (m *mediaSession) signed(grant map[string]any) (string, error) {
	now := time.Now()
	return jwt.Signed(m.service.signer).Claims(jwt.Claims{Issuer: m.service.key, Subject: m.id, Expiry: jwt.NewNumericDate(now.Add(90 * time.Second)), IssuedAt: jwt.NewNumericDate(now)}).Claims(map[string]any{"name": m.name, "video": grant}).Serialize()
}

// LiveKit refreshes its signaling token during long calls. A refreshed JWT is
// proof of identity only; the gateway always replaces its embedded grants.
func (m *mediaSession) authorized(value string) bool {
	if subtle.ConstantTimeCompare([]byte(value), []byte(m.ticket)) == 1 {
		return true
	}
	parsed, err := jwt.ParseSigned(value, []jose.SignatureAlgorithm{jose.HS256})
	if err != nil {
		return false
	}
	var claims jwt.Claims
	var extra struct {
		Video struct {
			Room     string `json:"room"`
			RoomJoin bool   `json:"roomJoin"`
		} `json:"video"`
	}
	if err = parsed.Claims(m.service.signingKey, &claims, &extra); err != nil {
		return false
	}
	return claims.Expiry != nil && claims.Validate(jwt.Expected{Issuer: m.service.key, Subject: m.id, Time: time.Now()}) == nil && extra.Video.RoomJoin && extra.Video.Room == m.room
}

func (a *app) mediaSignal(w http.ResponseWriter, r *http.Request) {
	if a.media == nil {
		http.NotFound(w, r)
		return
	}
	value, ok := a.media.sessions.Load(chi.URLParam(r, "identity"))
	if !ok {
		http.Error(w, "expired room session", 401)
		return
	}
	m := value.(*mediaSession)
	if !m.authorized(r.URL.Query().Get("access_token")) {
		http.Error(w, "invalid media session", 401)
		return
	}
	path := "/" + chi.URLParam(r, "*")
	switch path {
	case "/rtc", "/rtc/v1", "/rtc/validate", "/rtc/v1/validate":
	default:
		http.NotFound(w, r)
		return
	}
	// Never forward client-provided or refreshed grants. A full join starts
	// without media rights until its owning control socket confirms the join.
	join, err := m.signed(map[string]any{"roomJoin": true, "room": m.room, "canPublish": false, "canSubscribe": false, "canPublishData": false})
	if err != nil {
		http.Error(w, "media unavailable", 503)
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(m.ctx, cancel)
	defer stop()
	proxy := httputil.ReverseProxy{Rewrite: func(p *httputil.ProxyRequest) {
		p.SetURL(a.media.upstream)
		p.Out.URL.Path, p.Out.URL.RawPath = path, ""
		q := p.Out.URL.Query()
		q.Set("access_token", join)
		p.Out.URL.RawQuery = q.Encode()
		p.Out.Header.Del("Authorization")
		p.Out.Header.Del("Cookie")
	}, ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) { http.Error(w, "media service unavailable", 502) }}
	proxy.ServeHTTP(w, r.WithContext(ctx))
}

// Called while holding the live room lock. Keep only the newest permissions;
// the worker serializes and retries SFU calls without blocking playback.
func (m *mediaSession) syncAccess(a access) {
	if !m.ready {
		return
	}
	select {
	case <-m.updates:
	default:
	}
	m.updates <- mediaPermissions{a.allows("chat"), a.allows("camera")}
}

func (m *mediaSession) admin(ctx context.Context, method string, permission map[string]any) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	auth, err := m.signed(map[string]any{"roomAdmin": true, "room": m.room})
	if err != nil {
		return err
	}
	args := map[string]any{"room": m.room, "identity": m.id}
	if permission != nil {
		args["permission"] = permission
	}
	data, err := json.Marshal(args)
	if err != nil {
		return err
	}
	target := m.service.upstream.JoinPath("twirp/livekit.RoomService/" + method)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+auth)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, io.LimitReader(resp.Body, 16384))
	if resp.StatusCode == 404 && method == "RemoveParticipant" {
		return nil
	}
	if resp.StatusCode != 200 {
		return fmt.Errorf("SFU %s: HTTP %d", method, resp.StatusCode)
	}
	return nil
}

func (m *mediaSession) run() {
	defer func() {
		for attempt := 0; attempt < 3; attempt++ {
			if err := m.admin(context.Background(), "RemoveParticipant", nil); err == nil {
				return
			}
			time.Sleep(time.Second)
		}
		log.Print("media participant cleanup unavailable")
	}()
	var retry <-chan time.Time
	var desired mediaPermissions
	for {
		select {
		case <-m.ctx.Done():
			return
		case desired = <-m.updates:
		case <-retry:
		}
		sources := []string{}
		if desired.Mic {
			sources = append(sources, "MICROPHONE")
		}
		if desired.Camera {
			sources = append(sources, "CAMERA")
		}
		err := m.admin(m.ctx, "UpdateParticipant", map[string]any{"canSubscribe": true, "canPublish": len(sources) > 0, "canPublishSources": sources, "canPublishData": false})
		retry = nil
		if err != nil {
			retry = time.After(time.Second)
		}
	}
}
