package collab

import (
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/auth"
	"github.com/useopendesk/opendesk/internal/ids"
)

func TestMailOrganizationKey(t *testing.T) {
	w := newWorld(t)
	shared := w.account(w.agent2, ProviderMicrosoft, VisibilityShared, Audience{Everyone: true})
	other := w.account(w.agent, ProviderMicrosoft, VisibilityPrivate, Audience{})
	tid, _ := w.seedThread(shared, "Triage this", w.folder(shared, RoleInbox))
	otherThread, _ := w.seedThread(other, "Keep private", w.folder(other, RoleInbox))
	destination := ids.New()
	mustExec(t, w.d, `INSERT INTO collab_folders(id, workspace_id, account_id, remote_id, name, path, kind)
		VALUES($1,$2,$3,'billing','Billing','Billing','folder')`, destination, w.wid, shared.ID)
	key := w.key(w.agent, "Triage", auth.ScopeCollabOrganize)
	ai := w.api(key)
	drafts := w.api(w.key(w.agent, "Draft only", auth.ScopeCollabDraft))
	actions := "/v1/collab/threads/actions"
	act := func(url, action string, threadIDs []uuid.UUID, folderID *uuid.UUID, status int) {
		t.Helper()
		var e apiError
		if got := doJSON(t, "POST", url+actions, map[string]any{"action": action, "thread_ids": threadIDs, "folder_id": folderID}, &e); got != status {
			t.Fatalf("%s: %d want %d: %+v", action, got, status, e)
		}
	}
	act(ai.URL, ActionArchive, []uuid.UUID{tid}, nil, 404) // A scope without a selected account grants nothing.
	mustExec(t, w.d, `UPDATE api_keys SET mail_account_ids = ARRAY[$2::uuid] WHERE id = $1`, key.APIKeyID, shared.ID)

	var accounts []organizationAccount
	if got := doJSON(t, "GET", ai.URL+"/v1/collab/organize/accounts", nil, &accounts); got != 200 || len(accounts) != 1 || accounts[0].ID != shared.ID {
		t.Fatalf("accounts: %d %+v", got, accounts)
	}
	var listed struct{ Data []MailThread }
	if got := doJSON(t, "GET", ai.URL+"/v1/collab/threads?box=all", nil, &listed); got != 200 || len(listed.Data) != 1 || listed.Data[0].ID != tid {
		t.Fatalf("conversations: %d %+v", got, listed)
	}
	if got := doJSON(t, "GET", ai.URL+"/v1/collab/threads/"+otherThread.String(), nil, nil); got != 404 {
		t.Fatalf("read a conversation outside the grant: %d", got)
	}
	var folders []MailFolder
	if got := doJSON(t, "GET", ai.URL+"/v1/collab/accounts/"+shared.ID.String()+"/folders", nil, &folders); got != 200 ||
		!slices.ContainsFunc(folders, func(f MailFolder) bool { return f.ID == destination }) ||
		slices.ContainsFunc(folders, func(f MailFolder) bool { return f.Role != nil && (*f.Role == RoleTrash || *f.Role == RoleSpam) }) {
		t.Fatalf("eligible folders: %d %+v", got, folders)
	}
	act(drafts.URL, ActionArchive, []uuid.UUID{tid}, nil, 403)
	act(ai.URL, ActionArchive, []uuid.UUID{otherThread}, nil, 404)
	act(ai.URL, ActionArchive, []uuid.UUID{tid, otherThread}, nil, 404)
	act(ai.URL, ActionRead, []uuid.UUID{tid}, nil, 403)
	act(ai.URL, ActionTrash, []uuid.UUID{tid}, nil, 403)
	trash := w.folder(shared, RoleTrash).ID
	act(ai.URL, ActionMove, []uuid.UUID{tid}, &trash, 422)
	foreign := w.folder(other, RoleArchive).ID
	act(ai.URL, ActionMove, []uuid.UUID{tid}, &foreign, 422)
	if n := w.count(`SELECT count(*) FROM audit_logs WHERE actor_api_key_id = $1`, key.APIKeyID); n != 0 {
		t.Fatalf("refused actions wrote %d audit rows", n)
	}

	act(ai.URL, ActionArchive, []uuid.UUID{tid}, nil, 200)
	archive := w.folder(shared, RoleArchive).ID
	if n := w.count(`SELECT count(*) FROM collab_threads WHERE id = $1 AND $2 = ANY(folder_ids) AND unread`, tid, archive); n != 1 {
		t.Fatal("archive did not preserve unread state and move the conversation")
	}
	act(ai.URL, ActionMove, []uuid.UUID{tid}, &destination, 200)
	if n := w.count(`SELECT count(*) FROM collab_threads WHERE id = $1 AND $2 = ANY(folder_ids)`, tid, destination); n != 1 {
		t.Fatal("move did not use the requested destination")
	}
	if n := w.count(`SELECT count(*) FROM audit_logs WHERE actor_api_key_id = $1 AND action = 'collab.mail_organized'`, key.APIKeyID); n != 2 {
		t.Fatalf("organization logged %d actions, want 2", n)
	}
	if n := w.count(`SELECT count(*) FROM river_job WHERE kind = 'collab.apply' AND args->>'account_id' = $1`, shared.ID.String()); n != 2 {
		t.Fatalf("organization queued %d provider actions, want 2", n)
	}

	mustExec(t, w.d, `UPDATE members SET role = 'viewer' WHERE workspace_id = $1 AND user_id = $2`, w.wid, w.agent.UserID)
	act(ai.URL, ActionArchive, []uuid.UUID{tid}, nil, 403)
	mustExec(t, w.d, `UPDATE members SET role = 'agent' WHERE workspace_id = $1 AND user_id = $2`, w.wid, w.agent.UserID)
	mustExec(t, w.d, `UPDATE collab_accounts SET visibility = 'private' WHERE id = $1`, shared.ID)
	act(ai.URL, ActionArchive, []uuid.UUID{tid}, nil, 404)
}
