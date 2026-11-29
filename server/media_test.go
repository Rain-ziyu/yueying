package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

func TestMediaSessionScopeAndRevocation(t *testing.T) {
	secret := strings.Repeat("x", 32)
	type update struct {
		Room, Identity string
		Permission     struct {
			CanSubscribe, CanPublish, CanPublishData bool
			CanPublishSources                        []string
		}
	}
	updates := make(chan update, 4)
	removed := make(chan struct{}, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/rtc/validate":
			token, err := jwt.ParseSigned(r.URL.Query().Get("access_token"), []jose.SignatureAlgorithm{jose.HS256})
			var c struct {
				Video struct {
					Room           string `json:"room"`
					RoomJoin       bool   `json:"roomJoin"`
					CanPublish     *bool  `json:"canPublish"`
					CanSubscribe   *bool  `json:"canSubscribe"`
					CanPublishData *bool  `json:"canPublishData"`
				} `json:"video"`
			}
			if err != nil || token.Claims([]byte(secret), &c) != nil || c.Video.Room != "one" || !c.Video.RoomJoin {
				t.Errorf("unexpected SFU join grant: parse=%v claim=%+v", err, c)
				return
			}
			for _, p := range []*bool{c.Video.CanPublish, c.Video.CanSubscribe, c.Video.CanPublishData} {
				if p == nil || *p {
					t.Error("bootstrap grants must explicitly disable all media rights")
				}
			}
		case "/twirp/livekit.RoomService/UpdateParticipant":
			var u update
			if err := json.NewDecoder(r.Body).Decode(&u); err != nil {
				t.Error(err)
				return
			}
			updates <- u
		case "/twirp/livekit.RoomService/RemoveParticipant":
			removed <- struct{}{}
		default:
			t.Errorf("unexpected upstream path %s", r.URL.Path)
		}
	}))
	defer upstream.Close()
	t.Setenv("LIVEKIT_INTERNAL_URL", upstream.URL)
	t.Setenv("LIVEKIT_API_KEY", "test")
	t.Setenv("LIVEKIT_API_SECRET", secret)
	service, err := mediaFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	a := app{media: service}
	routes := a.routes()
	m := service.open("one", "Alice")
	status := func(path, ticket string) int {
		r := httptest.NewRequest("GET", "/api/v1/media/"+m.id+"/"+path+"?access_token="+ticket, nil)
		w := httptest.NewRecorder()
		routes.ServeHTTP(w, r)
		return w.Code
	}
	if status("rtc/validate", m.ticket) != 200 || status("rtc/v1", m.id) != 401 || status("twirp/livekit.RoomService/ListRooms", m.ticket) != 404 {
		t.Fatal("media session gateway scope")
	}
	refreshed, err := m.signed(map[string]any{"room": "one", "roomJoin": true, "canPublish": true})
	if err != nil || status("rtc/validate", refreshed) != 200 {
		t.Fatalf("valid SFU refresh rejected: signed=%v length=%d allowed=%v", err, len(refreshed), m.authorized(refreshed))
	}
	other, _ := m.signed(map[string]any{"room": "two", "roomJoin": true})
	if status("rtc/validate", other) != 401 {
		t.Fatal("accepted refresh for another room")
	}
	m.ready = true
	for _, allow := range []bool{true, false} {
		m.syncAccess(access{Role: "member", Permissions: map[string]bool{"camera": allow}})
		select {
		case u := <-updates:
			p := u.Permission
			if u.Identity != m.id || u.Room != m.room || p.CanPublish != allow || !p.CanSubscribe || p.CanPublishData {
				t.Fatal("incorrect participant rights")
			}
			if allow && (len(p.CanPublishSources) != 1 || p.CanPublishSources[0] != "CAMERA") {
				t.Fatal("unexpected publish sources")
			}
		case <-time.After(3 * time.Second):
			t.Fatal("missing permission update")
		}
	}
	m.close()
	if status("rtc/validate", refreshed) != 401 {
		t.Fatal("closed room socket still permits SFU signaling")
	}
	select {
	case <-removed:
	case <-time.After(3 * time.Second):
		t.Fatal("participant not removed")
	}
}

func TestMediaConfiguration(t *testing.T) {
	for _, name := range []string{"LIVEKIT_INTERNAL_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"} {
		t.Setenv(name, "")
	}
	if s, err := mediaFromEnv(); s != nil || err != nil {
		t.Fatal("unconfigured media must preserve legacy rooms")
	}
	t.Setenv("LIVEKIT_API_KEY", "test")
	if _, err := mediaFromEnv(); err == nil {
		t.Fatal("partial configuration accepted")
	}
}
