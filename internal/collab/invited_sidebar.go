package collab

import (
	"context"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/useopendesk/opendesk/internal/db"
)

// InvitedSidebar makes a one-time copy of the layout for the teams the inviter chose.
// Only built-in rows and resources shared with those teams or the whole workspace travel.
func InvitedSidebar(ctx context.Context, tx pgx.Tx, wid, source uuid.UUID, teams []uuid.UUID) (*SidebarPrefs, error) {
	var prefs SidebarPrefs
	err := tx.QueryRow(ctx, `SELECT prefs FROM collab_sidebar_prefs WHERE workspace_id = $1 AND user_id = $2`, wid, source).Scan(&prefs)
	if db.IsNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return sharedLayout(ctx, tx, wid, teams, prefs)
}

// ApplyInvitedSidebar filters the snapshot again against the memberships actually
// granted and preserves the person's own layout if they have worked here before.
func ApplyInvitedSidebar(ctx context.Context, tx pgx.Tx, wid, uid uuid.UUID, teams []uuid.UUID, snapshot SidebarPrefs) error {
	layout, err := sharedLayout(ctx, tx, wid, teams, snapshot)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO collab_sidebar_prefs (workspace_id, user_id, prefs) VALUES ($1, $2, $3)
		ON CONFLICT (workspace_id, user_id) DO NOTHING`, wid, uid, layout)
	return err
}

func sharedLayout(ctx context.Context, tx pgx.Tx, wid uuid.UUID, teams []uuid.UUID, in SidebarPrefs) (*SidebarPrefs, error) {
	rows, err := tx.Query(ctx, `SELECT 'view:' || v.id FROM views v WHERE v.workspace_id = $1 AND v.user_id IS NULL
		AND (v.team_id IS NULL OR v.team_id = ANY($2))
		UNION ALL SELECT 'account:' || a.id FROM collab_accounts a WHERE a.workspace_id = $1 AND a.visibility = 'shared'
		AND EXISTS (SELECT 1 FROM collab_shares s WHERE s.workspace_id = $1 AND s.account_id = a.id
			AND (s.everyone OR s.team_id = ANY($2)))`, wid, teams)
	if err != nil {
		return nil, err
	}
	shared, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	allowed := map[string]bool{"team:mine": true, "row:waiting_chats": true}
	for _, key := range shared {
		allowed[key] = true
	}
	for _, id := range teams {
		allowed["team:"+id.String()] = true
	}
	for _, section := range SidebarSectionIDs {
		allowed["section:"+section] = true
	}
	for kind, ids := range SidebarItemIDs {
		for _, id := range ids {
			allowed[kind+":"+id] = true
		}
	}
	for id := range tabBoxes {
		allowed["folder:"+id] = true
	}
	for _, id := range []string{"workspace", "teamspaces", "private", "today", "templates", "trash"} {
		allowed["pages:"+id] = true
	}
	in = in.normalized()
	out := defaultSidebar()
	out.MarkReadOnOpen, out.UnifiedInbox = in.MarkReadOnOpen, in.UnifiedInbox
	out.MailList, out.ShowWaitingChats = in.MailList, in.ShowWaitingChats
	out.Order = []string{}
	for _, id := range in.Order {
		if slices.Contains(SidebarSectionIDs, id) || (strings.HasPrefix(id, "team:") && allowed[id]) {
			out.Order = append(out.Order, id)
		}
	}
	if len(out.Order) == 0 {
		out.Order = slices.Clone(SidebarSectionIDs)
	}
	for _, key := range in.Hidden {
		if allowed[key] {
			out.Hidden = append(out.Hidden, key)
		}
	}
	for _, pin := range in.Pinned {
		if allowed[pin.Kind+":"+pin.ID] {
			out.Pinned = append(out.Pinned, pin)
		}
	}
	for _, id := range in.ExpandedAccounts {
		if allowed["account:"+id] {
			out.ExpandedAccounts = append(out.ExpandedAccounts, id)
		}
	}
	for key, value := range in.Badges {
		if allowed[key] && badgeKeyOK(key) && BadgeValue(value) {
			out.Badges[key] = value
		}
	}
	out.MailTabs = []string{}
	for _, tab := range in.MailTabs {
		if tabBoxes[tab] {
			out.MailTabs = append(out.MailTabs, tab)
		}
	}
	if len(out.MailTabs) == 0 && len(in.MailTabs) > 0 {
		out.MailTabs = defaultMailTabs()
	}
	for section, keys := range in.RowOrder {
		if slices.Contains(SidebarSectionIDs, section) {
			for _, key := range keys {
				if allowed[key] {
					out.RowOrder[section] = append(out.RowOrder[section], key)
				}
			}
		}
	}
	if in.TicketDetails != nil {
		out.TicketDetails = &TicketDetailsPrefs{Folded: []string{}}
		for _, id := range in.TicketDetails.Folded {
			switch id {
			case "properties", "fields", "ollie", "links", "wiki", "side_conversations", "sla", "satisfaction", "customer", "details":
				out.TicketDetails.Folded = append(out.TicketDetails.Folded, id)
			}
		}
	}
	return &out, nil
}
