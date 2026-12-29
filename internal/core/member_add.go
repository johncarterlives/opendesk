package core

import (
	"context"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/useopendesk/opendesk/internal/audit"
	"github.com/useopendesk/opendesk/internal/auth"
	"github.com/useopendesk/opendesk/internal/billing"
	"github.com/useopendesk/opendesk/internal/collab"
	"github.com/useopendesk/opendesk/internal/displayname"
	"github.com/useopendesk/opendesk/internal/events"
	"github.com/useopendesk/opendesk/internal/httpx"
	"github.com/useopendesk/opendesk/internal/ids"
)

// registerAddMember is how another system creates people (contracts/api.md "Adding members
// directly"): a member at once, with no invitation to accept and no email sent.
func (s *svc) registerAddMember(api huma.API) {
	register(s, api, huma.Operation{OperationID: "add-member", Method: http.MethodPost, Path: "/v1/members",
		Summary: "Add a member without an invitation", Tags: []string{"Members"}, DefaultStatus: http.StatusCreated,
		Description: "Creates the account when the address has none, without a password: the person signs in with single sign-on or asks for a password link. " +
			"Sends no email. Only where the instance allows it (MEMBER_DIRECT_ADD); otherwise 403 direct_add_disabled, and people are invited."},
		func(ctx context.Context, in *struct {
			Body struct {
				Email string `json:"email" maxLength:"320"`
				Name  string `json:"name,omitempty" maxLength:"200" doc:"For a new account; an existing one keeps its own name"`
				Role  string `json:"role" enum:"admin,agent,viewer"`
			}
		}) (*struct{ Body CoreMember }, error) {
			p, err := requireAnyScope(ctx, auth.RoleAdmin, auth.ScopeMembersWrite)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			if !s.d.Cfg.MemberDirectAdd {
				return nil, httpx.E(403, "direct_add_disabled", "Members join this instance by invitation. Send one instead.")
			}
			role := auth.Role(in.Body.Role)
			if !canGrant(managerRole(p), role) {
				return nil, httpx.E(403, "forbidden", "Only the owner can add admins.")
			}
			email := normEmail(in.Body.Email)
			if email == "" {
				return nil, httpx.E(422, "invalid_email", "Enter a valid email address.")
			}
			name, err := displayname.Validate("Name", in.Body.Name, displayname.Person, true)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			if name == "" {
				name = displayname.FromEmail(email)
			}
			if err := s.limit("member:add:"+p.WorkspaceID.String(), 600, time.Hour); err != nil {
				return nil, err
			}
			var m CoreMember
			err = s.tx(ctx, func(tx pgx.Tx) error {
				// The address stays unconfirmed until its owner proves it (a password link or a
				// provider's sign-in), and there is no password anybody could know.
				uid := ids.New()
				tag, err := tx.Exec(ctx, `INSERT INTO users (id, email, name) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING`, uid, email, name)
				if err != nil {
					return err
				}
				created := tag.RowsAffected() == 1
				if !created {
					// Whoever signed up with an address they never confirmed may not own it. An
					// account without a password was added like this one: nobody is in it yet.
					var proven, member bool
					if err := tx.QueryRow(ctx, `SELECT id, email_verified_at IS NOT NULL OR password_hash IS NULL FROM users WHERE email = $1 FOR UPDATE`, email).
						Scan(&uid, &proven); err != nil {
						return err
					}
					if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM members WHERE workspace_id = $1 AND user_id = $2)`, p.WorkspaceID, uid).Scan(&member); err != nil {
						return err
					}
					if member {
						return errAlreadyMember()
					}
					if !proven {
						return httpx.E(409, "email_unverified", "This address has an account that has not confirmed it. Send an invitation, or ask them to confirm it first.")
					}
				}
				// This settles an invitation they had not accepted; it no longer counts as a seat.
				rows, err := tx.Query(ctx, `WITH pending AS (SELECT id, member_setup FROM invitations WHERE workspace_id = $1 AND email = $2
						AND accepted_at IS NULL AND expires_at > now() FOR UPDATE)
					UPDATE invitations i SET accepted_at = now(), member_setup = NULL FROM pending
					WHERE i.id = pending.id AND i.workspace_id = $1 RETURNING i.id, i.role, pending.member_setup`, p.WorkspaceID, email)
				if err != nil {
					return err
				}
				invitations, err := pgx.CollectRows(rows, pgx.RowToStructByPos[settledInvitation])
				if err != nil {
					return err
				}
				for _, inv := range invitations {
					if err := checkInvitationReach(p, inv.Role); err != nil {
						return err
					}
				}
				if err := s.d.Plan.CheckMember(ctx, tx, p.WorkspaceID); err != nil {
					return err
				}
				tag, err = tx.Exec(ctx, `INSERT INTO members (workspace_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, p.WorkspaceID, uid, role)
				if err != nil {
					return err
				}
				if tag.RowsAffected() == 0 {
					return errAlreadyMember()
				}
				for _, inv := range invitations {
					if _, err := collab.ApplyInvitedShares(ctx, tx, p.WorkspaceID, inv.ID, uid); err != nil {
						return err
					}
					if err := applyInvitationSetup(ctx, tx, p, p.WorkspaceID, inv.ID, uid, role, inv.Setup); err != nil {
						return err
					}
				}
				if m, err = loadMember(ctx, tx, p.WorkspaceID, uid); err != nil {
					return err
				}
				if _, err := events.Publish(ctx, tx, events.Event{WorkspaceID: p.WorkspaceID, Type: "member.added",
					Topics: []string{events.UserTopic(uid)}, Data: map[string]any{"member": m}}); err != nil {
					return err
				}
				if err := billing.EnqueueSeatSync(ctx, s.d, tx, p.WorkspaceID); err != nil {
					return err
				}
				return audit.Log(ctx, tx, p, p.WorkspaceID, "member.added", "user", &uid, map[string]any{"role": role, "account_created": created})
			})
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			return &struct{ Body CoreMember }{m}, nil
		})
}

// settledInvitation is a pending invitation that adding the person directly took the place of.
type settledInvitation struct {
	ID    uuid.UUID
	Role  auth.Role
	Setup *savedSetup
}

func errAlreadyMember() error {
	return httpx.E(409, "already_member", "This person is already a member.")
}
