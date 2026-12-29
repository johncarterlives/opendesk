package core

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/collab"
)

func TestInvitationSetup(t *testing.T) {
	f := newTeamFixture(t)
	team, watch, changed, removed, secret := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	for id, role := range map[uuid.UUID]string{team: "lead", watch: "observer", changed: "member", removed: "member", secret: "member"} {
		f.exec(`INSERT INTO teams (id,workspace_id,name,private) VALUES ($1,$2,$3,$4)`, id, f.wid, id.String(), id == secret)
		f.exec(`INSERT INTO team_members (team_id,user_id,role) VALUES ($1,$2,$3)`, id, f.agentID, role)
	}
	f.exec(`UPDATE members SET max_open_tickets = 12, message_delete = 'all', signature_html = 'Personal signature'
		WHERE workspace_id = $1 AND user_id = $2`, f.wid, f.agentID)
	shared, personal, lost := uuid.New(), uuid.New(), uuid.New()
	f.exec(`INSERT INTO views (id,workspace_id,name,user_id,team_id) VALUES ($1,$4,'Support',NULL,$5),
		($2,$4,'My own',$6,NULL),($3,$4,'Changing',NULL,$7)`, shared, personal, lost, f.wid, team, f.agentID, changed)
	mail, private := uuid.New(), uuid.New()
	f.exec(`INSERT INTO collab_accounts (id,workspace_id,owner_id,provider,email,visibility) VALUES
		($1,$3,$4,'imap','shared@example.test','shared'),($2,$3,$4,'imap','mine@example.test','private')`, mail, private, f.wid, f.agentID)
	f.exec(`INSERT INTO collab_shares (id,workspace_id,account_id,team_id) VALUES ($1,$2,$3,$4)`, uuid.New(), f.wid, mail, team)
	prefs := collab.SidebarPrefs{
		Order: []string{"mail", "teams", "custom:secret", "inbox"}, MarkReadOnOpen: false, UnifiedInbox: true,
		Pinned: []collab.SidebarPin{{Kind: "view", ID: shared.String()}, {Kind: "view", ID: personal.String()}, {Kind: "view", ID: lost.String()},
			{Kind: "account", ID: mail.String()}, {Kind: "account", ID: private.String()}, {Kind: "team", ID: secret.String()}, {Kind: "box", ID: "drafts"}},
		Hidden: []string{"page:wiki", "view:" + personal.String()}, ExpandedAccounts: []string{mail.String(), private.String()},
		Badges:   map[string]string{"section:mail": "total", "account:" + private.String(): "none"},
		MailTabs: []string{"drafts", "inbox", "folder:" + private.String()},
		RowOrder: map[string][]string{"mail": {"box:drafts", "account:" + private.String()}},
		Sections: []collab.SidebarSection{{ID: "secret", Title: "Personal title"}}, Names: map[string]string{"section:mail": "My own label"},
	}
	f.exec(`INSERT INTO collab_sidebar_prefs (workspace_id,user_id,prefs) VALUES ($1,$2,$3)`, f.wid, f.agentID, prefs)
	invitee, email := f.e.signup("newteammate")
	uid := f.e.userID(email)
	setup := map[string]any{"from_user_id": f.agentID, "teams": []map[string]any{{"id": team, "role": "member"}, {"id": watch, "role": "observer"},
		{"id": changed, "role": "member"}, {"id": removed, "role": "member"}}, "sidebar": true, "max_open_tickets": 12}
	inv := f.owner.do("POST", "/v1/invitations", map[string]any{"email": email, "role": "agent", "setup": setup})
	if inv.Status != 201 {
		t.Fatalf("invite with reviewed setup: %d %s", inv.Status, inv.Raw)
	}
	var saved string
	f.scalar(`SELECT member_setup::text FROM invitations WHERE id=$1`, &saved, inv.str("id"))
	for _, s := range []string{"Personal title", "My own label", private.String(), personal.String(), secret.String(), "Personal signature"} {
		if strings.Contains(saved, s) {
			t.Fatalf("copied %q into the invitation", s)
		}
	}
	f.exec(`UPDATE teams SET private = true WHERE id=$1`, changed)
	f.exec(`DELETE FROM team_members WHERE team_id=$1 AND user_id=$2`, removed, f.agentID)
	f.exec(`UPDATE collab_sidebar_prefs SET prefs='{}' WHERE workspace_id=$1 AND user_id=$2`, f.wid, f.agentID)
	_, text := f.e.lastMail(email)
	token := tokenFromText(text, "/invite?token=")
	if r := invitee.do("POST", "/v1/invitations/accept", map[string]any{"token": token}); r.Status != 200 {
		t.Fatalf("accept: %d %s", r.Status, r.Raw)
	}
	var n int
	f.scalar(`SELECT count(*) FROM members WHERE workspace_id=$1 AND user_id=$2 AND role='agent' AND max_open_tickets=12 AND message_delete IS NULL AND signature_html=''`, &n, f.wid, uid)
	if n != 1 {
		t.Fatal("wrong member settings")
	}
	f.scalar(`SELECT count(*) FROM team_members WHERE user_id=$1`, &n, uid)
	if n != 2 {
		t.Fatalf("got %d team memberships", n)
	}
	f.scalar(`SELECT count(*) FROM team_members WHERE user_id=$1 AND ((team_id=$2 AND role='member') OR (team_id=$3 AND role='observer'))`, &n, uid, team, watch)
	if n != 2 {
		t.Fatal("team roles")
	}
	var raw []byte
	f.scalar(`SELECT prefs FROM collab_sidebar_prefs WHERE workspace_id=$1 AND user_id=$2`, &raw, f.wid, uid)
	var got collab.SidebarPrefs
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got.Order, []string{"mail", "teams", "inbox"}) || !slices.Equal(got.MailTabs, []string{"drafts", "inbox"}) ||
		!slices.Equal(got.Pinned, []collab.SidebarPin{prefs.Pinned[0], prefs.Pinned[3], prefs.Pinned[6]}) || !slices.Equal(got.Hidden, []string{"page:wiki"}) ||
		!slices.Equal(got.ExpandedAccounts, []string{mail.String()}) || !slices.Equal(got.RowOrder["mail"], []string{"box:drafts"}) ||
		len(got.Badges) != 1 || got.Badges["section:mail"] != "total" || got.MarkReadOnOpen || !got.UnifiedInbox {
		t.Fatalf("unexpected sidebar %s", raw)
	}
	f.scalar(`SELECT count(*) FROM invitations WHERE id=$1 AND member_setup IS NULL`, &n, inv.str("id"))
	if n != 1 {
		t.Fatal("accepted invitation retained the setup")
	}
}

