package tickets_test

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/helpdesk/hdtest"
	"github.com/useopendesk/opendesk/internal/helpdesk/tickets"
	"github.com/useopendesk/opendesk/internal/ids"
	"github.com/useopendesk/opendesk/internal/jobs"
)

func addWebhook(t *testing.T, e *hdtest.Env, ws hdtest.WS) uuid.UUID {
	t.Helper()
	id := ids.New()
	e.Exec(`INSERT INTO webhooks (id, workspace_id, url, secret_enc, events, verified_at) VALUES ($1, $2, 'https://hooks.example.test/in', '\x00', '{automation.webhook}', now())`, id, ws.ID)
	return id
}

func webhookJobs(t *testing.T, e *hdtest.Env, wid uuid.UUID) []jobs.AutomationWebhookArgs {
	t.Helper()
	var out []jobs.AutomationWebhookArgs
	for _, raw := range e.Jobs(jobs.AutomationWebhookArgs{}.Kind(), wid) {
		var a jobs.AutomationWebhookArgs
		if err := json.Unmarshal(raw, &a); err != nil {
			t.Fatal(err)
		}
		out = append(out, a)
	}
	return out
}

// send_webhook queues one delivery job per run and automation, on any trigger, after the
// run's own changes, and changes nothing on the ticket itself.
func TestAutomationSendsWebhook(t *testing.T) {
	e, ws := newEnv(t)
	hook := addWebhook(t, e, ws)
	created := addAutomation(t, e, ws, jobs.TriggerTicketCreated, 0,
		[]map[string]string{{"field": "subject", "op": "contains", "value": "crash"}},
		[]map[string]string{{"type": "add_tag", "value": "2nd-level"}, {"type": "send_webhook", "value": hook.String()}})
	updated := addAutomation(t, e, ws, jobs.TriggerTicketUpdated, 0,
		[]map[string]string{{"field": "tag", "op": "equals", "value": "2nd-level"}},
		[]map[string]string{{"type": "send_webhook", "value": hook.String()}})

	tk := createTicket(t, e, ws, map[string]any{"subject": "App crash on save"})
	runTriggers(t, e, ws.ID)
	got := webhookJobs(t, e, ws.ID)
	if len(got) != 2 {
		t.Fatalf("webhook jobs %+v", got)
	}
	slices.SortFunc(got, func(a, b jobs.AutomationWebhookArgs) int {
		if a.Trigger == b.Trigger {
			return 0
		}
		if a.Trigger == jobs.TriggerTicketCreated {
			return -1
		}
		return 1
	})
	first, chained := got[0], got[1]
	if first.AutomationID != created || first.Trigger != jobs.TriggerTicketCreated || first.WebhookID != hook || first.TicketID != tk.ID ||
		first.AutomationName != "auto ticket_created" || first.RunKey == "" {
		t.Fatalf("ticket_created job %+v", first)
	}
	if chained.AutomationID != updated || chained.Trigger != jobs.TriggerTicketUpdated || chained.RunKey != first.RunKey {
		t.Fatalf("ticket_updated job %+v", chained)
	}
	if tags := getTicket(t, e, ws, tk.ID).Tags; len(tags) != 1 {
		t.Fatalf("tags %+v", tags)
	}

	// A retried trigger job keeps its run key: nothing is queued twice. Another run queues again.
	e.Exec(`UPDATE tickets SET subject = 'App crash again' WHERE id = $1`, tk.ID)
	a := jobs.TicketTriggerArgs{WorkspaceID: ws.ID, TicketID: tk.ID, Trigger: jobs.TriggerTicketCreated}
	for range 2 {
		if err := tickets.RunTriggerKeyed(e.Ctx, e.D, a, "job:42"); err != nil {
			t.Fatal(err)
		}
	}
	if got := webhookJobs(t, e, ws.ID); len(got) != 1 || got[0].RunKey != "job:42" || got[0].AutomationID != created {
		t.Fatalf("retried run queued %+v", got)
	}
	if err := tickets.RunTriggerKeyed(e.Ctx, e.D, a, "job:43"); err != nil {
		t.Fatal(err)
	}
	if got := webhookJobs(t, e, ws.ID); len(got) != 1 || got[0].RunKey != "job:43" {
		t.Fatalf("next run queued %+v", got)
	}
}
