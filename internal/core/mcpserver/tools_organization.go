package mcpserver

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/useopendesk/opendesk/internal/auth"
)

func organizationTools() []*tool {
	scopes := []string{auth.ScopeCollabOrganize}
	return []*tool{
		{
			Name: "list_collab_organization_accounts", Title: "List mail accounts this key can organize", Scopes: scopes,
			Description: "List the mail accounts explicitly enabled for organization on this key.",
			ReadOnly:    true, Idempotent: true, Schema: obj(map[string]any{}), Run: listOrganizationAccounts,
		},
		{
			Name: "list_collab_destination_folders", Title: "List mail folders this key can move into", Scopes: scopes,
			Description: "List eligible destination folders in one enabled mail account. Use the folder id for a move.",
			ReadOnly:    true, Idempotent: true,
			Schema: obj(map[string]any{"account_id": str("A mail account id from list_collab_organization_accounts.")}, "account_id"),
			Run:    listOrganizationFolders,
		},
		{
			Name: "archive_collab_conversation", Title: "Archive a mail conversation", Scopes: scopes,
			Description: "Archive a conversation in an enabled mail account, using the same rules as OpenDesk Mail. The provider sync is queued.",
			Schema:      obj(map[string]any{"conversation": str("A conversation id from list_collab_conversations.")}, "conversation"),
			Run:         archiveConversation,
		},
		{
			Name: "move_collab_conversation", Title: "Move a mail conversation", Scopes: scopes,
			Description: "Move a conversation into an eligible folder of the same enabled mail account. The provider sync is queued.",
			Schema: obj(map[string]any{
				"conversation": str("A conversation id from list_collab_conversations."),
				"folder_id":    str("An id from list_collab_destination_folders for the same mail account."),
			}, "conversation", "folder_id"),
			Run: moveConversation,
		},
	}
}

func listOrganizationAccounts(ctx context.Context, c *caller, _ json.RawMessage) (any, error) {
	out := []struct {
		ID    string `json:"id"`
		Name  string `json:"name"`
		Email string `json:"email"`
	}{}
	err := c.get(ctx, "/v1/collab/organize/accounts", nil, &out)
	return out, err
}

func listOrganizationFolders(ctx context.Context, c *caller, raw json.RawMessage) (any, error) {
	a, err := decode[struct {
		AccountID string `json:"account_id"`
	}](raw)
	if err != nil {
		return nil, err
	}
	id, err := idRef(a.AccountID, "account_id")
	if err != nil {
		return nil, err
	}
	out := []struct {
		ID   string  `json:"id"`
		Name string  `json:"name"`
		Path string  `json:"path"`
		Role *string `json:"role,omitempty"`
	}{}
	err = c.get(ctx, "/v1/collab/accounts/"+id+"/folders", nil, &out)
	return out, err
}

func archiveConversation(ctx context.Context, c *caller, raw json.RawMessage) (any, error) {
	return organizeConversation(ctx, c, raw, "archive")
}

func moveConversation(ctx context.Context, c *caller, raw json.RawMessage) (any, error) {
	return organizeConversation(ctx, c, raw, "move")
}

func organizeConversation(ctx context.Context, c *caller, raw json.RawMessage, action string) (any, error) {
	a, err := decode[struct {
		Conversation string `json:"conversation"`
		FolderID     string `json:"folder_id"`
	}](raw)
	if err != nil {
		return nil, err
	}
	id, err := idRef(a.Conversation, "conversation")
	if err != nil {
		return nil, err
	}
	body := map[string]any{"thread_ids": []string{id}, "action": action}
	if action == "move" {
		folder, err := idRef(a.FolderID, "folder_id")
		if err != nil {
			return nil, err
		}
		body["folder_id"] = folder
	}
	if err := c.do(ctx, http.MethodPost, "/v1/collab/threads/actions", nil, body, nil); err != nil {
		return nil, err
	}
	return map[string]any{"conversation": id, "action": action, "provider_sync_queued": true}, nil
}
