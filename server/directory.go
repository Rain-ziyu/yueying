package main

import (
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

type roomCard struct {
	Invite  string `json:"invite"`
	Title   string `json:"title"`
	Creator string `json:"creator"`
}

func (a *app) directory(w http.ResponseWriter, r *http.Request, _ identity) error {
	term := strings.TrimSpace(r.URL.Query().Get("q"))
	rows, err := a.db.Query(r.Context(), `select invite,title,creator from rooms where listed and
 (strpos(lower(title),lower($1)) > 0 or strpos(invite,lower($1)) > 0)
 order by created_at desc,id limit 100`, term)
	if err != nil {
		return err
	}
	rooms, err := pgx.CollectRows(rows, pgx.RowToStructByPos[roomCard])
	if err != nil {
		return err
	}
	return respond(w, rooms)
}

func (a *app) preview(w http.ResponseWriter, r *http.Request, _ identity) error {
	var card roomCard
	err := a.db.QueryRow(r.Context(), "select invite,title,creator from rooms where invite=$1", strings.ToLower(chi.URLParam(r, "invite"))).Scan(&card.Invite, &card.Title, &card.Creator)
	if errors.Is(err, pgx.ErrNoRows) {
		return fault{404, "没有找到这个房间，请核对房间码"}
	}
	if err != nil {
		return err
	}
	return respond(w, card)
}
