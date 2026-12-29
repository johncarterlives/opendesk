package core

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/useopendesk/opendesk/internal/audit"
	"github.com/useopendesk/opendesk/internal/auth"
	"github.com/useopendesk/opendesk/internal/collab"
	"github.com/useopendesk/opendesk/internal/db"
	"github.com/useopendesk/opendesk/internal/helpdesk/hd"
	"github.com/useopendesk/opendesk/internal/httpx"
)

// InvitationSetup contains the choices an admin reviewed. The workspace role
// is always selected on the invitation itself.
type InvitationSetup struct {
	FromUserID     uuid.UUID        `json:"from_user_id"`
	Teams          []InvitationTeam `json:"teams,omitempty" maxItems:"200"`
	Sidebar        bool             `json:"sidebar,omitempty"`
	MaxOpenTickets *int             `json:"max_open_tickets,omitempty" minimum:"1" maximum:"1000"`
}

type InvitationTeam struct {
	ID   uuid.UUID `json:"id"`
	Role string    `json:"role" enum:"member,observer"`
}

type savedSetup struct {
	InvitationSetup
	Layout *collab.SidebarPrefs `json:"layout,omitempty"`
}

// setupTeams reads the source's non-private teams in a stable lock order. A
// membership can only narrow between the invitation and its acceptance.
func setupTeams(ctx context.Context, tx pgx.Tx, wid uuid.UUID, setup InvitationSetup, role auth.Role, accepting bool) ([]InvitationTeam, error) {
	want := make(map[uuid.UUID]string, len(setup.Teams))
	ids := make([]uuid.UUID, 0, len(setup.Teams))
	for _, team := range setup.Teams {
		if want[team.ID] != "" {
			return nil, httpx.Validation("Select each team once.")
		}
		want[team.ID] = team.Role
		ids = append(ids, team.ID)
	}
	if len(ids) == 0 {
		return nil, nil
	}
	query := `SELECT t.id, tm.role FROM teams t JOIN team_members tm ON tm.team_id = t.id
		WHERE t.workspace_id = $1 AND tm.user_id = $2 AND t.id = ANY($3) AND NOT t.private ORDER BY t.id`
	if accepting {
		query += " FOR UPDATE OF t FOR SHARE OF tm"
	}
	rows, err := tx.Query(ctx, query, wid, setup.FromUserID, ids)
	if err != nil {
		return nil, err
	}
	teams, err := pgx.CollectRows(rows, pgx.RowToStructByPos[InvitationTeam])
	if err != nil {
		return nil, err
	}
	if !accepting && len(teams) != len(ids) {
		return nil, httpx.Validation("Choose teams this teammate belongs to that are open to the workspace.")
	}
	for i, team := range teams {
		observe := role == auth.RoleViewer || team.Role == hd.TeamObserver
		if !accepting && observe && want[team.ID] != hd.TeamObserver {
			return nil, httpx.Validation("This team can only be joined as an observer.")
		}
		teams[i].Role = hd.TeamMember
		if observe || want[team.ID] == hd.TeamObserver {
			teams[i].Role = hd.TeamObserver
		}
	}
	return teams, nil
}

func saveInvitationSetup(ctx context.Context, tx pgx.Tx, p *auth.Principal, role auth.Role, input *InvitationSetup) (*savedSetup, error) {
	if input == nil {
		return nil, nil
	}
	if p.Kind != auth.KindUser || p.GrantID != uuid.Nil || p.Assistant || p.ViaAssistant {
		return nil, auth.ErrForbidden
	}
	var limit *int
	err := tx.QueryRow(ctx, `SELECT m.max_open_tickets FROM members m JOIN users u ON u.id = m.user_id
		WHERE m.workspace_id = $1 AND m.user_id = $2 AND u.suspended_at IS NULL`, p.WorkspaceID, input.FromUserID).Scan(&limit)
	if db.IsNotFound(err) {
		return nil, httpx.NotFound("Member")
	}
	if err != nil {
		return nil, err
	}
	if cap := input.MaxOpenTickets; cap != nil && (role == auth.RoleViewer || limit == nil || *cap != *limit) {
		return nil, httpx.Validation("Check the teammate’s current ticket limit and the invited role.")
	}
	snapshot := &savedSetup{InvitationSetup: *input}
	snapshot.Teams, err = setupTeams(ctx, tx, p.WorkspaceID, *input, role, false)
	if err != nil {
		return nil, err
	}
	if input.Sidebar {
		teams := make([]uuid.UUID, 0, len(snapshot.Teams))
		for _, t := range snapshot.Teams {
			teams = append(teams, t.ID)
		}
		snapshot.Layout, err = collab.InvitedSidebar(ctx, tx, p.WorkspaceID, input.FromUserID, teams)
	}
	return snapshot, err
}

// applyInvitationSetup gives uid the setup its invitation carried. p is who made them a
// member: the person themselves, or whoever added them directly.
func applyInvitationSetup(ctx context.Context, tx pgx.Tx, p *auth.Principal, wid, invitation, uid uuid.UUID, role auth.Role, setup *savedSetup) error {
	if setup == nil {
		return nil
	}
	var active bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM members m JOIN users u ON u.id = m.user_id
		WHERE m.workspace_id = $1 AND m.user_id = $2 AND u.suspended_at IS NULL)`, wid, setup.FromUserID).Scan(&active); err != nil || !active {
		return err
	}
	teams, err := setupTeams(ctx, tx, wid, setup.InvitationSetup, role, true)
	if err != nil {
		return err
	}
	joined := make([]uuid.UUID, 0, len(teams))
	for _, team := range teams {
		tag, err := tx.Exec(ctx, `INSERT INTO team_members (team_id, user_id, role)
			SELECT $1, $2, $3 WHERE (SELECT count(*) FROM team_members WHERE team_id = $1) < $4
			ON CONFLICT DO NOTHING`, team.ID, uid, team.Role, maxTeamMembers)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			continue
		}
		joined = append(joined, team.ID)
		if _, err := tx.Exec(ctx, `UPDATE teams SET updated_at = now() WHERE workspace_id = $1 AND id = $2`, wid, team.ID); err != nil {
			return err
		}
		t, err := loadTeam(ctx, tx, wid, team.ID)
		if err != nil {
			return err
		}
		if err := publishTeam(ctx, tx, wid, "updated", t); err != nil {
			return err
		}
		if err := audit.Log(ctx, tx, p, wid, "team.joined", "team", &team.ID,
			map[string]any{"role": team.Role, "user_id": uid, "invitation_id": invitation, "private": false}); err != nil {
			return err
		}
	}
	if setup.MaxOpenTickets != nil && role != auth.RoleViewer {
		if _, err := tx.Exec(ctx, `UPDATE members SET max_open_tickets = $3 WHERE workspace_id = $1 AND user_id = $2`, wid, uid, setup.MaxOpenTickets); err != nil {
			return err
		}
	}
	if setup.Layout != nil {
		return collab.ApplyInvitedSidebar(ctx, tx, wid, uid, joined, *setup.Layout)
	}
	return nil
}
