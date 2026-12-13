package collab

import (
	"context"
	"net/http"
	"slices"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/useopendesk/opendesk/internal/auth"
	"github.com/useopendesk/opendesk/internal/db"
	"github.com/useopendesk/opendesk/internal/httpx"
)

// A key with only the organization scope can find and read mail in its selected accounts.
func (s *service) requireThreadReader(ctx context.Context) (*auth.Principal, []uuid.UUID, error) {
	if p := auth.FromContext(ctx); p != nil && p.Kind == auth.KindAPIKey && !p.HasScope(auth.ScopeCollabDraft) {
		member, accounts, err := s.collabKeyMember(ctx, s.d.DB.Pool, auth.RoleViewer, auth.ScopeCollabOrganize, false)
		if accounts == nil {
			accounts = []uuid.UUID{}
		}
		return member, accounts, err
	}
	p, err := s.requireDrafter(ctx, auth.RoleViewer)
	return p, nil, err
}

func organizedAccount(ctx context.Context, q db.Querier, p *auth.Principal, accounts []uuid.UUID, id uuid.UUID) (*accountRow, error) {
	if !slices.Contains(accounts, id) {
		return nil, httpx.NotFound("Mail account")
	}
	a, err := visibleAccount(ctx, q, p, id)
	return a, notFound(err, "Mail account")
}

func organizationDestination(provider, kind string, role *string) bool {
	// Moving to Trash or Spam invokes the corresponding action; these and other
	// special destinations, such as Drafts and Sent, are outside mail organization.
	if role != nil && *role != RoleInbox && *role != RoleArchive {
		return false
	}
	return kind == KindFolder || (provider == ProviderGoogle && kind == KindLabel)
}

type organizationAccount struct {
	ID    uuid.UUID `json:"id"`
	Name  string    `json:"name"`
	Email string    `json:"email"`
}

func (s *service) registerOrganizationRoutes(api huma.API) {
	collabOp(api, huma.Operation{OperationID: "list-collab-organization-accounts", Method: http.MethodGet,
		Path: "/v1/collab/organize/accounts", Summary: "List mail accounts this key can organize"},
		func(ctx context.Context, _ *struct{}) (*struct{ Body []organizationAccount }, error) {
			p, accounts, err := s.collabKeyMember(ctx, s.d.DB.Pool, auth.RoleViewer, auth.ScopeCollabOrganize, false)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			rows, err := s.d.DB.Pool.Query(ctx, `SELECT a.id, a.name, a.email::text FROM collab_accounts a
				WHERE a.workspace_id = $1 AND a.id = ANY($2) AND `+AccountVisibleSQL("a", "$3")+
				` ORDER BY lower(a.name), a.id`, p.WorkspaceID, accounts, p.UserID)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			list, err := pgx.CollectRows(rows, pgx.RowToStructByPos[organizationAccount])
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			if list == nil {
				list = []organizationAccount{}
			}
			return &struct{ Body []organizationAccount }{list}, nil
		})
}
