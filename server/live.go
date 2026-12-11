package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"math"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

type state struct {
	Asset    string  `json:"asset"`
	Position float64 `json:"position"`
	Rate     float64 `json:"rate"`
	Playing  bool    `json:"playing"`
	Version  int64   `json:"version"`
	At       int64   `json:"at"`
}

type playbackSample struct {
	Version  int64   `json:"version"`
	At       int64   `json:"at"`
	Rate     float64 `json:"rate"`
	Asset    string  `json:"asset"`
	Position float64 `json:"position"`
	Phase    string  `json:"phase"`
}
type deviceState struct {
	Mic     bool `json:"mic"`
	Camera  bool `json:"camera"`
	Speaker bool `json:"speaker"`
}

type participant struct {
	access
	Devices  *deviceState    `json:"devices,omitempty"`
	Playback *playbackSample `json:"playback"`
	Name     string          `json:"name"`
	RTT      *int            `json:"rtt"`
	// Media is the LiveKit identity this member publishes from, so clients can
	// match active speakers to roster rows.
	Media string `json:"media,omitempty"`
	asOf  time.Time
}

type peer struct {
	avatar      string
	roomDetails bool
	media       *mediaSession
	ws          *websocket.Conn
	out         chan any
	done        chan struct{}
	member      participant
	assetEvents bool
	subscribed  bool
	credential  string
	voice       bool
	bufferSync  bool
}

// A slow socket cannot hold up the other players or a room heartbeat.
func (p *peer) send(message any) {
	select {
	case p.out <- message:
	default:
		p.ws.Close()
	}
}
func (p *peer) writeLoop() {
	for {
		select {
		case <-p.done:
			return
		case message := <-p.out:
			p.ws.SetWriteDeadline(time.Now().Add(3 * time.Second))
			if p.ws.WriteJSON(message) != nil {
				p.ws.Close()
				return
			}
		}
	}
}

type liveRoom struct {
	sync.Mutex
	clients map[*peer]bool
	state   state
	pending map[*peer]bool
}

