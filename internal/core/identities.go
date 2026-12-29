package core

import (
	"context"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/useopendesk/opendesk/internal/auth"
	"github.com/useopendesk/opendesk/internal/db"
	"github.com/useopendesk/opendesk/internal/emails"
	"github.com/useopendesk/opendesk/internal/httpx"
)

// CoreIdentity is a provider sign-in linked to the account.
type CoreIdentity struct {
	ID        uuid.UUID `json:"id"`
	Provider  string    `json:"provider" enum:"google,microsoft,github,oidc,apple"`
	Email     string    `json:"email" doc:"The address the provider last gave; for Apple possibly a private relay address"`
	CreatedAt time.Time `json:"created_at"`
}

func (s *svc) registerIdentities(api huma.API) {
	tags := []string{"Account"}

	register(s, api, huma.Operation{OperationID: "list-identities", Method: http.MethodGet, Path: "/v1/me/identities",
		Summary: "List the sign-in providers linked to your account", Tags: tags},
		func(ctx context.Context, _ *struct{}) (*struct{ Body []CoreIdentity }, error) {
			p, err := auth.RequireUser(ctx)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			rows, err := s.d.DB.Pool.Query(ctx, `SELECT id, provider, email, created_at FROM identities WHERE user_id = $1
				ORDER BY created_at, id`, p.UserID)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (CoreIdentity, error) {
				var x CoreIdentity
				err := r.Scan(&x.ID, &x.Provider, &x.Email, &x.CreatedAt)
				return x, err
			})
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			if list == nil {
				list = []CoreIdentity{}
			}
			return &struct{ Body []CoreIdentity }{list}, nil
		})

	register(s, api, huma.Operation{OperationID: "delete-identity", Method: http.MethodDelete, Path: "/v1/me/identities/{id}",
		Summary: "Unlink a sign-in provider", Tags: tags, DefaultStatus: http.StatusNoContent},
		func(ctx context.Context, in *struct {
			ID string `path:"id"`
		}) (*struct{}, error) {
			// Removing a way to sign in asks what adding one does: the second factor and a
			// recent sign-in.
			p, err := auth.RequireUser(ctx)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			if err := s.requireMFA(ctx, p); err != nil {
				return nil, httpx.Wrap(err)
			}
			if err := requireRecentLogin(ctx, s.d.DB.Pool, p); err != nil {
				return nil, httpx.Wrap(err)
			}
			id, err := parseID(in.ID, "Sign-in")
			if err != nil {
				return nil, err
			}
			err = s.tx(ctx, func(tx pgx.Tx) error {
				// The user row is locked so two unlinks cannot leave the account with no way in.
				var others bool
				err := tx.QueryRow(ctx, `SELECT `+auth.PasswordHashSQL+` IS NOT NULL
					OR EXISTS (SELECT 1 FROM passkeys WHERE user_id = u.id)
					OR EXISTS (SELECT 1 FROM identities WHERE user_id = u.id AND id <> $2)
					FROM users u WHERE u.id = $1 FOR UPDATE`, p.UserID, id).Scan(&others)
				if err != nil {
					return err
				}
				var provider string
				if err := tx.QueryRow(ctx, `SELECT provider FROM identities WHERE id = $1 AND user_id = $2`, id, p.UserID).Scan(&provider); err != nil {
					if db.IsNotFound(err) {
						return httpx.NotFound("Sign-in")
					}
					return err
				}
				if !others {
					return httpx.E(409, "last_sign_in", "This is the only way to sign in to your account. Add a passkey or link another sign-in first.")
				}
				if err := s.revokeAppleGrants(ctx, tx, p.UserID, id); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `DELETE FROM identities WHERE id = $1 AND user_id = $2`, id, p.UserID); err != nil {
					return err
				}
				if _, err := auditUser(ctx, tx, p, p.UserID, "identity.unlinked", map[string]any{"provider": provider}); err != nil {
					return err
				}
				return s.notifySecurity(ctx, tx, p.UserID, emails.ProviderUnlinked, providerDetail(provider))
			})
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			return nil, nil
		})
}
