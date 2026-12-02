package main

import (
	"context"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"net/http"
	"strings"
)

var capabilities = map[string]bool{"play": true, "pause": true, "forward": true, "back": true, "chat": true, "camera": true, "upload": true, "select": true, "rate": true}

type access struct {
	ID          string          `json:"id"`
	Role        string          `json:"role"`
	Permissions map[string]bool `json:"permissions"`
}

func (u access) allows(action string) bool {
	return capabilities[action] && (u.canManage() || u.Role == "legacy" || u.Permissions[action])
}
func (u access) canManage() bool { return u.Role == "owner" || u.Role == "manager" }
func forbidden() error           { return fault{403, "房主尚未授权此操作"} }

const roleSQL = "case when r.owner_token=m.token then 'owner' when r.owner_token is null then 'legacy' when m.permissions @> '{\"manage\":true}' then 'manager' else 'member' end"

func (a *app) identify(c context.Context, u *identity) error {
	return a.db.QueryRow(c, `select m.token,m.room,m.nickname,m.public_id::text,`+roleSQL+`,m.permissions from members m join rooms r on r.id=m.room
 where (m.token=$1 and m.account_id is null) or m.token=(select rs.member_key from room_sessions rs join account_sessions s on s.token=rs.session_key join members bound on bound.token=rs.member_key and bound.account_id=s.account_id where rs.token=$1 and s.expires_at>now())`, u.token).Scan(&u.token, &u.room, &u.name, &u.ID, &u.Role, &u.Permissions)
}

type roomCard struct {
	Title  string `json:"title"`
	Invite string `json:"invite"`
}
type directoryCard struct {
	roomCard
	Creator string `json:"creator"`
}

func (a *app) directory(w http.ResponseWriter, r *http.Request, _ identity) error {
	params := r.URL.Query()
	query := strings.TrimSpace(params.Get("q"))
	rows, e := a.db.Query(r.Context(), `select r.title,r.invite,coalesce(m.nickname,'') from rooms r left join members m on m.token=r.owner_token
		where listed and invite > $1 and
		($2::text = '' or strpos(lower(title),lower($2)) > 0 or strpos(lower(invite),lower($2)) > 0)
		order by invite limit 51`, params.Get("after"), query)
	if e != nil {
		return e
	}
	defer rows.Close()
	rooms := []directoryCard{}
	for rows.Next() {
		var card directoryCard
		if e = rows.Scan(&card.Title, &card.Invite, &card.Creator); e != nil {
			return e
		}
		rooms = append(rooms, card)
	}
	if e = rows.Err(); e != nil {
		return e
	}
	more := len(rooms) > 50
	if more {
		rooms = rooms[:50]
	}
	w.Header().Set("Cache-Control", "no-store")
	return respond(w, map[string]any{"rooms": rooms, "more": more})
}
func (a *app) preview(w http.ResponseWriter, r *http.Request, _ identity) error {
	var card directoryCard
	err := a.db.QueryRow(r.Context(), "select r.title,r.invite,coalesce(m.nickname,'') from rooms r left join members m on m.token=r.owner_token where r.invite=$1", strings.ToLower(chi.URLParam(r, "invite"))).Scan(&card.Title, &card.Invite, &card.Creator)
	if errors.Is(err, pgx.ErrNoRows) {
		return fault{404, "没有找到这个房间，请核对房间码"}
	}
	if err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	return respond(w, card)
}
func (a *app) roomInfo(w http.ResponseWriter, r *http.Request, u identity) error {
	var title string
	var listed bool
	var defaults map[string]bool
	if e := a.db.QueryRow(r.Context(), "select title,listed,default_permissions from rooms where id=$1", u.room).Scan(&title, &listed, &defaults); e != nil {
		return e
	}
	w.Header().Set("Cache-Control", "no-store")
	return respond(w, map[string]any{"self": u.access, "title": title, "listed": listed, "defaults": defaults})
}
func (a *app) settings(w http.ResponseWriter, r *http.Request, u identity) error {
	if !u.canManage() {
		return forbidden()
	}
	var p struct {
		Title    string
		Listed   bool
		Defaults map[string]bool
	}
	if e := body(r, &p); e != nil {
		return e
	}
	p.Title = strings.TrimSpace(p.Title)
	if p.Title == "" || len([]rune(p.Title)) > 60 {
		return bad("房间名称为 1–60 字")
	}
	for key := range p.Defaults {
		if !capabilities[key] {
			return bad("未知默认权限")
		}
	}
	if p.Defaults != nil && u.Role != "owner" {
		return forbidden()
	}
	res, e := a.db.Exec(r.Context(), `update rooms r set title=$1,listed=$2,default_permissions=coalesce($5::jsonb,default_permissions)
 where id=$3 and (owner_token=$4 or ($5::jsonb is null and exists(select 1 from members m where m.room=r.id and m.token=$4 and m.permissions @> '{"manage":true}')))`, p.Title, p.Listed, u.room, u.token, p.Defaults)
	if e != nil {
		return e
	}
	if res.RowsAffected() != 1 {
		return forbidden()
	}
	a.mu.Lock()
	if lr := a.rooms[u.room]; lr != nil {
		lr.Lock()
		lr.broadcast(map[string]string{"type": "settings"})
		lr.Unlock()
	}
	a.mu.Unlock()
	return respond(w, true)
}

