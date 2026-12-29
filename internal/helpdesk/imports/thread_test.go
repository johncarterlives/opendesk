package imports

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river/rivertype"

	"github.com/useopendesk/opendesk/internal/domain"
	"github.com/useopendesk/opendesk/internal/helpdesk/imports/source"
	"github.com/useopendesk/opendesk/internal/jobs"
)

// threader is the fake source with a Threader: headers by message id, answered in order.
type threader struct {
	*fake
	headers map[string]source.Threading
	// errs are answered by Threading for a message id, once each.
	errs map[string]error
	// asked is every message id Threading was called with, in order.
	asked []string
}

func (f *threader) Threading(_ context.Context, id string) (source.Threading, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, id)
	if err, ok := f.errs[id]; ok {
		delete(f.errs, id)
		return source.Threading{}, err
	}
	if h, ok := f.headers[id]; ok {
		return h, nil
	}
	return source.Threading{}, &source.RemoteError{Status: 404}
}

// withThreader makes the env's source list emails without their headers and read them
// one at a time.
func withThreader(e *env) *threader {
	th := &threader{fake: e.f, errs: map[string]error{}, headers: map[string]source.Threading{
		"101-1": {MessageID: "<q1@customer.test>"},
		"101-2": {MessageID: "<a1@acme.test>", InReplyTo: "<q1@customer.test>", References: []string{"<q1@customer.test>"}},
		// 101-4 has no raw email: it stays without headers.
		"102-1": {MessageID: "<same@customer.test>"},
		"102-2": {MessageID: "<same@customer.test>", InReplyTo: "<earlier@customer.test>"},
	}}
	e.s.Factories[Zendesk] = func(c source.Credentials, o source.Options) (source.Source, error) {
		if _, err := e.f.factory(c, o); err != nil {
			return nil, err
		}
		return th, nil
	}
	return th
}

type threadingRow struct {
	ID, InReplyTo string
	Refs          []string
}

func (e *env) threading(t *testing.T, external string) threadingRow {
	t.Helper()
	var r threadingRow
	var id *string
	if err := e.D.DB.Pool.QueryRow(e.Ctx, `SELECT m.email_message_id, m.in_reply_to, m."references" FROM import_records r
		JOIN messages m ON m.id = r.local_id WHERE r.workspace_id = $1 AND r.kind = 'message' AND r.external_id = $2`,
		e.ws.ID, external).Scan(&id, &r.InReplyTo, &r.Refs); err != nil {
		t.Fatalf("%s: %v", external, err)
	}
	if id != nil {
		r.ID = *id
	}
	return r
}

func TestThreadingPhase(t *testing.T) {
	e := newEnv(t)
	th := withThreader(e)
	x := e.start(t, e.zendeskBody())
	done := e.drive(t, x.ID)
	if done.Status != StatusCompleted || done.Phase != PhaseDone {
		t.Fatalf("status %s phase %s %s", done.Status, done.Phase, done.LastError)
	}
	// The email replies, newest first; not the note (101-3) or the chat (104-1).
	if want := []string{"102-2", "102-1", "101-4", "101-2", "101-1"}; !slices.Equal(th.asked, want) {
		t.Errorf("asked %v, want %v", th.asked, want)
	}
	if done.Counts.Threaded != 5 || done.Counts.ThreadTotal != 5 || done.Counts.Failed != 0 {
		t.Errorf("counts %+v", done.Counts)
	}
	if r := e.threading(t, "101-2"); r.ID != "<a1@acme.test>" || r.InReplyTo != "<q1@customer.test>" || !slices.Equal(r.Refs, []string{"<q1@customer.test>"}) {
		t.Errorf("101-2 %+v", r)
	}
	if r := e.threading(t, "101-1"); r.ID != "<q1@customer.test>" {
		t.Errorf("101-1 %+v", r)
	}
	if r := e.threading(t, "101-4"); r.ID != "" || r.InReplyTo != "" {
		t.Errorf("101-4 without a raw email %+v", r)
	}
	// Read first, 102-2 keeps the Message-ID the two share; 102-1 gets only its other headers.
	if r := e.threading(t, "102-2"); r.ID != "<same@customer.test>" || r.InReplyTo != "<earlier@customer.test>" {
		t.Errorf("102-2 %+v", r)
	}
	if r := e.threading(t, "102-1"); r.ID != "" {
		t.Errorf("102-1 took a Message-ID already held %+v", r)
	}
	if n := e.count(t, `SELECT count(*) FROM import_records WHERE workspace_id = $1 AND kind = 'message' AND threaded_at IS NOT NULL`, e.ws.ID); n != 5 {
		t.Errorf("emails marked read %d", n)
	}

	// A sync reads only what is new: every email above was read once.
	th.asked = nil
	e.Do("POST", "/v1/imports/"+x.ID.String()+"/sync", e.admin, nil).Want(t, 200)
	if again := e.drive(t, x.ID); again.Status != StatusCompleted || len(th.asked) != 0 {
		t.Errorf("sync %s asked %v", again.Status, th.asked)
	}
}

