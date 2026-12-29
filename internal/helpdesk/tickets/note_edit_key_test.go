package tickets_test

import (
	"testing"

	"github.com/useopendesk/opendesk/internal/auth"
	"github.com/useopendesk/opendesk/internal/crypto"
	"github.com/useopendesk/opendesk/internal/domain"
	"github.com/useopendesk/opendesk/internal/helpdesk/hdtest"
	"github.com/useopendesk/opendesk/internal/ids"
)

// An API key edits the notes it wrote, and only those: not another key's, not a member's.
func TestAPIKeyEditsOnlyItsOwnNotes(t *testing.T) {
	e, ws := newEnv(t)
	key := func(name string) string {
		secret := "od_live_" + crypto.RandomToken(32)
		e.Exec(`INSERT INTO api_keys (id, workspace_id, name, prefix, key_hash, scopes) VALUES ($1, $2, $3, $4, $5, $6)`,
			ids.New(), ws.ID, name, secret[:12], crypto.HashToken(secret), []string{auth.ScopeTicketsRead, auth.ScopeTicketsWrite})
		return secret
	}
	mine, other := key("JFDIbot"), key("Another job")
	tk := createTicket(t, e, ws, map[string]any{"contact": map[string]any{"email": "carla@example.com", "name": "Carla"}})
	path := "/v1/tickets/" + tk.ID.String() + "/messages"

	var byKey, byMember domain.Message
	e.Do("POST", path, hdtest.Auth{Bearer: mine}, map[string]any{"kind": "note", "body_html": "<p>Paid. Booked.</p>"}).Want(t, 201).JSON(t, &byKey)
	e.Do("POST", path, ws.Agent.As(ws), map[string]any{"kind": "note", "body_html": "<p>Mine</p>"}).Want(t, 201).JSON(t, &byMember)

	var edited domain.Message
	e.Do("PATCH", path+"/"+byKey.ID.String(), hdtest.Auth{Bearer: mine}, map[string]any{"body_html": "<ul><li>Paid</li><li>Booked</li></ul>"}).Want(t, 200).JSON(t, &edited)
	if edited.EditedAt == nil || edited.BodyText == "Paid. Booked." {
		t.Fatalf("key's own note not edited: %+v", edited)
	}
	e.Do("PATCH", path+"/"+byKey.ID.String(), hdtest.Auth{Bearer: other}, map[string]any{"body_html": "<p>x</p>"}).Want(t, 403)
	e.Do("PATCH", path+"/"+byMember.ID.String(), hdtest.Auth{Bearer: mine}, map[string]any{"body_html": "<p>x</p>"}).Want(t, 403)
	e.Do("PATCH", path+"/"+byKey.ID.String(), ws.Agent.As(ws), map[string]any{"body_html": "<p>x</p>"}).Want(t, 403)
}