func (lr *liveRoom) roster() []participant {
	members := map[string]participant{}
	// A member may be watching on one device and publishing from another.
	devices := map[string]deviceState{}
	cutoff := time.Now().Add(-20 * time.Second)
	for p := range lr.clients {
		m := p.member
		fresh := !m.asOf.Before(cutoff)
		if d := m.Devices; d != nil && fresh {
			active := devices[m.ID]
			devices[m.ID] = deviceState{Mic: active.Mic || d.Mic, Camera: active.Camera || d.Camera, Speaker: active.Speaker || d.Speaker}
		}
		if prior, ok := members[m.ID]; ok && !prior.asOf.Before(m.asOf) {
			continue
		}
		if !fresh {
			m.RTT = nil
			m.Playback = nil
		}
		members[m.ID] = m
	}
	identities := map[string]string{}
	for p := range lr.clients {
		if p.media != nil {
			identities[p.member.ID] = p.media.id
		}
	}
	list := make([]participant, 0, len(members))
	for _, m := range members {
		m.Devices = nil
		if d, ok := devices[m.ID]; ok {
			m.Devices = &d
		}
		m.Media = identities[m.ID]
		list = append(list, m)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].ID < list[j].ID })
	return list
}
func (p *peer) setDevices(d *deviceState) bool {
	if d != nil {
		snapshot := *d
		snapshot.Mic = d.Mic && (p.voice || p.media != nil) && p.member.allows("chat")
		snapshot.Camera = d.Camera && p.media != nil && p.member.allows("camera")
		if p.member.Devices != nil && *p.member.Devices == snapshot {
			return false
		}
		p.member.Devices = &snapshot
		return true
	}
	changed := p.member.Devices != nil
	p.member.Devices = nil
	return changed
}
func (lr *liveRoom) presence() {
	message := map[string]any{"type": "presence", "members": lr.roster()}
	for p := range lr.clients {
		if p.subscribed {
			p.send(message)
		}
	}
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
		Token       string
		AssetEvents bool
		RTC         bool
		Voice       bool
		Presence    bool
		BufferSync  bool
		RoomDetails bool
	}
	if ws.ReadJSON(&auth) != nil {
		return
	}
	c := r.Context()
	credential := hash(auth.Token)
	u := identity{token: credential}
	if err := a.identify(c, &u); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4401, "session expired"), time.Now().Add(time.Second))
		}
		return
	}
	room := u.room
	p := &peer{assetEvents: auth.AssetEvents, voice: auth.Voice && a.media == nil, bufferSync: auth.BufferSync, subscribed: auth.Presence, credential: credential, ws: ws, out: make(chan any, 32), done: make(chan struct{})}
	defer close(p.done)
	go p.writeLoop()
	a.mu.Lock()
	lr := a.rooms[room]
	if lr == nil {
		lr = &liveRoom{clients: map[*peer]bool{}}
		a.rooms[room] = lr
	}
	lr.Lock()
	lr.clients[p] = true
	a.mu.Unlock()
	u.token = credential
	e = a.identify(c, &u)
	if e == nil {
		p.member.access = u.access
		p.member.Name = u.name
		p.roomDetails = auth.RoomDetails
		var history json.RawMessage
		e = a.db.QueryRow(c, `select r.state, case when $2 then r.chat_history else '[]'::jsonb end, coalesce(a.avatar_url,'')
			from rooms r join members m on m.room=r.id left join accounts a on a.id=m.account_id
			where r.id=$1 and m.token=$3`, room, p.roomDetails, u.token).Scan(&lr.state, &history, &p.avatar)
		if e == nil && p.roomDetails {
			p.send(map[string]any{"type": "chatHistory", "messages": history})
			portraits := map[string]string{}
			for other := range lr.clients {
				if other.avatar != "" {
					portraits[other.member.ID] = other.avatar
				}
			}
			p.send(map[string]any{"type": "portraits", "avatars": portraits})
		}
	}
	if e == nil {
		for other := range lr.clients {
			if other != p && other.roomDetails {
				other.send(map[string]any{"type": "portraits", "avatars": map[string]string{p.member.ID: p.avatar}})
			}
		}
		p.send(map[string]any{"type": "state", "state": lr.state, "now": time.Now().UnixMilli()})
		if p.subscribed {
			p.send(map[string]any{"type": "access", "self": u.access})
		}
		if a.media != nil && auth.RTC {
			p.media = a.media.open(room, u.name)
			p.send(map[string]string{"type": "mediaSession", "identity": p.media.id, "ticket": p.media.ticket})
		} else if a.media != nil && auth.Voice {
			p.send(map[string]string{"type": "error", "message": "请更新客户端以使用房间通话"})
		}
		if p.voice {
			p.send(map[string]any{"type": "voiceAvailable"})
		}
		lr.presence()
		if lr.pending != nil && p.bufferSync {
			lr.pending[p] = true
			lr.notifyWait()
		}
	}
	lr.Unlock()
	defer func() {
		a.mu.Lock()
		lr.Lock()
		if p.media != nil {
			p.media.close()
		}
		delete(lr.clients, p)
		if lr.pending != nil {
			delete(lr.pending, p)
			a.checkWait(context.Background(), lr, room, p)
		}
		if len(lr.clients) == 0 {
			delete(a.rooms, room)
		} else {
			lr.presence()
		}
		lr.Unlock()
		a.mu.Unlock()
	}()
	if e != nil {
		return
	}
	if a.touch(c, room) != nil {
		return
	}
	lastCheck := time.Now()
	var lastProbe int64
	var lastSample, lastDeviceNotice, nextVoice time.Time
	for {
		var m struct {
			Type, Text, Action string
			Playback           *playbackSample
			Devices            *deviceState
			Replay             bool
			State              state
			Probe              int64
			RTT                *int
		}
		ws.SetReadDeadline(time.Now().Add(150 * time.Second))
		if ws.ReadJSON(&m) != nil {
			return
		}
		if time.Since(lastCheck) >= sessionCheckInterval {
			current := identity{token: credential}
			if a.identify(c, &current) != nil || a.touch(c, room) != nil {
				return
			}
			lastCheck = time.Now()
		}
		if m.Type == "ping" {
			lastProbe = m.Probe
			p.send(map[string]any{"type": "pong", "probe": m.Probe, "now": time.Now().UnixMilli()})
			continue
		}
		lr.Lock()
		switch m.Type {
		case "devices":
			// Rapid toggles update the stored snapshot even between broadcasts.
			if (p.media != nil || p.voice) && p.setDevices(m.Devices) && time.Since(lastDeviceNotice) >= 150*time.Millisecond {
				lastDeviceNotice = time.Now()
				lr.presence()
			}
		case "mediaReady":
			if p.media != nil {
				p.media.ready = true
				p.media.syncAccess(p.member.access)
			}
		case "ready":
			if m.State.Version == lr.state.Version && lr.pending[p] {
				delete(lr.pending, p)
				a.checkWait(c, lr, room, p)
			}
		case "progress":
			if time.Since(lastSample) >= 300*time.Millisecond {
				lastSample = time.Now()
				p.sample(m.Playback, lr.state.Asset)
				lr.presence()
			}
		case "latency":
			if m.Probe > 0 && m.Probe == lastProbe && m.RTT != nil && *m.RTT >= 0 && *m.RTT <= 120000 {
				p.sample(m.Playback, lr.state.Asset)
				first := p.member.RTT == nil
				p.member.RTT = m.RTT
				p.member.asOf = time.Now()
				lastProbe = 0
				if first {
					lr.presence()
				} else {
					p.send(map[string]any{"type": "presence", "members": lr.roster()})
				}
			}
		case "voice":
			// One mono PCM16 frame is 1024 samples at 16 kHz (64 ms).
			now := time.Now()
			if !p.voice || !p.member.allows("chat") || len(m.Text) != base64.StdEncoding.EncodedLen(2048) || nextVoice.After(now.Add(192*time.Millisecond)) {
				break
			}
			frame, err := base64.StdEncoding.DecodeString(m.Text)
			if err != nil || len(frame) != 2048 {
				break
			}
			if nextVoice.Before(now) {
				nextVoice = now
			}
			nextVoice = nextVoice.Add(64 * time.Millisecond)
			packet := map[string]string{"type": "voice", "from": p.member.ID, "text": m.Text}
			for listener := range lr.clients {
				if listener != p && listener.voice && len(listener.out) < cap(listener.out)/2 {
					listener.send(packet)
				}
			}
		case "chat":
			if !p.member.allows("chat") {
				p.denied()
				break
			}
			if len([]rune(m.Text)) > 0 && len([]rune(m.Text)) <= 200 {
				message := map[string]any{"type": "chat", "id": token(), "name": u.name, "text": m.Text, "at": time.Now().UnixMilli()}
				_, err := a.db.Exec(c, `update rooms set chat_history =
					(case when jsonb_array_length(chat_history) >= 100 then chat_history - 0 else chat_history end)
					|| jsonb_build_array($2::jsonb) where id=$1`, room, message)
				if err != nil {
					p.send(map[string]string{"type": "error", "message": "弹幕发送失败，请重试"})
					break
				}
				lr.broadcast(message)
			}
		case "control":
			if p.member.Role != "owner" && p.member.Role != "legacy" {
				p.denied()
				break
			}
			a.control(c, lr, room, p, m.State)
		case "command":
			a.command(c, lr, room, p, m.Action, m.State, m.Replay)
		}
		lr.Unlock()
	}
}
func (a *app) assetsChanged(room string) {
	a.mu.Lock()
	lr := a.rooms[room]
	a.mu.Unlock()
	if lr == nil {
		return
	}
	lr.Lock()
	defer lr.Unlock()
	for p := range lr.clients {
		if p.assetEvents {
			p.send(map[string]string{"type": "assets"})
		}
	}
}
func (lr *liveRoom) broadcast(m any) {
	for p := range lr.clients {
		p.send(m)
	}
}
func (a *app) control(c context.Context, lr *liveRoom, room string, p *peer, s state) {
	if s.Position < 0 || s.Position > 604800 || s.Rate < 0.25 || s.Rate > 4 {
		return
	}
	s.At = time.Now().UnixMilli()
	prior := s.Version
	s.Version++
	raw, e := json.Marshal(s)
	if e != nil {
		return
	}
	res, e := a.db.Exec(c, "update rooms set state=$1 where id=$2 and (state->>'version')::bigint=$3 and exists(select 1 from assets where id=$4 and assets.room=$2 and ready and original_id is null)", raw, room, prior, s.Asset)
	if e != nil || res.RowsAffected() != 1 {
		p.send(map[string]string{"type": "error", "message": "房间状态已变化，请重试"})
		return
	}
	lr.pending = nil
	lr.state = s
	lr.broadcast(map[string]any{"type": "state", "state": s, "now": time.Now().UnixMilli()})
}

