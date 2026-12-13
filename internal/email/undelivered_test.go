package email

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/crypto"
	"github.com/useopendesk/opendesk/internal/domain"
	"github.com/useopendesk/opendesk/internal/ids"
)

// agent adds a member with the agent role to the world's workspace.
func (w *world) agent(name string) uuid.UUID {
	w.t.Helper()
	uid := ids.New()
	mustExec(w.t, w.d, `INSERT INTO users (id, email, name) VALUES ($1, $2, $3)`, uid, strings.ToLower(name)+"-"+crypto.RandomString(6)+"@acme.test", name)
	mustExec(w.t, w.d, `INSERT INTO members (workspace_id, user_id, role) VALUES ($1, $2, 'agent')`, w.wid, uid)
	return uid
}

type undeliveredNote struct {
	User   uuid.UUID
	Ticket uuid.UUID
	Data   map[string]any
}

// undeliveredNotes lists the workspace's reply_not_delivered notifications, oldest first.
func (w *world) undeliveredNotes() []undeliveredNote {
	w.t.Helper()
	rows, err := w.d.DB.Pool.Query(w.ctx, `SELECT user_id, ticket_id, data FROM notifications
		WHERE workspace_id = $1 AND type = 'reply_not_delivered' ORDER BY created_at, user_id`, w.wid)
	if err != nil {
		w.t.Fatal(err)
	}
	defer rows.Close()
	var out []undeliveredNote
	for rows.Next() {
		var n undeliveredNote
		var raw []byte
		if err := rows.Scan(&n.User, &n.Ticket, &raw); err != nil {
			w.t.Fatal(err)
		}
		if err := json.Unmarshal(raw, &n.Data); err != nil {
			w.t.Fatal(err)
		}
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		w.t.Fatal(err)
	}
	return out
}

// reopenedUndelivered counts the ticket's status_changed lines a reply that did not reach
// the customer wrote.
func (w *world) reopenedUndelivered(tid uuid.UUID) int {
	return w.count(`SELECT count(*) FROM activities WHERE workspace_id = $1 AND ticket_id = $2 AND type = 'status_changed'
		AND actor_type = 'system' AND data->>'reason' = 'reply_not_delivered' AND data->>'to' = 'open'`, w.wid, tid)
}

func (w *world) setStatus(tid uuid.UUID, status string) {
	w.t.Helper()
	mustExec(w.t, w.d, `UPDATE tickets SET status = $2, solved_at = CASE WHEN $2 IN ('solved', 'closed') THEN now() END WHERE id = $1`, tid, status)
}

// A returned reply on a solved ticket tells the member who wrote it and the assignee, with
// the recipient and the server's reason, and the ticket is open again with its line. The
// same report again changes nothing.
func TestBounceTellsTheTeam(t *testing.T) {
	w := newWorld(t)
	m := w.mailbox(InboundForwarding, OutboundSystem, nil)
	tk, ours := firstTicket(t, w, m, customer())
	bob := w.agent("Bob")
	w.setStatus(tk.ID, domain.StatusSolved)
	mustExec(t, w.d, `UPDATE tickets SET assignee_id = $2 WHERE id = $1`, tk.ID, bob)
	raw := fixture(t, "bounce.eml", "{{OUR}}", ours, "{{ID}}", crypto.RandomString(8))
	w.receive(m, raw)

	var status, detail string
	if err := w.d.DB.Pool.QueryRow(w.ctx, `SELECT delivery_status, delivery_error FROM messages WHERE email_message_id = $1`, ours).
		Scan(&status, &detail); err != nil {
		t.Fatal(err)
	}
	if status != "bounced" {
		t.Fatalf("delivery %s", status)
	}
	if got := w.ticket(tk.ID).Status; got != domain.StatusOpen {
		t.Fatalf("ticket %s, want open", got)
	}
	if w.reopenedUndelivered(tk.ID) != 1 {
		t.Fatal("no status_changed line with reason reply_not_delivered")
	}
	notes := w.undeliveredNotes()
	if len(notes) != 2 {
		t.Fatalf("notes %+v", notes)
	}
	told := map[uuid.UUID]bool{}
	for _, n := range notes {
		told[n.User] = true
		// The reply had no recipients of its own: it went to the ticket's contact.
		if n.Ticket != tk.ID || n.Data["reason"] != detail || tk.Contact == nil || tk.Contact.Email == nil || n.Data["to"] != *tk.Contact.Email || n.Data["message_id"] == "" {
			t.Fatalf("note %+v (detail %q)", n, detail)
		}
	}
	if !told[w.uid] || !told[bob] {
		t.Fatalf("author and assignee not both told: %+v", notes)
	}
	if n := w.count(`SELECT count(*) FROM events WHERE workspace_id = $1 AND type = 'notification.created'
		AND data->'notification'->>'type' = 'reply_not_delivered'`, w.wid); n != 2 {
		t.Fatalf("notification.created events %d", n)
	}

	w.receive(m, strings.Replace(raw, "Message-ID: <bounce", "Message-ID: <again", 1))
	if len(w.undeliveredNotes()) != 2 || w.reopenedUndelivered(tk.ID) != 1 {
		t.Fatal("a second report told the team again")
	}
}

