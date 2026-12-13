package mcpserver

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/auth"
)

func TestOrganizationMCPTools(t *testing.T) {
	key := &auth.Principal{Kind: auth.KindAPIKey, Scopes: []string{auth.ScopeCollabOrganize}}
	drafter := &auth.Principal{Kind: auth.KindAPIKey, Scopes: []string{auth.ScopeCollabDraft}}
	for _, tool := range organizationTools() {
		if !tool.offered(key) || tool.offered(drafter) {
			t.Fatalf("%s has the wrong scope", tool.Name)
		}
	}
	for _, tool := range collabTools() {
		want := tool.Name == "list_collab_conversations" || tool.Name == "get_collab_conversation"
		if tool.offered(key) != want {
			t.Fatalf("%s offered to the organizer: %v", tool.Name, !want)
		}
	}

	id, folder := uuid.NewString(), uuid.NewString()
	called := 0
	c := &caller{p: key, h: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called++
		var b struct {
			IDs    []string `json:"thread_ids"`
			Action string   `json:"action"`
			Folder string   `json:"folder_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
			t.Error(err)
		}
		if r.Method != "POST" || r.URL.Path != "/v1/collab/threads/actions" ||
			b.Action != "move" || b.Folder != folder || len(b.IDs) != 1 || b.IDs[0] != id {
			t.Errorf("move request: %s %s %+v", r.Method, r.URL, b)
		}
		w.WriteHeader(http.StatusOK)
	})}
	raw, err := json.Marshal(map[string]string{"conversation": id, "folder_id": folder})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := moveConversation(context.Background(), c, raw); err != nil || called != 1 {
		t.Fatalf("move handler: %d calls, error %v", called, err)
	}
}
