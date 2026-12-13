package tickets_test

import (
	"testing"

	"github.com/useopendesk/opendesk/internal/domain"
)

// TestReplyByEmailOnAPIAndPhoneTickets checks that a reply on a ticket that did not start by
// email (API, phone) goes out by email only when it names the address to send from, and is
// recorded as before otherwise, so an integration that logs replies emails nobody.
func TestReplyByEmailOnAPIAndPhoneTickets(t *testing.T) {
	e, ws := newEnv(t)
	mb := addMailbox(t, e, ws)
	var mbEmail string
	e.Scalar(`SELECT email FROM mailboxes WHERE id = $1`, &mbEmail, mb)

	for _, channel := range []string{"api", "phone"} {
		t.Run(channel, func(t *testing.T) {
			customer := "carla-" + channel + "@customer.test"
			tk := createTicket(t, e, ws, map[string]any{"channel": "api", "kind": "note",
				"contact": map[string]any{"email": customer, "name": "Carla"}})
			if channel == "phone" {
				e.Exec(`UPDATE tickets SET channel = 'phone' WHERE id = $1`, tk.ID)
			}
			path := "/v1/tickets/" + tk.ID.String() + "/messages"

			var recorded domain.Message
			e.Do("POST", path, ws.Agent.As(ws), map[string]any{"kind": "reply", "body_html": "<p>Noted</p>"}).Want(t, 201).JSON(t, &recorded)
			if recorded.DeliveryStatus != "none" {
				t.Fatalf("a reply without an address is recorded only, got %q", recorded.DeliveryStatus)
			}

			var sent domain.Message
			e.Do("POST", path, ws.Agent.As(ws), map[string]any{"kind": "reply", "body_html": "<p>Fixed</p>", "mailbox_id": mb.String()}).Want(t, 201).JSON(t, &sent)
			if sent.DeliveryStatus != "pending" || sent.FromEmail != mbEmail || len(sent.To) != 1 || sent.To[0] != customer {
				t.Fatalf("reply with an address: %q from %q to %v", sent.DeliveryStatus, sent.FromEmail, sent.To)
			}
			if n := countRows(t, e, `SELECT count(*) FROM river_job WHERE kind = 'email.send_message' AND args->>'message_id' = $1`, sent.ID.String()); n != 1 {
				t.Fatalf("send jobs: %d", n)
			}
			got := getTicket(t, e, ws, tk.ID)
			if got.Channel != channel || got.MailboxID == nil || *got.MailboxID != mb {
				t.Fatalf("ticket after the reply: channel %q, reply address %v", got.Channel, got.MailboxID)
			}

			var again domain.Message
			e.Do("POST", path, ws.Agent.As(ws), map[string]any{"kind": "reply", "body_html": "<p>Logged</p>"}).Want(t, 201).JSON(t, &again)
			if again.DeliveryStatus != "none" {
				t.Fatalf("a later reply without an address is recorded only, got %q", again.DeliveryStatus)
			}
		})
	}

	// A contact without an address: the reply is recorded as before, not refused.
	t.Run("a contact without an address", func(t *testing.T) {
		tk := createTicket(t, e, ws, map[string]any{"channel": "api", "kind": "note"})
		var recorded domain.Message
		e.Do("POST", "/v1/tickets/"+tk.ID.String()+"/messages", ws.Agent.As(ws),
			map[string]any{"kind": "reply", "body_html": "<p>Fixed</p>", "mailbox_id": mb.String()}).Want(t, 201).JSON(t, &recorded)
		if recorded.DeliveryStatus != "none" || len(recorded.To) != 0 {
			t.Fatalf("a reply to a contact without an address is recorded only, got %q to %v", recorded.DeliveryStatus, recorded.To)
		}
		if n := countRows(t, e, `SELECT count(*) FROM river_job WHERE kind = 'email.send_message' AND args->>'message_id' = $1`, recorded.ID.String()); n != 0 {
			t.Fatalf("send jobs: %d", n)
		}
	})
}
