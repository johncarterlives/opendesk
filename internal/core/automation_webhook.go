package core

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/useopendesk/opendesk/internal/db"
	"github.com/useopendesk/opendesk/internal/domain"
	"github.com/useopendesk/opendesk/internal/events"
	"github.com/useopendesk/opendesk/internal/jobs"
)

// automationWebhookEvent is the type of the delivery an automation's send_webhook action
// sends. No stored event carries it: it reaches only the webhook the action names, so a
// webhook that subscribes to it alone receives nothing else.
const automationWebhookEvent = "automation.webhook"

// automationWebhookNS derives a delivery's event id from its run, so the same run, automation
// and webhook always name the same delivery.
var automationWebhookNS = uuid.MustParse("6f1d8a52-3c0b-4e57-9a43-5b2f7e0c9d41")

// automationWebhookEventID is the event id of the delivery for one run of one automation to one webhook.
func automationWebhookEventID(a jobs.AutomationWebhookArgs) uuid.UUID {
	return uuid.NewSHA1(automationWebhookNS, []byte(a.WorkspaceID.String()+"|"+a.WebhookID.String()+"|"+a.AutomationID.String()+"|"+a.RunKey))
}

// automationWebhookWorker queues the one signed delivery of an automation's send_webhook
// action (contracts/events.md "Automation webhooks").
type automationWebhookWorker struct {
	river.WorkerDefaults[jobs.AutomationWebhookArgs]
	s *svc
}

func (w *automationWebhookWorker) Work(ctx context.Context, job *river.Job[jobs.AutomationWebhookArgs]) error {
	a := job.Args
	log := w.s.d.Log.With("automation_id", a.AutomationID, "webhook_id", a.WebhookID, "ticket_id", a.TicketID)
	// A suspended workspace sends no webhooks (contracts/admin.md).
	if suspended, err := domain.WorkspaceSuspended(ctx, w.s.d.DB.Pool, a.WorkspaceID); err != nil || suspended {
		if suspended {
			log.Info("automation webhook skipped", "reason", "workspace suspended")
		}
		return err
	}
	return w.s.tx(ctx, func(tx pgx.Tx) error {
		eventID := automationWebhookEventID(a)
		// One delivery per run, automation and webhook, whatever retries or replays the job.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('automation_webhook:' || $1::text, 0))`, eventID); err != nil {
			return err
		}
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM webhook_deliveries WHERE webhook_id = $1 AND event_id = $2)`,
			a.WebhookID, eventID).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return nil
		}
		var enabled, verified bool
		var teams []uuid.UUID
		err := tx.QueryRow(ctx, `SELECT enabled, verified_at IS NOT NULL, private_team_ids FROM webhooks WHERE workspace_id = $1 AND id = $2`,
			a.WorkspaceID, a.WebhookID).Scan(&enabled, &verified, &teams)
		switch {
		case db.IsNotFound(err):
			log.Info("automation webhook skipped", "reason", "webhook not found")
			return nil
		case err != nil:
			return err
		case !enabled:
			log.Info("automation webhook skipped", "reason", "webhook disabled")
			return nil
		case !verified:
			// Only addresses that answered their verification challenge receive events.
			log.Info("automation webhook skipped", "reason", "webhook not verified")
			return nil
		}
		// The ticket row stays as read until the delivery is stored: the payload and the private team
		// it is scoped to come from the same state of the ticket.
		var locked bool
		err = tx.QueryRow(ctx, `SELECT true FROM tickets WHERE workspace_id = $1 AND id = $2 FOR SHARE`, a.WorkspaceID, a.TicketID).Scan(&locked)
		if db.IsNotFound(err) {
			log.Info("automation webhook skipped", "reason", "ticket not found")
			return nil
		}
		if err != nil {
			return err
		}
		t, err := domain.LoadTicket(ctx, tx, a.WorkspaceID, a.TicketID)
		if db.IsNotFound(err) {
			log.Info("automation webhook skipped", "reason", "ticket not found")
			return nil
		}
		if err != nil {
			return err
		}
		// A private team's ticket goes only to a webhook granted that team (contracts/teams.md "Visibility").
		team, err := events.PrivateTeam(ctx, tx, a.WorkspaceID, a.TicketID)
		if err != nil {
			return err
		}
		if !webhookSeesTeam(teams, team) {
			log.Info("automation webhook skipped", "reason", "private team not granted")
			return nil
		}
		data, err := json.Marshal(map[string]any{
			"automation": map[string]any{"id": a.AutomationID, "name": a.AutomationName},
			"trigger":    a.Trigger,
			"ticket":     t,
			"message_id": a.MessageID,
		})
		if err != nil {
			return err
		}
		pl := webhookPayload{ID: eventID, Seq: 0, WorkspaceID: a.WorkspaceID, Type: automationWebhookEvent,
			Visibility: events.VisibilityAgents, Data: data, OccurredAt: time.Now().UTC()}
		_, err = w.s.createDelivery(ctx, tx, a.WorkspaceID, a.WebhookID, pl, team)
		return err
	})
}
