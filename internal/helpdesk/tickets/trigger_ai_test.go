package tickets_test

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/useopendesk/opendesk/internal/helpdesk/hd"
	"github.com/useopendesk/opendesk/internal/helpdesk/tickets"
	"github.com/useopendesk/opendesk/internal/jobs"
)

// A trigger's model calls are made while it holds no transaction: once a run publishes
// an event, its transaction holds the workspace row, which every other run of the
// workspace waits on while holding a pooled connection of its own.
func TestTriggerModelCallsHoldNoWorkspaceRow(t *testing.T) {
	e, ws := newEnv(t)
	mb := addMailbox(t, e, ws)
	addAutomation(t, e, ws, jobs.TriggerTicketCreated, 0, []map[string]string{}, []map[string]string{{"type": "add_tag", "value": "inbox"}})
	addAutomation(t, e, ws, jobs.TriggerTicketCreated, 1, []map[string]string{}, []map[string]string{{"type": "ai_triage"}})
	addAutomation(t, e, ws, jobs.TriggerTicketUpdated, 0, []map[string]string{{"field": "ai_decide", "op": "gt", "value": "0.5", "question": "Urgent?"}},
		[]map[string]string{{"type": "set_priority", "value": "urgent"}})

	// rowFree reports whether another connection can take the workspace row at once.
	rowFree := func(ctx context.Context) bool {
		err := e.D.DB.Tx(ctx, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `SELECT 1 FROM workspaces WHERE id = $1 FOR NO KEY UPDATE NOWAIT`, ws.ID)
			return err
		})
		return err == nil
	}
	var decided, triaged, written int
	prev := hd.GetAIHooks()
	defer hd.SetAIHooks(prev)
	hd.SetAIHooks(&hd.AIHooks{
		Decide: func(ctx context.Context, wid, tid uuid.UUID, q []string) (map[string]float64, error) {
			decided++
			if !rowFree(ctx) {
				t.Error("ai_decide asked while the workspace row was held")
			}
			return map[string]float64{"Urgent?": 0.9}, nil
		},
		Triage: func(ctx context.Context, wid, tid uuid.UUID) (func(context.Context, pgx.Tx) ([]string, error), error) {
			triaged++
			if !rowFree(ctx) {
				t.Error("ai_triage called the model while the workspace row was held")
			}
			return func(context.Context, pgx.Tx) ([]string, error) {
				written++
				return nil, nil
			}, nil
		},
	})

	tid := customerMail(t, e, ws, mb, "carla@customer.test", "Order", "where is it")
	if err := tickets.RunTrigger(e.Ctx, e.D, jobs.TicketTriggerArgs{WorkspaceID: ws.ID, TicketID: tid, Trigger: jobs.TriggerTicketCreated}); err != nil {
		t.Fatal(err)
	}
	// Each model call is made once; its result is written by every attempt that reaches the
	// action, the last of which commits.
	if decided != 1 || triaged != 1 || written == 0 {
		t.Fatalf("decided %d, triaged %d, written %d times", decided, triaged, written)
	}
	var priority string
	e.Scalar(`SELECT priority FROM tickets WHERE id = $1`, &priority, tid)
	if priority != "urgent" {
		t.Fatalf("priority %q", priority)
	}
}
