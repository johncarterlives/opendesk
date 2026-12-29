package collab

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/auth"
	"github.com/useopendesk/opendesk/internal/events"
	"github.com/useopendesk/opendesk/internal/natsx"
)

func TestSharedDraftRevisions(t *testing.T) {
	w, g, a, threads := queueWorld(t, 1)
	first, second := w.api(w.agent).URL+"/v1/collab", w.api(w.agent2).URL+"/v1/collab"
	original := w.messageByRemote(a, "m1")
	create := map[string]any{"account_id": a.ID, "mode": "reply", "message_id": original.ID, "to": []string{"frank@example.com"}, "subject": "Re: Q1", "body_html": "<p>First</p>"}
	type versioned struct {
		ID      string `json:"id"`
		Version string `json:"draft_version"`
	}
	var draft versioned
	if st := doJSON(t, "POST", first+"/drafts", create, &draft); st != 200 || draft.Version == "" {
		t.Fatalf("first save: %d draft_version=%q", st, draft.Version)
	}
	var page struct {
		Data []struct {
			Draft *struct {
				Name string `json:"drafted_by"`
			} `json:"draft"`
		} `json:"data"`
	}
	if st := doJSON(t, "GET", second+"/threads?box=drafts", nil, &page); st != 200 || len(page.Data) != 1 || page.Data[0].Draft == nil || page.Data[0].Draft.Name != "Adam Agent" {
		t.Fatalf("other member's unified drafts: %d %+v", st, page)
	}
	var detail MailThreadDetail
	if st := doJSON(t, "GET", second+"/threads/"+threads[0].String(), nil, &detail); st != 200 || len(detail.Messages) != 2 || !detail.Messages[1].Draft || detail.Messages[1].SentBy == nil || detail.Messages[1].SentBy.ID != w.agent.UserID {
		t.Fatalf("saved reply in teammate's thread: %d", st)
	}
	path := "/drafts/" + draft.ID
	version := "?draft_version=" + draft.Version
	update := map[string]any{"to": create["to"], "subject": create["subject"], "body_html": "<p>Second</p>"}
	var next versioned
	if st := doJSON(t, "PUT", second+path+version, update, &next); st != 200 || next.Version == "" || next.Version == draft.Version {
		t.Fatalf("teammate save: %d %+v", st, next)
	}
	for _, tc := range []struct {
		method, path string
		body         any
	}{{"PUT", path, update}, {"POST", path + "/send", nil}, {"DELETE", path, nil}} {
		var e apiError
		if st := doJSON(t, tc.method, first+tc.path+version, tc.body, &e); st != 409 || e.Code != "draft_changed" {
			t.Fatalf("stale %s: %d %s", tc.method, st, e.Code)
		}
	}
	if len(g.drafts.saves) != 2 || len(g.drafts.sent) != 0 || len(g.drafts.deleted) != 0 {
		t.Fatal("stale edit reached provider")
	}
	var duplicate versioned
	if st := doJSON(t, "POST", first+"/drafts", create, &duplicate); st != 200 {
		t.Fatalf("second draft: %d", st)
	}
	// A send already under way on this conversation pauses both forms of reply.
	lock, err := w.d.DB.Locks.Begin(w.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Rollback(w.ctx)
	if err := guardReply(w.ctx, lock, w.wid, threads[0], "none"); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		path string
		body any
	}{{path + "/send", nil}, {"/messages", create}} {
		var e apiError
		if st := doJSON(t, "POST", first+tc.path+"?reply_after=none", tc.body, &e); st != 409 || e.Code != "reply_busy" {
			t.Fatalf("concurrent reply: %d %s", st, e.Code)
		}
	}
	if err := lock.Rollback(w.ctx); err != nil {
		t.Fatal(err)
	}
	var sent MailMessage
	if st := doJSON(t, "POST", second+path+"/send?draft_version="+next.Version+"&reply_after=none", nil, &sent); st != 200 {
		t.Fatalf("send: %d", st)
	}
	for _, tc := range []struct {
		path string
		body any
	}{{"/drafts/" + duplicate.ID + "/send", nil}, {"/messages", create}} {
		var e apiError
		if st := doJSON(t, "POST", first+tc.path+"?reply_after=none", tc.body, &e); st != 409 || e.Code != "reply_changed" {
			t.Fatalf("duplicate reply: %d %s", st, e.Code)
		}
	}
	if len(g.drafts.sent) != 1 {
		t.Fatal("sent a duplicate")
	}
	if st := doJSON(t, "POST", first+"/drafts/"+duplicate.ID+"/send?reply_after="+sent.ID.String(), nil, nil); st != 200 {
		t.Fatalf("reviewed follow-up: %d", st)
	}
}

