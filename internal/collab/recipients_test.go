package collab

import (
	"net/url"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/ids"
)

// Recipient suggestions (contracts/collab.md "Recipient suggestions"): the people on the
// conversations in Sent the caller sees.

// withPeople sets a seeded conversation's people the way a sync does, dated at.
func (w *world) withPeople(tid uuid.UUID, at time.Time, people ...Address) {
	w.t.Helper()
	addrs := []string{}
	for _, p := range people {
		addrs = append(addrs, p.Email)
	}
	mustExec(w.t, w.d, `UPDATE collab_threads SET participants = $2, addresses = $3, last_message_at = $4 WHERE id = $1`,
		tid, people, addrs, at)
}

func suggestedOf(t *testing.T, srvURL, q string) (int, []string, []MailRecipient) {
	t.Helper()
	var out struct {
		Data []MailRecipient `json:"data"`
	}
	st := doJSON(t, "GET", srvURL+"/v1/collab/recipients?q="+url.QueryEscape(q), nil, &out)
	got := []string{}
	for _, r := range out.Data {
		got = append(got, r.Email)
	}
	return st, got, out.Data
}

func TestRecipientsOnlyWhatTheCallerSent(t *testing.T) {
	w := newWorld(t)
	now := time.Now().UTC().Truncate(time.Second)

	mine := w.account(w.agent, ProviderGoogle, VisibilityPrivate, Audience{})
	me := Address{Name: "Box", Email: mine.Email}
	alias := "sales-" + mine.Email
	mustExec(t, w.d, `INSERT INTO collab_identities (id, workspace_id, account_id, email, source) VALUES ($1, $2, $3, $4, 'manual')`,
		ids.New(), w.wid, mine.ID, alias)

	t1, _ := w.seedThread(mine, "Quote", w.folder(mine, RoleSent))
	w.withPeople(t1, now.Add(-2*time.Hour), me, Address{Name: "Larry Smith", Email: "larry@domain.test"},
		Address{Email: "noreply@lar-service.test"}, Address{Email: alias})
	t2, _ := w.seedThread(mine, "Follow-up", w.folder(mine, RoleInbox), w.folder(mine, RoleSent))
	w.withPeople(t2, now.Add(-30*time.Hour), me, Address{Email: "larry@domain.test"})
	// Mail only received is not someone the account writes to; trash is left out.
	t3, _ := w.seedThread(mine, "Newsletter", w.folder(mine, RoleInbox))
	w.withPeople(t3, now, me, Address{Name: "Laura News", Email: "laura@news.test"})
	t4, _ := w.seedThread(mine, "Old", w.folder(mine, RoleSent), w.folder(mine, RoleTrash))
	w.withPeople(t4, now, me, Address{Email: "lara@trash.test"})

	// Someone else's private account suggests only to its owner; a shared one to its audience.
	theirs := w.account(w.agent2, ProviderGoogle, VisibilityPrivate, Audience{})
	t5, _ := w.seedThread(theirs, "Secret", w.folder(theirs, RoleSent))
	w.withPeople(t5, now, Address{Email: theirs.Email}, Address{Email: "lars@secret.test"})
	team := w.account(w.agent2, ProviderIMAP, VisibilityShared, Audience{Everyone: true})
	t6, _ := w.seedThread(team, "Team", w.folder(team, RoleSent))
	w.withPeople(t6, now.Add(-time.Hour), Address{Email: team.Email}, Address{Name: "Larissa Team", Email: "larissa@team.test"},
		Address{Email: mine.Email})

	srv := w.api(w.agent)
	st, got, list := suggestedOf(t, srv.URL, "Lar")
	if st != 200 || len(got) != 2 || got[0] != "larissa@team.test" || got[1] != "larry@domain.test" {
		t.Fatalf("lar: %d %v, want [larissa@team.test larry@domain.test]", st, got)
	}
	if list[1].Name != "Larry Smith" || list[1].Conversations != 2 || !list[1].LastAt.Equal(now.Add(-2*time.Hour)) {
		t.Fatalf("larry = %+v", list[1])
	}
	// A word of the name, the domain and a word of the address before the @ match too.
	for _, q := range []string{"smi", "domain", "Larry S"} {
		if _, got, _ := suggestedOf(t, srv.URL, q); len(got) != 1 || got[0] != "larry@domain.test" {
			t.Fatalf("%q: %v, want larry", q, got)
		}
	}
	// Another account's address on a shared conversation is a person to write to; the
	// account's own addresses and automated ones are not.
	if _, got, _ := suggestedOf(t, srv.URL, "box-"); len(got) != 1 || got[0] != mine.Email {
		t.Fatalf("box-: %v, want only %s from the shared account", got, mine.Email)
	}
	for _, q := range []string{"sales", "noreply", "lar-service", "l", "%", "a_"} {
		if _, got, _ := suggestedOf(t, srv.URL, q); len(got) != 0 {
			t.Fatalf("%q: %v, want none", q, got)
		}
	}

	if _, got, _ := suggestedOf(t, w.api(w.agent2).URL, "lar"); len(got) != 2 || got[0] != "lars@secret.test" || got[1] != "larissa@team.test" {
		t.Fatalf("owner of the other account: %v", got)
	}
	if st, got, _ := suggestedOf(t, w.api(w.viewer).URL, "lar"); st != 200 || len(got) != 1 || got[0] != "larissa@team.test" {
		t.Fatalf("viewer: %d %v, want only the shared account's", st, got)
	}
}