type memberDetails struct {
	access
	Name string `json:"name"`
}

func (a *app) roomMembers(w http.ResponseWriter, r *http.Request, u identity) error {
	if !u.canManage() {
		return forbidden()
	}
	rows, e := a.db.Query(r.Context(), "select m.public_id::text,m.nickname,m.permissions,"+roleSQL+" from members m join rooms r on r.id=m.room where m.room=$1 and m.token<>$2 order by nickname,public_id", u.room, u.token)
	if e != nil {
		return e
	}
	defer rows.Close()
	list := []memberDetails{}
	for rows.Next() {
		m := memberDetails{}

		if e = rows.Scan(&m.ID, &m.Name, &m.Permissions, &m.Role); e != nil {
			return e
		}
		list = append(list, m)
	}
	if e = rows.Err(); e != nil {
		return e
	}
	w.Header().Set("Cache-Control", "no-store")
	return respond(w, list)
}
func (a *app) permission(w http.ResponseWriter, r *http.Request, u identity) error {
	if !u.canManage() {
		return forbidden()
	}
	var p struct {
		ID, Action string
		Allow      *bool
	}
	if e := body(r, &p); e != nil {
		return e
	}
	if p.Action == "manage" && u.Role != "owner" {
		return forbidden()
	}
	if (!capabilities[p.Action] && p.Action != "manage") || p.Allow == nil {
		return bad("未知权限")
	}
	// Serialize permission changes with joins and commands in this room.
	a.mu.Lock()
	lr := a.rooms[u.room]
	if lr != nil {
		lr.Lock()
		a.mu.Unlock()
		defer lr.Unlock()
	} else {
		defer a.mu.Unlock()
	}
	var perms map[string]bool
	err := a.db.QueryRow(r.Context(), `update members m set customized_grants=true,permissions=jsonb_set(m.permissions,array[$1::text],to_jsonb($2::boolean))
 from rooms r where r.id=m.room and m.room=$3 and m.public_id::text=$4 and m.token<>$5 and m.token<>r.owner_token
 and (r.owner_token=$5 or ($1<>'manage' and not m.permissions @> '{"manage":true}' and exists(select 1 from members actor where actor.room=r.id and actor.token=$5 and actor.permissions @> '{"manage":true}')))
 returning m.permissions`, p.Action, *p.Allow, u.room, p.ID, u.token).Scan(&perms)
	if err != nil {
		return fault{400, "房间成员不可用"}
	}
	if lr != nil {
		for client := range lr.clients {
			if client.member.ID == p.ID {
				client.member.Permissions = perms
				if perms["manage"] {
					client.member.Role = "manager"
				} else {
					client.member.Role = "member"
				}
				if client.media != nil && (p.Action == "chat" || p.Action == "camera" || p.Action == "manage") {
					client.media.syncAccess(client.member.access)
				}
				client.send(map[string]any{"type": "access", "self": client.member.access})
			}
		}
	}
	if lr != nil && p.Action == "manage" {
		lr.presence()
		lr.broadcast(map[string]string{"type": "settings"})
	}
	return respond(w, perms)
}

// Atomically replace the owner only while the caller still owns this room.
func (a *app) transferOwner(w http.ResponseWriter, r *http.Request, u identity) error {
	if u.Role != "owner" {
		return forbidden()
	}
	var p struct{ ID string }
	if err := body(r, &p); err != nil {
		return err
	}
	a.mu.Lock()
	lr := a.rooms[u.room]
	if lr != nil {
		lr.Lock()
		a.mu.Unlock()
		defer lr.Unlock()
	} else {
		defer a.mu.Unlock()
	}
	result, err := a.db.Exec(r.Context(), `update rooms r set owner_token=m.token from members m
 where r.id=$1 and r.owner_token=$2 and m.room=r.id and m.public_id::text=$3 and m.token<>$2`, u.room, u.token, p.ID)
	if err != nil {
		return err
	}
	if result.RowsAffected() != 1 {
		return forbidden()
	}
	if lr != nil {
		for client := range lr.clients {
			switch client.member.ID {
			case u.ID:
				client.member.Role = "member"
				if client.member.Permissions["manage"] {
					client.member.Role = "manager"
				}
			case p.ID:
				client.member.Role = "owner"
			default:
				continue
			}
			client.send(map[string]any{"type": "access", "self": client.member.access})
			if client.media != nil {
				client.media.syncAccess(client.member.access)
			}
		}
		lr.presence()
		lr.broadcast(map[string]string{"type": "settings"})
	}
	return respond(w, true)
}
