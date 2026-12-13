package core

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/useopendesk/opendesk/internal/ids"
	"github.com/useopendesk/opendesk/internal/jobs"
)

// An automation's send_webhook reaches the webhook it names and no other, once per run,
// and is skipped (without an error) when it may not or cannot go out.
func TestAutomationWebhook(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	u, _ := e.signup("autohook")
	wid := uuid.MustParse(u.newWorkspace("Autohook Co"))
	got := make(chan *http.Request, 4)
	bodies := make(chan []byte, 4)
	recv := httptest.NewServer(echoChallenges(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got <- r
		bodies <- b
	}))
	defer recv.Close()
	hook := func(events []string) uuid.UUID {
		t.Helper()
		r := u.do("POST", "/v1/webhooks", map[string]any{"url": recv.URL + "/hook", "events": events})
		if r.Status != 201 || r.Body["verified"] != true {
			t.Fatalf("create webhook: %d %s", r.Status, r.Raw)
		}
		return uuid.MustParse(r.str("id"))
	}
	named := hook([]string{automationWebhookEvent})
	everything := hook([]string{"*"})

	ticket := ids.New()
	if _, err := e.d.DB.Pool.Exec(ctx, `INSERT INTO tickets (id, workspace_id, number, subject, channel, brand_id) VALUES ($1, $2, 7, 'Crash on save', 'api',
		(SELECT id FROM brands WHERE workspace_id = $2 AND is_default))`, ticket, wid); err != nil {
		t.Fatal(err)
	}
	automation := ids.New()
	args := jobs.AutomationWebhookArgs{WorkspaceID: wid, TicketID: ticket, WebhookID: named, AutomationID: automation,
		AutomationName: "Second level", Trigger: jobs.TriggerTicketCreated, RunKey: "job:1"}
	work := func(a jobs.AutomationWebhookArgs) {
		t.Helper()
		if err := (&automationWebhookWorker{s: e.s}).Work(ctx, &river.Job[jobs.AutomationWebhookArgs]{Args: a}); err != nil {
			t.Fatal(err)
		}
	}
	count := func(h uuid.UUID) int {
		t.Helper()
		var n int
		if err := e.d.DB.Pool.QueryRow(ctx, `SELECT count(*) FROM webhook_deliveries WHERE webhook_id = $1 AND event_type = $2`, h, automationWebhookEvent).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	// One delivery to the named webhook alone, and a retry or replay of the run adds none.
	work(args)
	work(args)
	if count(named) != 1 || count(everything) != 0 {
		t.Fatalf("deliveries: named %d, everything %d", count(named), count(everything))
	}
	var did uuid.UUID
	var payload []byte
	if err := e.d.DB.Pool.QueryRow(ctx, `SELECT id, payload FROM webhook_deliveries WHERE webhook_id = $1`, named).Scan(&did, &payload); err != nil {
		t.Fatal(err)
	}
	var env struct {
		ID          uuid.UUID `json:"id"`
		WorkspaceID uuid.UUID `json:"workspace_id"`
		Type        string    `json:"type"`
		Visibility  string    `json:"visibility"`
		Data        struct {
			Automation struct {
				ID   uuid.UUID `json:"id"`
				Name string    `json:"name"`
			} `json:"automation"`
			Trigger string `json:"trigger"`
			Ticket  struct {
				ID      uuid.UUID `json:"id"`
				Subject string    `json:"subject"`
			} `json:"ticket"`
			MessageID *uuid.UUID `json:"message_id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(payload, &env); err != nil {
		t.Fatal(err)
	}
	if env.Type != automationWebhookEvent || env.Visibility != "agents" || env.WorkspaceID != wid || env.ID != automationWebhookEventID(args) ||
		env.Data.Automation.ID != automation || env.Data.Automation.Name != "Second level" || env.Data.Trigger != jobs.TriggerTicketCreated ||
		env.Data.Ticket.ID != ticket || env.Data.Ticket.Subject != "Crash on save" || env.Data.MessageID != nil {
		t.Fatalf("payload %s", payload)
	}
	job := &river.Job[jobs.WebhookDeliverArgs]{Args: jobs.WebhookDeliverArgs{DeliveryID: did}}
	job.JobRow = &rivertype.JobRow{Attempt: 1, MaxAttempts: webhookMaxAttempts}
	if err := (&deliverWorker{s: e.s}).Work(ctx, job); err != nil {
		t.Fatal(err)
	}
	if r := <-got; r.Header.Get("OD-Event-Type") != automationWebhookEvent || r.Header.Get("OD-Signature") == "" {
		t.Fatalf("delivery headers %v", r.Header)
	}
	if b := <-bodies; string(b) != string(payload) {
		t.Fatalf("delivered %s", b)
	}

	// Another run of the same automation sends again; so does a webhook subscribed to everything when named.
	next := args
	next.RunKey = "job:2"
	work(next)
	toAll := args
	toAll.WebhookID = everything
	work(toAll)
	if count(named) != 2 || count(everything) != 1 {
		t.Fatalf("second run: named %d, everything %d", count(named), count(everything))
	}

	// Skipped: a disabled, unverified, missing or foreign webhook, a private team's ticket
	// the webhook is not granted, and a suspended workspace.
	skip := func(name string, a jobs.AutomationWebhookArgs, before func(), after func()) {
		t.Helper()
		before()
		a.RunKey = "skip:" + name
		n := count(a.WebhookID)
		work(a)
		if count(a.WebhookID) != n {
			t.Fatalf("%s: delivery queued", name)
		}
		after()
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := e.d.DB.Pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	nothing := func() {}
	skip("disabled", args, func() { exec(`UPDATE webhooks SET enabled = false WHERE id = $1`, named) },
		func() { exec(`UPDATE webhooks SET enabled = true WHERE id = $1`, named) })
	skip("unverified", args, func() { exec(`UPDATE webhooks SET verified_at = NULL WHERE id = $1`, named) },
		func() { exec(`UPDATE webhooks SET verified_at = now() WHERE id = $1`, named) })
	missing := args
	missing.WebhookID = ids.New()
	skip("missing", missing, nothing, nothing)
	o, _ := e.signup("autohook-other")
	o.newWorkspace("Other Co")
	r := o.do("POST", "/v1/webhooks", map[string]any{"url": recv.URL + "/other"})
	if r.Status != 201 {
		t.Fatalf("other webhook: %d %s", r.Status, r.Raw)
	}
	foreign := args
	foreign.WebhookID = uuid.MustParse(r.str("id"))
	skip("foreign", foreign, nothing, nothing)
	team := ids.New()
	exec(`INSERT INTO teams (id, workspace_id, name, private) VALUES ($1, $2, 'Security', true)`, team, wid)
	skip("private team", args, func() { exec(`UPDATE tickets SET team_id = $2 WHERE id = $1`, ticket, team) }, nothing)
	exec(`UPDATE webhooks SET private_team_ids = ARRAY[$2::uuid] WHERE id = $1`, named, team)
	granted := args
	granted.RunKey = "granted"
	work(granted)
	var deliveryTeam *uuid.UUID
	if err := e.d.DB.Pool.QueryRow(ctx, `SELECT team_id FROM webhook_deliveries WHERE event_id = $1`, automationWebhookEventID(granted)).Scan(&deliveryTeam); err != nil ||
		deliveryTeam == nil || *deliveryTeam != team {
		t.Fatalf("granted private team delivery: %v %v", deliveryTeam, err)
	}
	// A move out of the private team that is still being written holds the worker back: it sends
	// the ticket as committed, scoped to the team that ticket is in, never an older state with a newer team.
	tx, err := e.d.DB.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }() // a failure below must not leave the row locked
	if _, err := tx.Exec(ctx, `UPDATE tickets SET team_id = NULL, subject = 'Moved out' WHERE id = $1`, ticket); err != nil {
		t.Fatal(err)
	}
	moving := args
	moving.RunKey = "moving"
	done := make(chan error, 1)
	go func() {
		done <- (&automationWebhookWorker{s: e.s}).Work(ctx, &river.Job[jobs.AutomationWebhookArgs]{Args: moving})
	}()
	select {
	case err := <-done:
		_ = tx.Rollback(ctx)
		t.Fatalf("worker did not wait for the ticket being moved: %v", err)
	case <-time.After(300 * time.Millisecond):
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	var movedTeam *uuid.UUID
	var movedSubject string
	if err := e.d.DB.Pool.QueryRow(ctx, `SELECT team_id, payload->'data'->'ticket'->>'subject' FROM webhook_deliveries WHERE event_id = $1`,
		automationWebhookEventID(moving)).Scan(&movedTeam, &movedSubject); err != nil || movedTeam != nil || movedSubject != "Moved out" {
		t.Fatalf("moved ticket delivery: team %v subject %q %v", movedTeam, movedSubject, err)
	}
	exec(`UPDATE tickets SET team_id = $2 WHERE id = $1`, ticket, team)

	skip("suspended", args, func() { exec(`UPDATE workspaces SET suspended_at = now() WHERE id = $1`, wid) },
		func() { exec(`UPDATE workspaces SET suspended_at = NULL WHERE id = $1`, wid) })
	exec(`DELETE FROM tickets WHERE id = $1`, ticket)
	skip("deleted ticket", args, nothing, nothing)
}