func TestMailTypingAccess(t *testing.T) {
	w, _, _, threads := queueWorld(t, 1)
	private := w.account(w.agent, ProviderGoogle, VisibilityPrivate, Audience{})
	hidden, _ := w.seedThread(private, "Private", w.folder(private, RoleInbox))
	for _, tc := range []struct {
		p    *auth.Principal
		id   string
		want int
	}{
		{w.agent2, threads[0].String(), 204}, {w.agent2, hidden.String(), 404}, {w.viewer, threads[0].String(), 403},
		{w.key(w.agent, "bot", auth.ScopeCollabDraft), threads[0].String(), 403},
	} {
		if st := doJSON(t, "POST", w.api(tc.p).URL+"/v1/collab/threads/"+tc.id+"/typing", map[string]bool{"active": true}, nil); st != tc.want {
			t.Errorf("typing: got %d want %d", st, tc.want)
		}
	}
}

func TestMailTypingRecipients(t *testing.T) {
	w := newWorld(t)
	nc, err := natsx.Connect(natsx.Options{StoreDir: t.TempDir(), Name: "mail-typing"}, w.d.Log)
	if err != nil {
		t.Fatal(err)
	}
	defer nc.Close()
	d := *w.d
	d.NATS = nc
	w.s = newService(&d)
	sub, err := nc.SubscribeSync(events.LiveSubjectPrefix + w.wid.String())
	if err != nil {
		t.Fatal(err)
	}
	team := w.team("Support", w.agent, w.agent2)
	a := w.account(w.agent, ProviderGoogle, VisibilityShared, Audience{TeamIDs: []uuid.UUID{team}})
	id, _ := w.seedThread(a, "Only the team knows this", w.folder(a, RoleInbox))
	mustExec(t, w.d, `INSERT INTO collab_shares (id,workspace_id,thread_id,user_id) VALUES ($1,$2,$3,$4)`, uuid.New(), w.wid, id, w.viewer.UserID)
	path := w.api(w.agent).URL + "/v1/collab/threads/" + id.String() + "/typing"
	for _, active := range []bool{true, false} {
		if st := doJSON(t, "POST", path, map[string]bool{"active": active}, nil); st != 204 {
			t.Fatalf("typing: %d", st)
		}
		m, err := sub.NextMsg(time.Second)
		if err != nil {
			t.Fatal(err)
		}
		var event struct {
			Users []uuid.UUID `json:"users"`
			Type  string      `json:"type"`
			Data  struct {
				Thread uuid.UUID `json:"thread_id"`
				Active bool      `json:"active"`
				User   struct {
					ID   uuid.UUID `json:"id"`
					Name string    `json:"name"`
				} `json:"user"`
			} `json:"data"`
		}
		if err := json.Unmarshal(m.Data, &event); err != nil {
			t.Fatal(err)
		}
		if event.Type != "collab.typing" || event.Data.Active != active || event.Data.Thread != id || event.Data.User.ID != w.agent.UserID || event.Data.User.Name != "Adam Agent" ||
			len(event.Users) != 2 || !slices.Contains(event.Users, w.agent2.UserID) || !slices.Contains(event.Users, w.viewer.UserID) || strings.Contains(string(m.Data), "Only the team knows this") {
			t.Fatalf("unexpected typing event: %s", m.Data)
		}
	}
	if w.count(`SELECT count(*) FROM events WHERE workspace_id=$1 AND type='collab.typing'`, w.wid) != 0 {
		t.Fatal("typing persisted")
	}
}
