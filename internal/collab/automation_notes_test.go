package collab

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/useopendesk/opendesk/internal/auth"
)

func TestAutomationNotes(t *testing.T) {
	w := newWorld(t)
	a := w.account(w.agent2, ProviderGoogle, VisibilityShared, Audience{Everyone: true})
	tid, _ := w.seedThread(a, "Subscription", w.folder(a, RoleInbox))
	other := w.account(w.agent, ProviderGoogle, VisibilityPrivate, Audience{})
	hidden, _ := w.seedThread(other, "Other", w.folder(other, RoleInbox))
	key := w.key(w.agent, "PAYG check", "collab:notes")
	mustExec(t, w.d, `UPDATE api_keys SET mail_account_ids=$2 WHERE id=$1`, key.APIKeyID, []uuid.UUID{a.ID})
	base := w.api(key).URL + "/v1/collab"
	path := "/threads/" + tid.String()
	input := map[string]any{"body_markdown": "**Plan** ended.\n\n[Open in Stripe](https://example.com/stripe)\n\n*Checked by n8n*\n\n<script>omit()</script>"}
	var out struct {
		ID   uuid.UUID `json:"id"`
		Name string    `json:"automation_by"`
		AI   *string   `json:"ai_note_by"`
		HTML string    `json:"body_html"`
	}
	if st := doJSON(t, "POST", base+path+"/comments", input, &out); st != 200 || out.Name != "PAYG check" || out.AI != nil {
		t.Fatalf("automation note: %d %+v", st, out)
	}
	for _, want := range []string{"<strong>Plan</strong>", `href="https://example.com/stripe"`, "<em>Checked by n8n</em>"} {
		if !strings.Contains(out.HTML, want) || strings.Contains(out.HTML, "<script") {
			t.Fatalf("rendered markdown: %s", out.HTML)
		}
	}
	if n := w.count(`SELECT count(*) FROM audit_logs WHERE entity_id=$1 AND action='collab.automation_note_added' AND data::text NOT LIKE '%Stripe%'`, out.ID); n != 1 {
		t.Fatalf("audit: %d", n)
	}
	for _, tc := range []struct {
		method, path string
		body         any
		want         int
	}{
		{"POST", "/threads/" + hidden.String() + "/comments", input, 404},
		{"POST", "/threads/" + hidden.String() + "/comments", map[string]any{"body_html": "a", "body_markdown": "b"}, 404},
		{"POST", path + "/comments", map[string]any{"body_html": "a", "body_markdown": "b"}, 422},
		{"POST", path + "/comments", map[string]any{"body_markdown": "hello", "mentions": []uuid.UUID{w.agent2.UserID}}, 422},
		{"POST", path + "/comments", map[string]any{"body_markdown": "hi", "reply_to": out.ID}, 422},
		{"GET", path, nil, 403}, {"GET", "/threads", nil, 403},
		{"POST", "/drafts", map[string]any{"mode": "new", "account_id": a.ID, "subject": "Hi", "to": []string{}, "body_html": "Hi"}, 403},
	} {
		if st := doJSON(t, tc.method, base+tc.path, tc.body, nil); st != tc.want {
			t.Errorf("%s %s: %d want %d", tc.method, tc.path, st, tc.want)
		}
	}
	if st := doJSON(t, "PATCH", w.api(w.agent).URL+"/v1/collab/comments/"+out.ID.String(), map[string]any{"body_html": "edit"}, nil); st != 403 {
		t.Fatalf("key creator editing note: %d", st)
	}
	if st := doJSON(t, "POST", w.api(w.key(w.agent, "draft", auth.ScopeCollabDraft)).URL+"/v1/collab"+path+"/comments", input, nil); st != 200 {
		t.Fatalf("draft key markdown: %d", st)
	}
	mustExec(t, w.d, `UPDATE collab_accounts SET visibility='private' WHERE id=$1`, a.ID)
	if st := doJSON(t, "POST", base+path+"/comments", input, nil); st != 404 {
		t.Fatalf("key after unshare: %d", st)
	}
}