// A rate limit in the threading phase waits, then goes on from the email it stopped at.
func TestThreadingPhaseWaitsOutRateLimit(t *testing.T) {
	e := newEnv(t)
	th := withThreader(e)
	th.errs["101-2"] = &source.RateLimited{RetryAfter: time.Minute}
	x := e.start(t, e.zendeskBody())
	raws := e.popJobs(t, jobs.ImportRunArgs{}.Kind(), x.ID)
	if len(raws) != 1 {
		t.Fatalf("queued %d", len(raws))
	}
	var a jobs.ImportRunArgs
	_ = json.Unmarshal(raws[0], &a)
	var snooze *rivertype.JobSnoozeError
	if err := work(t, func() error { return e.s.run(e.Ctx, a) }); !errors.As(err, &snooze) || snooze.Duration < 50*time.Second {
		t.Fatalf("rate limit: %v", err)
	}
	waiting := e.load(t, x.ID)
	if waiting.Status != StatusRunning || waiting.Phase != PhaseThreading || waiting.WaitingUntil == nil {
		t.Fatalf("waiting %s %s %v", waiting.Status, waiting.Phase, waiting.WaitingUntil)
	}
	// The three read before the limit are saved.
	if waiting.Counts.Threaded != 3 || waiting.Counts.ThreadTotal != 5 || e.threading(t, "102-2").ID != "<same@customer.test>" {
		t.Fatalf("before the limit %+v", waiting.Counts)
	}
	e.Exec(`UPDATE imports SET waiting_until = NULL WHERE id = $1`, x.ID)
	if err := work(t, func() error { return e.s.run(e.Ctx, a) }); err != nil {
		t.Fatal(err)
	}
	done := e.load(t, x.ID)
	if done.Status != StatusCompleted || done.Counts.Threaded != 5 || e.threading(t, "101-1").ID != "<q1@customer.test>" {
		t.Fatalf("done %s %+v", done.Status, done.Counts)
	}
	if want := []string{"102-2", "102-1", "101-4", "101-2", "101-2", "101-1"}; !slices.Equal(th.asked, want) {
		t.Errorf("asked %v, want %v", th.asked, want)
	}
}

// A source that lists emails with their headers has no threading phase to run.
func TestNoThreadingWithoutThreader(t *testing.T) {
	e := newEnv(t)
	x := e.start(t, e.zendeskBody())
	done := e.drive(t, x.ID)
	if done.Status != StatusCompleted || done.Counts.Threaded != 0 || done.Counts.ThreadTotal != 0 {
		t.Fatalf("done %s %+v", done.Status, done.Counts)
	}
}

