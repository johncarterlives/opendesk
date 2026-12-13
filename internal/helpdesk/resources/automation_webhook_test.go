package resources_test

import (
	"strings"
	"testing"

	"github.com/useopendesk/opendesk/internal/helpdesk/hdtest"
	"github.com/useopendesk/opendesk/internal/helpdesk/resources"
	"github.com/useopendesk/opendesk/internal/ids"
)

// send_webhook names a webhook of the workspace, on any trigger.
func TestAutomationSendWebhookAction(t *testing.T) {
	e := hdtest.New(t, resources.Register)
	ws := e.NewWorkspace()
	other := e.NewWorkspace()
	ad := ws.Admin.As(ws)
	hook, foreign := ids.New(), ids.New()
	e.Exec(`INSERT INTO webhooks (id, workspace_id, url, secret_enc) VALUES ($1, $2, 'https://hooks.example.test/a', '\x00')`, hook, ws.ID)
	e.Exec(`INSERT INTO webhooks (id, workspace_id, url, secret_enc) VALUES ($1, $2, 'https://hooks.example.test/b', '\x00')`, foreign, other.ID)

	for _, trigger := range []string{"ticket_created", "customer_replied", "agent_replied", "ticket_updated", "call_ended"} {
		var a automation
		e.Do("POST", "/v1/automations", ad, map[string]any{"name": "Hand over " + trigger, "trigger": trigger,
			"actions": []map[string]any{{"type": "send_webhook", "value": " " + strings.ToUpper(hook.String()) + " "}}}).Want(t, 201).JSON(t, &a)
		if len(a.Actions) != 1 || a.Actions[0]["type"] != "send_webhook" || a.Actions[0]["value"] != hook.String() {
			t.Fatalf("%s: stored %+v", trigger, a.Actions)
		}
	}
	for i, v := range []string{"", "not-an-id", ids.New().String(), foreign.String()} {
		if r := e.Do("POST", "/v1/automations", ad, map[string]any{"name": "x", "trigger": "ticket_created",
			"actions": []map[string]any{{"type": "send_webhook", "value": v}}}); r.Status != 422 {
			t.Errorf("bad[%d] %q: status %d %s", i, v, r.Status, r.Body)
		}
	}
}