func TestRecipientsHiddenByTheMemberOnly(t *testing.T) {
	w := newWorld(t)
	now := time.Now().UTC().Truncate(time.Second)
	team := w.account(w.agent2, ProviderIMAP, VisibilityShared, Audience{Everyone: true})
	tid, _ := w.seedThread(team, "Quote", w.folder(team, RoleSent))
	w.withPeople(tid, now, Address{Email: team.Email}, Address{Name: "Larry Typo", Email: "larry@domian.test"},
		Address{Name: "Larry Smith", Email: "larry@domain.test"})

	srv := w.api(w.agent)
	hidden := srv.URL + "/v1/collab/recipients/hidden/"
	if st := doJSON(t, "PUT", hidden+url.PathEscape("Larry@Domian.test"), nil, nil); st != 204 {
		t.Fatalf("hide: %d, want 204", st)
	}
	// Hiding it again changes nothing.
	if st := doJSON(t, "PUT", hidden+url.PathEscape("larry@domian.test"), nil, nil); st != 204 {
		t.Fatalf("hide again: %d, want 204", st)
	}
	if _, got, _ := suggestedOf(t, srv.URL, "larry"); len(got) != 1 || got[0] != "larry@domain.test" {
		t.Fatalf("after hiding: %v, want only larry@domain.test", got)
	}
	// Another member of the same account still gets it.
	if _, got, _ := suggestedOf(t, w.api(w.agent2).URL, "larry"); len(got) != 2 {
		t.Fatalf("other member: %v, want both", got)
	}
	if st := doJSON(t, "DELETE", hidden+url.PathEscape("larry@domian.test"), nil, nil); st != 204 {
		t.Fatalf("unhide: %d, want 204", st)
	}
	if _, got, _ := suggestedOf(t, srv.URL, "larry"); len(got) != 2 {
		t.Fatalf("after unhiding: %v, want both", got)
	}
	if st := doJSON(t, "PUT", hidden+url.PathEscape("not an address"), nil, nil); st != 422 {
		t.Fatalf("bad address: %d, want 422", st)
	}

	// At most maxHiddenRecipients each; one already hidden still answers 204.
	mustExec(t, w.d, `INSERT INTO collab_hidden_recipients (workspace_id, user_id, email)
		SELECT $1, $2, 'x' || g || '@full.test' FROM generate_series(1, $3) g`, w.wid, w.agent.UserID, maxHiddenRecipients)
	if st := doJSON(t, "PUT", hidden+url.PathEscape("one-more@full.test"), nil, nil); st != 422 {
		t.Fatalf("over the cap: %d, want 422", st)
	}
	if st := doJSON(t, "PUT", hidden+url.PathEscape("x1@full.test"), nil, nil); st != 204 {
		t.Fatalf("already hidden at the cap: %d, want 204", st)
	}
}