func (p *peer) denied() {
	p.send(map[string]string{"type": "error", "message": "房主尚未授权此操作"})
}

// Derive all unchanged fields from the authoritative room clock. A play or
// pause permission alone must not allow a client to seek or replace media.
func (a *app) command(c context.Context, lr *liveRoom, room string, p *peer, action string, intent state, replay bool) {
	s := lr.state
	if intent.Version != s.Version {
		p.send(map[string]any{"type": "state", "message": "房间状态已更新，请重新操作", "state": s, "now": time.Now().UnixMilli()})
		return
	}
	if s.Playing {
		s.Position += float64(max(int64(0), time.Now().UnixMilli()-s.At)) * s.Rate / 1000
	}
	if action == "seek" {
		if intent.Position >= s.Position {
			action = "forward"
		} else {
			action = "back"
		}
	}
	if !p.member.allows(action) {
		p.denied()
		return
	}
	switch action {
	case "play":
		if replay {
			if !p.member.allows("back") {
				p.denied()
				return
			}
			s.Position = 0
		}
		s.Playing = true
	case "pause":
		s.Playing = false
	case "forward", "back":
		if (action == "forward" && intent.Position < s.Position) || (action == "back" && intent.Position > s.Position) {
			p.denied()
			return
		}
		s.Position = intent.Position
	case "rate":
		s.Rate = intent.Rate
	case "select":
		if intent.Asset == s.Asset && (!p.member.allows("back") || !p.member.allows("pause")) {
			p.denied()
			return
		}
		s.Asset = intent.Asset
		s.Position = 0
		s.Playing = false
	default:
		return
	}
	resume := s.Playing || (lr.pending != nil && (action == "forward" || action == "back" || action == "rate"))
	if resume && (action == "forward" || action == "back" || action == "play" || lr.pending != nil) {
		wait := map[*peer]bool{}
		for client := range lr.clients {
			if client.bufferSync {
				wait[client] = true
			}
		}
		if len(wait) > 0 {
			s.Playing = false
			a.control(c, lr, room, p, s)
			if lr.state.Version == s.Version+1 {
				lr.pending = wait
				lr.notifyWait()
			}
			return
		}
	}
	s.Position = math.Min(s.Position, 604800)
	a.control(c, lr, room, p, s)
}

func (p *peer) sample(q *playbackSample, asset string) {
	p.member.Playback = nil
	if q != nil && q.Asset == asset && q.Asset != "" && q.Position >= 0 && q.Position <= 604800 && (q.Phase == "playing" || q.Phase == "paused" || q.Phase == "buffering") {
		p.member.Playback = q
	}
}

func (a *app) disconnectCredential(room, key string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if lr := a.rooms[room]; lr != nil {
		lr.Lock()
		defer lr.Unlock()
		for p := range lr.clients {
			if p.credential == key {
				p.ws.Close()
			}
		}
	}
}
func (lr *liveRoom) notifyWait() {
	names := []string{}
	for p := range lr.pending {
		names = append(names, p.member.Name)
	}
	sort.Strings(names)
	lr.broadcast(map[string]any{"type": "bufferWait", "version": lr.state.Version, "names": names})
}
func (a *app) checkWait(c context.Context, lr *liveRoom, room string, p *peer) {
	if len(lr.pending) > 0 {
		lr.notifyWait()
		return
	}
	if len(lr.clients) == 0 {
		lr.pending = nil
		return
	}
	s := lr.state
	s.Playing = true
	a.control(c, lr, room, p, s)
}