// A bounce on a closed ticket tells the team and leaves the ticket closed; when its author
// is the assignee, they are told once.
func TestBounceOnClosedTicket(t *testing.T) {
	w := newWorld(t)
	m := w.mailbox(InboundForwarding, OutboundSystem, nil)
	tk, ours := firstTicket(t, w, m, customer())
	w.setStatus(tk.ID, domain.StatusClosed)
	mustExec(t, w.d, `UPDATE tickets SET assignee_id = $2 WHERE id = $1`, tk.ID, w.uid)
	w.receive(m, fixture(t, "bounce.eml", "{{OUR}}", ours, "{{ID}}", crypto.RandomString(8)))
	if n := w.undeliveredNotes(); len(n) != 1 || n[0].User != w.uid {
		t.Fatalf("notes %+v", n)
	}
	if got := w.ticket(tk.ID).Status; got != domain.StatusClosed || w.reopenedUndelivered(tk.ID) != 0 {
		t.Fatalf("closed ticket became %s", got)
	}
}

// A reply refused when sent does the same, for a pending ticket too. One deleted before it
// went out, and one Ollie wrote on a ticket nobody has, change nothing; one Ollie wrote on an
// assigned ticket tells the assignee alone.
func TestFailedReplyTellsTheTeam(t *testing.T) {
	w := newWorld(t)
	m := w.mailbox(InboundForwarding, OutboundSystem, nil)
	tk, _ := firstTicket(t, w, m, customer())

	w.setStatus(tk.ID, domain.StatusPending)
	mid := w.agentReply(tk.ID, "Here you go", "")
	if err := w.s.recordDelivery(w.ctx, w.wid, mid, tk.ID, "failed", "The SMTP server refused the message.", "", nil); err != nil {
		t.Fatal(err)
	}
	n := w.undeliveredNotes()
	if len(n) != 1 || n[0].User != w.uid || n[0].Data["reason"] != "The SMTP server refused the message." || n[0].Data["message_id"] != mid.String() {
		t.Fatalf("notes %+v", n)
	}
	if !strings.Contains(n[0].Data["to"].(string), "@") {
		t.Fatalf("no recipient: %+v", n[0])
	}
	if w.ticket(tk.ID).Status != domain.StatusOpen || w.reopenedUndelivered(tk.ID) != 1 {
		t.Fatal("pending ticket not open again")
	}

	w.setStatus(tk.ID, domain.StatusSolved)
	gone := w.agentReply(tk.ID, "Oops", "")
	if err := w.s.recordDelivery(w.ctx, w.wid, gone, tk.ID, "failed", domain.DeletedBeforeSent, "", nil); err != nil {
		t.Fatal(err)
	}
	ai := w.agentReply(tk.ID, "Ollie here", "")
	mustExec(t, w.d, `UPDATE messages SET author_user_id = NULL, author_type = 'system', ai = true WHERE id = $1`, ai)
	if err := w.s.recordDelivery(w.ctx, w.wid, ai, tk.ID, "failed", "Refused.", "", nil); err != nil {
		t.Fatal(err)
	}
	if len(w.undeliveredNotes()) != 1 || w.ticket(tk.ID).Status != domain.StatusSolved {
		t.Fatal("a reply deleted before it went out, or Ollie's on a ticket nobody has, told someone or opened the ticket")
	}

	bob := w.agent("Bob")
	mustExec(t, w.d, `UPDATE tickets SET assignee_id = $2 WHERE id = $1`, tk.ID, bob)
	ai2 := w.agentReply(tk.ID, "Ollie again", "")
	mustExec(t, w.d, `UPDATE messages SET author_user_id = NULL, author_type = 'system', ai = true WHERE id = $1`, ai2)
	if err := w.s.recordDelivery(w.ctx, w.wid, ai2, tk.ID, "failed", "Refused.", "", nil); err != nil {
		t.Fatal(err)
	}
	if n := w.undeliveredNotes(); len(n) != 2 || n[1].User != bob {
		t.Fatalf("assignee not told: %+v", n)
	}
	if w.ticket(tk.ID).Status != domain.StatusOpen || w.reopenedUndelivered(tk.ID) != 2 {
		t.Fatal("assigned ticket not open again")
	}
}