// A sync's new ticket whose email the workspace already received on its own joins that
// ticket: one ticket, the email once, the source's later messages added to it.
func TestSyncJoinsReceivedEmail(t *testing.T) {
	e := newEnv(t)
	th := withThreader(e)
	x := e.start(t, e.zendeskBody())
	if first := e.drive(t, x.ID); first.Status != StatusCompleted {
		t.Fatalf("first run %s %s", first.Status, first.LastError)
	}
	var live domain.Ticket
	if err := e.D.DB.Tx(e.Ctx, func(tx pgx.Tx) error {
		var err error
		live, err = domain.CreateTicket(e.Ctx, tx, domain.NewTicket{WorkspaceID: e.ws.ID, Subject: "Room booking", Channel: "email"})
		if err != nil {
			return err
		}
		id := "<booking@customer.test>"
		_, err = domain.AddMessage(e.Ctx, tx, e.D.Jobs, domain.NewMessage{WorkspaceID: e.ws.ID, TicketID: live.ID, Kind: "reply",
			Direction: "inbound", AuthorType: "contact", BodyHTML: "<p>Can I book the room?</p>", BodyText: "Can I book the room?",
			FromEmail: "eve@customer.test", EmailMessageID: &id, Trigger: "none"})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	tickets := e.count(t, `SELECT count(*) FROM tickets WHERE workspace_id = $1`, e.ws.ID)

	now := time.Now().UTC().Truncate(time.Second)
	eve := source.Person{ID: "u7", Email: "eve@customer.test", Name: "Eve"}
	e.f.mu.Lock()
	e.f.tickets = append(e.f.tickets, source.Ticket{ID: "106", Ref: "#106", Subject: "Room booking", Status: "open", Channel: "email",
		Requester: &eve, CreatedAt: now.Add(-time.Hour), UpdatedAt: now, Loaded: true,
		Messages: []source.Message{
			{ID: "106-1", Author: eve, Text: "Can I book the room?", CreatedAt: now.Add(-time.Hour)},
			{ID: "106-2", Agent: true, AuthorID: "a1", Author: source.Person{Email: e.ws.Agent.Email}, Text: "Yes, it's yours", CreatedAt: now.Add(-time.Minute)},
		}})
	th.headers["106-1"] = source.Threading{MessageID: "<booking@customer.test>"}
	th.headers["106-2"] = source.Threading{MessageID: "<yes@acme.test>", InReplyTo: "<booking@customer.test>"}
	e.f.mu.Unlock()

	e.Do("POST", "/v1/imports/"+x.ID.String()+"/sync", e.admin, nil).Want(t, 200)
	if after := e.drive(t, x.ID); after.Status != StatusCompleted {
		t.Fatalf("sync %s %s", after.Status, after.LastError)
	}
	if n := e.count(t, `SELECT count(*) FROM tickets WHERE workspace_id = $1`, e.ws.ID); n != tickets {
		t.Errorf("tickets %d, want %d: the received email became a second ticket", n, tickets)
	}
	if n := e.count(t, `SELECT count(*) FROM messages WHERE ticket_id = $1`, live.ID); n != 2 {
		t.Errorf("received ticket has %d messages, want the email once and the reply", n)
	}
	if n := e.count(t, `SELECT count(*) FROM messages WHERE ticket_id = $1 AND email_message_id = '<yes@acme.test>'`, live.ID); n != 1 {
		t.Errorf("the source's reply on the received ticket %d", n)
	}
	var created bool
	var local uuid.UUID
	e.Scalar(`SELECT local_id FROM import_records WHERE workspace_id = $1 AND kind = 'ticket' AND external_id = '106'`, &local, e.ws.ID)
	e.Scalar(`SELECT created FROM import_records WHERE workspace_id = $1 AND kind = 'ticket' AND external_id = '106'`, &created, e.ws.ID)
	if local != live.ID || created {
		t.Errorf("record for 106: %s created %v, want the received ticket %s, not created", local, created, live.ID)
	}

	// A later sync finds 106 by its record: still one ticket.
	e.f.mu.Lock()
	e.f.tickets[len(e.f.tickets)-1].UpdatedAt = now.Add(time.Minute)
	e.f.mu.Unlock()
	e.Do("POST", "/v1/imports/"+x.ID.String()+"/sync", e.admin, nil).Want(t, 200)
	e.drive(t, x.ID)
	if n := e.count(t, `SELECT count(*) FROM tickets WHERE workspace_id = $1`, e.ws.ID); n != tickets {
		t.Errorf("tickets after a second sync %d, want %d", n, tickets)
	}
}

// A received email closed here (an automation, a teammate) stays closed when a sync joins
// the source's copy, which is still open only because nobody worked it there.
func TestSyncKeepsReceivedTicketStatus(t *testing.T) {
	e := newEnv(t)
	th := withThreader(e)
	x := e.start(t, e.zendeskBody())
	if first := e.drive(t, x.ID); first.Status != StatusCompleted {
		t.Fatalf("first run %s %s", first.Status, first.LastError)
	}
	var live domain.Ticket
	if err := e.D.DB.Tx(e.Ctx, func(tx pgx.Tx) error {
		var err error
		live, err = domain.CreateTicket(e.Ctx, tx, domain.NewTicket{WorkspaceID: e.ws.ID, Subject: "Your monthly spending summary", Channel: "email"})
		if err != nil {
			return err
		}
		id := "<summary@shop.test>"
		if _, err = domain.AddMessage(e.Ctx, tx, e.D.Jobs, domain.NewMessage{WorkspaceID: e.ws.ID, TicketID: live.ID, Kind: "reply",
			Direction: "inbound", AuthorType: "contact", BodyHTML: "<p>Here is what you spent</p>", BodyText: "Here is what you spent",
			FromEmail: "no-reply@shop.test", EmailMessageID: &id, Trigger: "none"}); err != nil {
			return err
		}
		_, err = tx.Exec(e.Ctx, `UPDATE tickets SET status = 'closed', closed_at = now(), solved_at = now() WHERE id = $1`, live.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC().Truncate(time.Second)
	shop := source.Person{ID: "u8", Email: "no-reply@shop.test", Name: "Shop"}
	e.f.mu.Lock()
	e.f.tickets = append(e.f.tickets, source.Ticket{ID: "107", Ref: "#107", Subject: "Your monthly spending summary", Status: "open", Channel: "email",
		Requester: &shop, CreatedAt: now.Add(-time.Hour), UpdatedAt: now, Loaded: true,
		Messages: []source.Message{{ID: "107-1", Author: shop, Text: "Here is what you spent", CreatedAt: now.Add(-time.Hour)}}})
	th.headers["107-1"] = source.Threading{MessageID: "<summary@shop.test>"}
	e.f.mu.Unlock()

	status := func() string {
		var s string
		e.Scalar(`SELECT status FROM tickets WHERE id = $1`, &s, live.ID)
		return s
	}
	e.Do("POST", "/v1/imports/"+x.ID.String()+"/sync", e.admin, nil).Want(t, 200)
	if after := e.drive(t, x.ID); after.Status != StatusCompleted {
		t.Fatalf("sync %s %s", after.Status, after.LastError)
	}
	var local uuid.UUID
	e.Scalar(`SELECT local_id FROM import_records WHERE workspace_id = $1 AND kind = 'ticket' AND external_id = '107'`, &local, e.ws.ID)
	if local != live.ID {
		t.Fatalf("record for 107 points at %s, want the received ticket %s", local, live.ID)
	}
	if s := status(); s != domain.StatusClosed {
		t.Errorf("received ticket %s after the sync joined it, want closed", s)
	}

	// A later sync of the same source ticket still leaves the status alone.
	e.f.mu.Lock()
	e.f.tickets[len(e.f.tickets)-1].UpdatedAt = now.Add(time.Minute)
	e.f.mu.Unlock()
	e.Do("POST", "/v1/imports/"+x.ID.String()+"/sync", e.admin, nil).Want(t, 200)
	e.drive(t, x.ID)
	if s := status(); s != domain.StatusClosed {
		t.Errorf("received ticket %s after a second sync, want closed", s)
	}
}

// A source message with no Message-ID to match on (Front lists emails without headers)
// that is an email the ticket already received, same sender and text within seconds,
// is that email: the ticket shows it once. A different message still comes over.
func TestSyncSkipsReceivedEmailWithoutMessageID(t *testing.T) {
	e := newEnv(t)
	x := e.start(t, e.zendeskBody())
	if first := e.drive(t, x.ID); first.Status != StatusCompleted {
		t.Fatalf("first run %s %s", first.Status, first.LastError)
	}
	t101 := e.ticketByRef(t, "101")
	e.f.mu.Lock()
	bob := *e.f.tickets[0].Requester
	e.f.mu.Unlock()

	// The live email lands a fraction of a second after the source's whole-second time.
	sent := time.Now().UTC().Truncate(time.Second).Add(-time.Minute)
	if err := e.D.DB.Tx(e.Ctx, func(tx pgx.Tx) error {
		id := "<thanks@customer.test>"
		_, err := domain.AddMessage(e.Ctx, tx, e.D.Jobs, domain.NewMessage{WorkspaceID: e.ws.ID, TicketID: t101, Kind: "reply",
			Direction: "inbound", AuthorType: "contact", BodyHTML: "<p>See you Tuesday!</p>", BodyText: "See you Tuesday!",
			FromEmail: bob.Email, EmailMessageID: &id, Trigger: "none", CreatedAt: sent.Add(788 * time.Millisecond)})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	before := e.count(t, `SELECT count(*) FROM messages WHERE ticket_id = $1`, t101)

	e.f.mu.Lock()
	tk := &e.f.tickets[0]
	tk.UpdatedAt = time.Now().UTC()
	tk.Messages = append(tk.Messages,
		source.Message{ID: "101-5", Author: bob, Text: "See you Tuesday!", CreatedAt: sent},
		source.Message{ID: "101-6", Author: bob, Text: "One more thing", CreatedAt: sent.Add(2 * time.Second)})
	e.f.mu.Unlock()
	e.Do("POST", "/v1/imports/"+x.ID.String()+"/sync", e.admin, nil).Want(t, 200)
	if after := e.drive(t, x.ID); after.Status != StatusCompleted {
		t.Fatalf("sync %s %s", after.Status, after.LastError)
	}

	if n := e.count(t, `SELECT count(*) FROM messages WHERE ticket_id = $1 AND body_text = 'See you Tuesday!'`, t101); n != 1 {
		t.Errorf("the received email shows %d times, want once", n)
	}
	if n := e.count(t, `SELECT count(*) FROM messages WHERE ticket_id = $1`, t101); n != before+1 {
		t.Errorf("ticket has %d messages, want %d: the received email once plus the new message", n, before+1)
	}
}

// receive is an email the workspace received itself, on a ticket of its own in team.
func (e *env) receive(t *testing.T, from, messageID, text string, team *uuid.UUID) uuid.UUID {
	t.Helper()
	var live domain.Ticket
	if err := e.D.DB.Tx(e.Ctx, func(tx pgx.Tx) error {
		var err error
		if live, err = domain.CreateTicket(e.Ctx, tx, domain.NewTicket{WorkspaceID: e.ws.ID, Subject: text, Channel: "email", TeamID: team}); err != nil {
			return err
		}
		_, err = domain.AddMessage(e.Ctx, tx, e.D.Jobs, domain.NewMessage{WorkspaceID: e.ws.ID, TicketID: live.ID, Kind: "reply",
			Direction: "inbound", AuthorType: "contact", BodyHTML: "<p>" + text + "</p>", BodyText: text, FromEmail: from, EmailMessageID: &messageID, Trigger: "none"})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return live.ID
}

// sourceTicket adds an email ticket with one message to the source, updated just now.
func (e *env) sourceTicket(id, from, text string, change func(*source.Ticket)) {
	now := time.Now().UTC().Truncate(time.Second)
	who := source.Person{ID: "u-" + from, Email: from}
	tk := source.Ticket{ID: id, Ref: "#" + id, Subject: text, Status: "open", Channel: "email", Requester: &who, CreatedAt: now.Add(-time.Hour), UpdatedAt: now, Loaded: true,
		Messages: []source.Message{{ID: id + "-1", Author: who, Text: text, CreatedAt: now.Add(-time.Hour)}}}
	if change != nil {
		change(&tk)
	}
	e.f.mu.Lock()
	defer e.f.mu.Unlock()
	e.f.tickets = append(e.f.tickets, tk)
}

func (e *env) sync(t *testing.T, id uuid.UUID) {
	t.Helper()
	e.Do("POST", "/v1/imports/"+id.String()+"/sync", e.admin, nil).Want(t, 200)
	if after := e.drive(t, id); after.Status != StatusCompleted || after.Counts.Failed != 0 {
		t.Fatalf("sync %s %s %+v", after.Status, after.LastError, after.Counts)
	}
}

func (e *env) localTicket(external string) uuid.UUID {
	var id uuid.UUID
	e.Scalar(`SELECT local_id FROM import_records WHERE workspace_id = $1 AND kind = 'ticket' AND external_id = $2`, &id, e.ws.ID, external)
	return id
}

// Only the same email joins: from the same sender, received in the ticket's own
// conversation, where whoever sees that ticket may see the source's.
func TestSyncJoinsOnlyTheSameConversation(t *testing.T) {
	e := newEnv(t)
	th := withThreader(e)
	x := e.start(t, e.zendeskBody())
	if first := e.drive(t, x.ID); first.Status != StatusCompleted {
		t.Fatalf("first run %s %s", first.Status, first.LastError)
	}
	// The source's group g1 is a private team here.
	e.Exec(`UPDATE teams SET private = true WHERE id = $1`, e.team)
	grouped := func(tk *source.Ticket) { tk.GroupID = "g1" }

	joins, apart := map[string]uuid.UUID{}, map[string]uuid.UUID{}
	pair := func(set map[string]uuid.UUID, id, localFrom, sourceFrom string, team *uuid.UUID, change func(*source.Ticket)) uuid.UUID {
		mid := "<" + id + "@customer.test>"
		set[id] = e.receive(t, localFrom, mid, "Question "+id, team)
		e.sourceTicket(id, sourceFrom, "Question "+id, change)
		th.headers[id+"-1"] = source.Threading{MessageID: mid}
		return set[id]
	}
	pair(joins, "201", "eve@customer.test", "Eve@Customer.test", nil, nil)
	pair(joins, "202", "eve@customer.test", "eve@customer.test", &e.team, grouped)
	pair(joins, "203", "eve@customer.test", "eve@customer.test", &e.team, nil)
	// Another sender's email with the same Message-ID is not the same email.
	pair(apart, "211", "eve@customer.test", "mallory@other.test", nil, nil)
	// A private team's conversation stays out of a ticket everyone sees.
	pair(apart, "212", "eve@customer.test", "eve@customer.test", nil, grouped)
	spam := pair(apart, "213", "eve@customer.test", "eve@customer.test", nil, nil)
	e.Exec(`UPDATE tickets SET spam = true WHERE id = $1`, spam)
	// A partner's answer in a side conversation is not the customer's conversation.
	side := pair(apart, "214", "partner@other.test", "partner@other.test", nil, nil)
	thread := uuid.New()
	e.Exec(`INSERT INTO ticket_threads (id, workspace_id, ticket_id, subject) VALUES ($1, $2, $3, 'Parts')`, thread, e.ws.ID, side)
	e.Exec(`UPDATE messages SET kind = 'note', thread_id = $2 WHERE ticket_id = $1`, side, thread)

	e.sync(t, x.ID)
	for id, live := range joins {
		if got := e.localTicket(id); got != live {
			t.Errorf("source ticket %s became %s, want it to join %s", id, got, live)
		}
		if n := e.count(t, `SELECT count(*) FROM messages WHERE ticket_id = $1`, live); n != 1 {
			t.Errorf("ticket of %s has %d messages, want the email once", id, n)
		}
	}
	for id, live := range apart {
		if got := e.localTicket(id); got == live {
			t.Errorf("source ticket %s joined a ticket that is another conversation", id)
		}
		if n := e.count(t, `SELECT count(*) FROM messages WHERE ticket_id = $1`, live); n != 1 {
			t.Errorf("received ticket of %s has %d messages, want its own alone", id, n)
		}
	}
	if n := e.count(t, `SELECT count(*) FROM tickets WHERE id = $1 AND team_id = $2`, e.localTicket("212"), e.team); n != 1 {
		t.Error("the private team's conversation is not in its team")
	}
}

// What was decided on a received ticket here stays: its assignee, and that it is open when
// the source trashes its own copy.
func TestSyncLeavesReceivedTicketToTheTeam(t *testing.T) {
	e := newEnv(t)
	th := withThreader(e)
	x := e.start(t, e.zendeskBody())
	if first := e.drive(t, x.ID); first.Status != StatusCompleted {
		t.Fatalf("first run %s %s", first.Status, first.LastError)
	}
	live := e.receive(t, "eve@customer.test", "<301@customer.test>", "Question", nil)
	e.Exec(`UPDATE tickets SET assignee_id = $2 WHERE id = $1`, live, e.ws.Admin.ID)
	e.sourceTicket("301", "eve@customer.test", "Question", func(tk *source.Ticket) { tk.AssigneeID = "a1" })
	th.headers["301-1"] = source.Threading{MessageID: "<301@customer.test>"}
	e.sync(t, x.ID)
	if got := e.localTicket("301"); got != live {
		t.Fatalf("301 became %s, want %s", got, live)
	}
	e.f.mu.Lock()
	tk := &e.f.tickets[len(e.f.tickets)-1]
	tk.Skip, tk.UpdatedAt = true, time.Now().UTC().Add(time.Minute)
	e.f.mu.Unlock()
	e.sync(t, x.ID)
	if n := e.count(t, `SELECT count(*) FROM tickets WHERE id = $1 AND status = 'open' AND assignee_id = $2`, live, e.ws.Admin.ID); n != 1 {
		t.Error("the source changed the status or assignee of a ticket the workspace received")
	}
}

// Rows of the source that repeat a Message-ID are messages of their own.
func TestImportKeepsRowsRepeatingAMessageID(t *testing.T) {
	e := newEnv(t)
	e.sourceTicket("401", "eve@customer.test", "First", func(tk *source.Ticket) {
		first := tk.Messages[0]
		first.MessageID = "<401@customer.test>"
		second := first
		second.ID, second.Text, second.CreatedAt = "401-2", "Second", first.CreatedAt.Add(time.Minute)
		tk.Messages = []source.Message{first, second}
	})
	x := e.start(t, e.zendeskBody())
	if done := e.drive(t, x.ID); done.Status != StatusCompleted {
		t.Fatalf("run %s %s", done.Status, done.LastError)
	}
	if n := e.count(t, `SELECT count(*) FROM messages WHERE ticket_id = $1`, e.localTicket("401")); n != 2 {
		t.Errorf("%d messages, want both rows", n)
	}
}

// Undo keeps a ticket that holds an email the workspace received itself, though the source
// listed that email too.
func TestUndoKeepsReceivedEmail(t *testing.T) {
	e := newEnv(t)
	x := e.start(t, e.zendeskBody())
	if first := e.drive(t, x.ID); first.Status != StatusCompleted {
		t.Fatalf("first run %s %s", first.Status, first.LastError)
	}
	t101 := e.ticketByRef(t, "101")
	e.f.mu.Lock()
	bob := *e.f.tickets[0].Requester
	e.f.mu.Unlock()
	sent := time.Now().UTC().Truncate(time.Second).Add(-time.Minute)
	if err := e.D.DB.Tx(e.Ctx, func(tx pgx.Tx) error {
		id := "<live@customer.test>"
		_, err := domain.AddMessage(e.Ctx, tx, e.D.Jobs, domain.NewMessage{WorkspaceID: e.ws.ID, TicketID: t101, Kind: "reply", Direction: "inbound",
			AuthorType: "contact", BodyHTML: "<p>Live</p>", BodyText: "Live", FromEmail: bob.Email, EmailMessageID: &id, Trigger: "none", CreatedAt: sent})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	e.f.mu.Lock()
	e.f.tickets[0].UpdatedAt = time.Now().UTC()
	e.f.tickets[0].Messages = append(e.f.tickets[0].Messages, source.Message{ID: "101-9", Author: bob, Text: "Live", CreatedAt: sent})
	e.f.mu.Unlock()
	e.sync(t, x.ID)
	if n := e.count(t, `SELECT count(*) FROM messages WHERE ticket_id = $1 AND body_text = 'Live'`, t101); n != 1 {
		t.Fatalf("the received email shows %d times, want once", n)
	}
	e.Do("POST", "/v1/imports/"+x.ID.String()+"/undo", e.admin, nil).Want(t, 200)
	if done := e.driveUndo(t, x.ID); done.Status != StatusUndone {
		t.Fatalf("undo %s", done.Status)
	}
	if n := e.count(t, `SELECT count(*) FROM messages WHERE ticket_id = $1 AND body_text = 'Live'`, t101); n != 1 {
		t.Error("undo removed an email the workspace received itself")
	}
}
