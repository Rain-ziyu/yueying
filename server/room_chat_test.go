package main

import (
	"context"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestRoomChatHistory(t *testing.T) {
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
	if _, err := db.Exec(ctx, schema); err != nil {
		t.Fatal(err)
	}
	room, owner, guest, other := token(), token(), token(), token()
	if _, err := db.Exec(ctx, "insert into rooms(id,invite,owner_token) values($1,$1,$2),($3,$3,$4)", room, hash(owner), other, hash(other)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, "insert into members(room,token,nickname) values($1,$2,'Host'),($1,$3,'Guest'),($4,$5,'Other')", room, hash(owner), hash(guest), other, hash(other)); err != nil {
		t.Fatal(err)
	}

	srv := httptest.NewServer((&app{db: db, rooms: map[string]*liveRoom{}}).routes())
	defer srv.Close()
	connect := func(credential string, details bool) *websocket.Conn {
		t.Helper()
		ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"/api/v1/live", nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := ws.WriteJSON(map[string]any{"token": credential, "roomDetails": details}); err != nil {
			t.Fatal(err)
		}
		return ws
	}
	type message struct{ ID, Name, Text string }
	type frame struct {
		message
		Type     string
		Messages []message
	}
	read := func(ws *websocket.Conn, kind string) frame {
		t.Helper()
		ws.SetReadDeadline(time.Now().Add(5 * time.Second))
		for {
			var f frame
			if err := ws.ReadJSON(&f); err != nil {
				t.Fatal(err)
			}
			if f.Type == kind {
				return f
			}
			if f.Type == "error" {
				t.Fatalf("unexpected error while waiting for %s", kind)
			}
		}
	}
	host := connect(owner, false) // A client using the original protocol still publishes to history.
	defer host.Close()
	read(host, "state")
	for i := 0; i < 102; i++ {
		text := fmt.Sprintf("message %d", i)
		if err := host.WriteJSON(map[string]string{"type": "chat", "text": text}); err != nil {
			t.Fatal(err)
		}
		f := read(host, "chat")
		if f.ID == "" || f.Text != text || f.Name != "Host" {
			t.Fatalf("incorrect chat echo: %+v", f)
		}
	}
	viewer := connect(guest, true)
	defer viewer.Close()
	history := read(viewer, "chatHistory").Messages
	if len(history) != 100 {
		t.Fatalf("got %d historical messages", len(history))
	}
	for i, m := range history {
		if m.Text != fmt.Sprintf("message %d", i+2) || m.ID == "" || m.Name != "Host" {
			t.Fatalf("unexpected history at %d: %+v", i, m)
		}
	}
	if err := viewer.WriteJSON(map[string]string{"type": "chat", "text": "muted"}); err != nil {
		t.Fatal(err)
	}
	read(viewer, "error")
	reconnected := connect(guest, true)
	defer reconnected.Close()
	after := read(reconnected, "chatHistory").Messages
	if len(after) != 100 || after[99] != history[99] {
		t.Fatal("history changed after a denied message and reconnect")
	}
	isolated := connect(other, true)
	defer isolated.Close()
	if len(read(isolated, "chatHistory").Messages) != 0 {
		t.Fatal("new room received history from another room")
	}
}
