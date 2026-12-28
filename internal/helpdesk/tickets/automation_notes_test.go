package tickets_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/auth"
	"github.com/useopendesk/opendesk/internal/domain"
	"github.com/useopendesk/opendesk/internal/helpdesk/hd"
	"github.com/useopendesk/opendesk/internal/helpdesk/hdtest"
)

func TestTicketAutomationNotes(t *testing.T) {
	e, ws := newEnv(t)
	ticket := createTicket(t, e, ws, map[string]any{"kind": "note", "channel": "api"})
	path := "/v1/tickets/" + ticket.ID.String() + "/messages"
	key := hdtest.Auth{Bearer: e.APIKey(ws, "tickets:notes")}
	var got domain.Message
	e.Do("POST", path, key, map[string]any{"kind": "note", "body_markdown": "**Plan ended**\n\n[Dashboard](https://example.com)\n\n*Checked today*"}).Want(t, 201).JSON(t, &got)
	if got.Kind != "note" || got.Author.APIKey == nil || got.Author.APIKey.Name != "test" || !strings.Contains(got.BodyHTML, "<strong>Plan ended</strong>") || !strings.Contains(got.BodyHTML, "<em>Checked today</em>") {
		t.Fatalf("ticket note: %+v", got)
	}
	e.Do("GET", path, key, nil).Want(t, 403)
	lead := e.AddUser(ws, auth.RoleAgent, "Lena Lead")
	private := addPrivateTeam(t, e, ws, map[uuid.UUID]string{lead.ID: hd.TeamLead})
	var hidden struct{ ID uuid.UUID }
	e.Do("POST", "/v1/tickets", lead.As(ws), map[string]any{"subject": "Private", "kind": "note", "body_html": "Internal",
		"team_id": private.String()}).Want(t, 201).JSON(t, &hidden)
	e.Do("POST", "/v1/tickets/"+hidden.ID.String()+"/messages", key, map[string]any{"kind": "note", "body_markdown": "**Update**"}).Want(t, 404)
	for _, b := range []map[string]any{
		{"kind": "reply", "body_html": "Hello"},
		{"kind": "note", "body_html": "Hi", "status": "solved"},
		{"kind": "note", "body_html": "Hi", "saved_reply_ids": []string{"anything"}},
	} {
		e.Do("POST", path, key, b).Want(t, 403)
	}
	for _, b := range []map[string]any{
		{"kind": "reply", "body_markdown": "Hello"},
		{"kind": "note", "body_markdown": "Hello", "body_html": "<p>Conflicting</p>"},
		{"kind": "note", "body_markdown": "  "},
	} {
		e.Do("POST", path, ws.Owner.As(ws), b).Want(t, 422)
	}
}