func TestInvitationSetupGuards(t *testing.T) {
	f := newTeamFixture(t)
	private := f.privateTeam("Private", map[uuid.UUID]string{f.agentID: "member"})
	team := uuid.New()
	f.exec(`INSERT INTO teams(id,workspace_id,name) VALUES($1,$2,'Support')`, team, f.wid)
	f.exec(`INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'observer')`, team, f.agentID)
	makeInvite := func(email string, source, id uuid.UUID, role string) map[string]any {
		return map[string]any{"email": email, "role": "agent", "setup": map[string]any{"from_user_id": source, "teams": []map[string]any{{"id": id, "role": role}}, "sidebar": true}}
	}
	email := uniqueEmail(t, "staff")
	for _, tc := range []struct {
		source, id uuid.UUID
		role       string
		want       int
	}{
		{uuid.New(), team, "observer", 404}, {f.agentID, private, "member", 422}, {f.agentID, uuid.New(), "member", 422}, {f.agentID, team, "lead", 422},
		{f.agentID, team, "member", 422}, {f.otherID, team, "observer", 422},
	} {
		if r := f.owner.do("POST", "/v1/invitations", makeInvite(email, tc.source, tc.id, tc.role)); r.Status != tc.want {
			t.Fatalf("invalid setup: got %d want %d %s", r.Status, tc.want, r.Raw)
		}
	}
	body := makeInvite(email, f.agentID, team, "observer")
	if r := f.agent.do("POST", "/v1/invitations", body); r.Status != 403 {
		t.Fatalf("agent invite: %d", r.Status)
	}
	key, _ := f.keyClient("settings:write")
	if r := key.do("POST", "/v1/invitations", body); r.Status != 403 {
		t.Fatalf("key copying setup: %d", r.Status)
	}
	r := f.owner.do("POST", "/v1/invitations", body)
	if r.Status != 201 {
		t.Fatalf("invite: %d %s", r.Status, r.Raw)
	}
	f.exec(`UPDATE invitations SET expires_at=now()-interval '1 day' WHERE id=$1`, r.str("id"))
	if resend := f.owner.do("POST", "/v1/invitations/"+r.str("id")+"/resend", nil); resend.Status != 200 {
		t.Fatalf("resend: %d %s", resend.Status, resend.Raw)
	}
	var n int
	f.scalar(`SELECT count(*) FROM invitations WHERE id=$1 AND member_setup IS NULL`, &n, r.str("id"))
	if n != 1 {
		t.Fatal("expired setup revived")
	}
}

func TestAddingAnInvitedMemberAppliesTheirSetup(t *testing.T) {
	f := newTeamFixture(t)
	team := uuid.New()
	f.exec(`INSERT INTO teams(id,workspace_id,name) VALUES($1,$2,'Support')`, team, f.wid)
	f.exec(`INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'member')`, team, f.agentID)
	f.exec(`UPDATE members SET max_open_tickets = 12 WHERE workspace_id = $1 AND user_id = $2`, f.wid, f.agentID)
	key, _ := f.keyClient("members:write")
	for _, tc := range []struct {
		role, seat string
		capped     bool
	}{{"agent", "member", true}, {"viewer", "observer", false}} {
		email := uniqueEmail(t, tc.role)
		inv := f.owner.do("POST", "/v1/invitations", map[string]any{"email": email, "role": "agent", "setup": map[string]any{
			"from_user_id": f.agentID, "teams": []map[string]any{{"id": team, "role": "member"}}, "max_open_tickets": 12}})
		if inv.Status != 201 {
			t.Fatalf("invite: %d %s", inv.Status, inv.Raw)
		}
		if r := key.do("POST", "/v1/members", map[string]any{"email": email, "role": tc.role}); r.Status != 201 {
			t.Fatalf("add: %d %s", r.Status, r.Raw)
		}
		uid := f.e.userID(email)
		var n int
		f.scalar(`SELECT count(*) FROM team_members WHERE team_id=$1 AND user_id=$2 AND role=$3`, &n, team, uid, tc.seat)
		if n != 1 {
			t.Fatalf("added as %s: want a %s seat", tc.role, tc.seat)
		}
		f.scalar(`SELECT count(*) FROM members WHERE workspace_id=$1 AND user_id=$2 AND (max_open_tickets IS NOT DISTINCT FROM 12) = $3`, &n, f.wid, uid, tc.capped)
		if n != 1 {
			t.Fatalf("added as %s: wrong ticket limit", tc.role)
		}
		f.scalar(`SELECT count(*) FROM invitations WHERE id=$1 AND accepted_at IS NOT NULL AND member_setup IS NULL`, &n, inv.str("id"))
		if n != 1 {
			t.Fatal("settled invitation retained the setup")
		}
	}
}
