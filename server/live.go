package main

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5"
	"net/http"
	"sort"
	"sync"
	"time"
)

type state struct {
	Asset    string  `json:"asset"`
	Position float64 `json:"position"`
	Rate     float64 `json:"rate"`
	Playing  bool    `json:"playing"`
	Version  int64   `json:"version"`
	At       int64   `json:"at"`
}
type liveRoom struct {
	sync.Mutex
	clients map[*websocket.Conn]liveMember
}

type liveMember struct {
	token, name string
	presence    bool
}

func (lr *liveRoom) presence() {
	seen := map[string]bool{}
	names := []string{}
	for _, m := range lr.clients {
		if !seen[m.token] {
			names = append(names, m.name)
			seen[m.token] = true
		}
	}
	sort.Strings(names)
	for ws, m := range lr.clients {
		if m.presence {
			if write(ws, map[string]any{"type": "members", "names": names}) != nil {
				ws.Close()
			}
		}
	}
}

func write(ws *websocket.Conn, v any) error {
	ws.SetWriteDeadline(time.Now().Add(3 * time.Second))
	return ws.WriteJSON(v)
}
func (a *app) live(w http.ResponseWriter, r *http.Request) {
	up := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return r.Header.Get("Origin") == "" || a.origins[r.Header.Get("Origin")] }}
	ws, e := up.Upgrade(w, r, nil)
	if e != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(4096)
	ws.SetReadDeadline(time.Now().Add(8 * time.Second))
	var auth struct {
		Token    string
		Presence bool
	}
	if ws.ReadJSON(&auth) != nil {
		return
	}
	c := r.Context()
	var room, name string
	if err := a.db.QueryRow(c, "select room,nickname from members where token=$1", hash(auth.Token)).Scan(&room, &name); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4401, "session expired"), time.Now().Add(3*time.Second))
		}
		return
	}
	ws.SetReadDeadline(time.Time{})
	a.mu.Lock()
	lr := a.rooms[room]
	if lr == nil {
		lr = &liveRoom{clients: map[*websocket.Conn]liveMember{}}
		a.rooms[room] = lr
	}
	lr.Lock()
	lr.clients[ws] = liveMember{hash(auth.Token), name, auth.Presence}
	a.mu.Unlock()
	e = a.sendSnapshot(c, ws, room, "")
	if e == nil {
		lr.presence()
	}
	lr.Unlock()
	defer func() {
		a.mu.Lock()
		lr.Lock()
		delete(lr.clients, ws)
		if len(lr.clients) == 0 {
			delete(a.rooms, room)
		}
		a.mu.Unlock()
		lr.presence()
		lr.Unlock()
	}()
	if e != nil {
		return
	}
	for {
		var m struct {
			Type, Text string
			State      state
		}
		if ws.ReadJSON(&m) != nil {
			return
		}
		lr.Lock()
		switch m.Type {
		case "ping":
			write(ws, map[string]any{"type": "pong", "now": time.Now().UnixMilli()})
		case "chat":
			if len([]rune(m.Text)) > 0 && len([]rune(m.Text)) <= 200 {
				lr.broadcast(map[string]string{"type": "chat", "name": name, "text": m.Text})
			}
		case "control":
			a.control(c, lr, ws, room, m.State)
		}
		lr.Unlock()
	}
}
func (lr *liveRoom) broadcast(m any) {
	for ws := range lr.clients {
		if write(ws, m) != nil {
			ws.Close()
		}
	}
}
func (a *app) assetsChanged(room string) {
	a.mu.Lock()
	lr := a.rooms[room]
	a.mu.Unlock()
	if lr != nil {
		lr.Lock()
		defer lr.Unlock()
		lr.broadcast(map[string]string{"type": "assets"})
	}
}

func (a *app) sendSnapshot(c context.Context, ws *websocket.Conn, room, message string) error {
	var snapshot state
	if err := a.db.QueryRow(c, "select state from rooms where id=$1", room).Scan(&snapshot); err != nil {
		return err
	}
	return write(ws, map[string]any{"type": "state", "state": snapshot, "now": time.Now().UnixMilli(), "message": message})
}

func (a *app) control(c context.Context, lr *liveRoom, ws *websocket.Conn, room string, s state) {
	if s.Position < 0 || s.Position > 604800 || s.Rate < 0.25 || s.Rate > 4 {
		write(ws, map[string]string{"type": "error", "message": "播放参数无效"})
		return
	}
	s.At = time.Now().UnixMilli()
	prior := s.Version
	s.Version++
	raw, e := json.Marshal(s)
	if e != nil {
		return
	}
	res, e := a.db.Exec(c, "update rooms set state=$1 where id=$2 and (state->>'version')::bigint=$3 and exists(select 1 from assets where id=$4 and assets.room=$2 and ready)", raw, room, prior, s.Asset)
	if e != nil {
		write(ws, map[string]string{"type": "error", "message": "播放操作未完成，请重试"})
		return
	}
	if res.RowsAffected() != 1 {
		if err := a.sendSnapshot(c, ws, room, "房间状态已更新或片源不可用，请重新操作"); err != nil {
			ws.Close()
		}
		return
	}
	lr.broadcast(map[string]any{"type": "state", "state": s, "now": s.At})
}
