package collab

import (
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/httpx"
)

// Assigned to me with open=true lists what its badge counts, and assignee= narrows any list
// to one member's conversations or to nobody's (contracts/collab.md "Assigned work", GH#890).
func TestAPIAssignedOpenWork(t *testing.T) {
	w := newWorld(t)
	handled := w.account(w.agent, ProviderGoogle, VisibilityShared, Audience{Everyone: true})
	mustExec(t, w.d, `UPDATE collab_accounts SET handling_enabled = true WHERE id = $1`, handled.ID)
	plain := w.account(w.agent, ProviderGoogle, VisibilityShared, Audience{Everyone: true})
	bea := w.api(w.agent2)

	assign := func(tid uuid.UUID, users ...uuid.UUID) {
		t.Helper()
		if st := doJSON(t, "PUT", bea.URL+"/v1/collab/threads/"+tid.String()+"/assignees", map[string]any{"user_ids": users}, nil); st != 200 {
			t.Fatalf("assign: %d", st)
		}
	}
	act := func(tid uuid.UUID, body map[string]any) {
		t.Helper()
		body["thread_ids"] = []uuid.UUID{tid}
		if st := doJSON(t, "POST", bea.URL+"/v1/collab/threads/actions", body, nil); st != 200 {
			t.Fatalf("%v: %d", body["action"], st)
		}
	}
	// On the account that tracks handling: one of Bea's in each state, one of Adam's, one of nobody's.
	seed := func(subject, action string, users ...uuid.UUID) uuid.UUID {
		t.Helper()
		tid, _ := w.seedThread(handled, subject, w.folder(handled, RoleInbox))
		assign(tid, users...)
		body := map[string]any{"action": action}
		if action == ActionSnooze {
			body["until"] = time.Now().Add(24 * time.Hour).UTC()
		}
		act(tid, body)
		return tid
	}
	me, adam := w.agent2.UserID, w.agent.UserID
	open := seed("Open", ActionNeedsAction, me)
	done := seed("Done", ActionDone, me)
	snoozed := seed("Snoozed", ActionSnooze, me)
	adams := seed("Adam's", ActionNeedsAction, adam)
	nobodys := seed("Nobody's", ActionNeedsAction)
	// Without handling, open is what is still in the inbox.
	inInbox, _ := w.seedThread(plain, "In the inbox", w.folder(plain, RoleInbox))
	archived, _ := w.seedThread(plain, "Archived", w.folder(plain, RoleArchive))
	assign(inInbox, me)
	assign(archived, me)

	list := func(q string, want ...uuid.UUID) {
		t.Helper()
		var page httpx.Page[MailThread]
		if st := doJSON(t, "GET", bea.URL+"/v1/collab/threads?"+q, nil, &page); st != 200 {
			t.Fatalf("%s: %d", q, st)
		}
		got := []uuid.UUID{}
		for _, x := range page.Data {
			got = append(got, x.ID)
		}
		if len(got) != len(want) || slices.ContainsFunc(want, func(id uuid.UUID) bool { return !slices.Contains(got, id) }) {
			t.Errorf("%s: %d conversations %v, want %d %v", q, len(got), got, len(want), want)
		}
	}
	list("box=assigned", open, done, snoozed, inInbox, archived)
	list("box=assigned&open=true", open, inInbox)
	list("box=assigned&open=true&account_id="+handled.ID.String(), open)

	var c CollabCounts
	if st := doJSON(t, "GET", bea.URL+"/v1/collab/counts", nil, &c); st != 200 || c.Boxes.Assigned != 2 || c.Assigned[handled.ID] != 1 || c.Assigned[plain.ID] != 1 {
		t.Errorf("counts: %d boxes.assigned %d by account %v, want 2, one in each", st, c.Boxes.Assigned, c.Assigned)
	}

	list("box=needs_action", open, adams, nobodys)
	list("box=needs_action&assignee=me", open)
	list("box=needs_action&assignee="+adam.String(), adams)
	list("box=needs_action&assignee=none", nobodys)
	list("box=snoozed&assignee=me", snoozed)
	list("box=snoozed&assignee=none")
	if st := doJSON(t, "GET", bea.URL+"/v1/collab/threads?box=needs_action&assignee=nope", nil, nil); st != 404 {
		t.Errorf("assignee that is no id: %d, want 404", st)
	}
}
