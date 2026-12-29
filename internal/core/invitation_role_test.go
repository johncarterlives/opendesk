package core

import (
	"testing"

	"github.com/useopendesk/opendesk/internal/ids"
)

// An admin's invitation is the owner's alone, like an admin member: a members:write key, a
// settings:write key and another admin neither revoke, resend, copy, replace nor settle it.
func TestAdminInvitationIsTheOwners(t *testing.T) {
	f := newTeamFixture(t)
	admin, _ := f.e.memberOf(f.wid, "inviteadmin", "admin")
	members, _ := f.keyClient("members:write")
	settings, _ := f.keyClient("settings:read", "settings:write")

	account := ids.New()
	f.exec(`INSERT INTO collab_accounts (id, workspace_id, owner_id, provider, email, name, display_name, visibility, credentials_enc, status)
		VALUES ($1, $2, $3, 'imap', 'support@shared.test', 'Support', 'Support', 'shared', '\x00', 'active')`, account, f.wid, f.ownerID)
	invite := func(c *client, email, role string) resp {
		return c.do("POST", "/v1/invitations", map[string]any{"email": email, "role": role})
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		f.scalar(sql, &n, args...)
		return n
	}

	for name, c := range map[string]*client{"members key": members, "settings key": settings, "admin": admin} {
		for _, expired := range []bool{false, true} {
			email := uniqueEmail(t, "boss")
			inv := invite(f.owner, email, "admin")
			if inv.Status != 201 {
				t.Fatalf("invite an admin: %d %s", inv.Status, inv.Raw)
			}
			id := inv.str("id")
			f.exec(`INSERT INTO collab_invited_shares (account_id, invitation_id, workspace_id) VALUES ($1, $2, $3)`, account, id, f.wid)
			if expired {
				f.exec(`UPDATE invitations SET expires_at = now() - interval '1 day' WHERE id = $1`, id)
			} else {
				f.exec(`UPDATE invitations SET expires_at = now() + interval '1 day' WHERE id = $1`, id)
			}

			refused := map[string]resp{
				"revoke":  c.do("DELETE", "/v1/invitations/"+id, nil),
				"resend":  c.do("POST", "/v1/invitations/"+id+"/resend", nil),
				"link":    c.do("POST", "/v1/invitations/"+id+"/link", nil),
				"replace": invite(c, email, "agent"),
			}
			// Adding someone directly leaves an expired invitation alone, so only a live one is in its way.
			if !expired {
				refused["add"] = c.do("POST", "/v1/members", map[string]any{"email": email, "role": "agent"})
			}
			for action, r := range refused {
				if r.Status != 403 {
					t.Errorf("%s, expired %v: %s answered %d %s", name, expired, action, r.Status, r.Raw)
				}
			}

			// Nothing about it changed, and nobody was added.
			if n := count(`SELECT count(*) FROM invitations WHERE id = $1 AND role = 'admin' AND accepted_at IS NULL AND link_copied_at IS NULL
				AND expires_at < now() + interval '2 days'`, id); n != 1 {
				t.Errorf("%s, expired %v: the invitation changed", name, expired)
			}
			if n := count(`SELECT count(*) FROM invitations WHERE workspace_id = $1 AND email = $2`, f.wid, email); n != 1 {
				t.Errorf("%s, expired %v: %d invitations for the address", name, expired, n)
			}
			if n := count(`SELECT count(*) FROM collab_invited_shares WHERE invitation_id = $1`, id); n != 1 {
				t.Errorf("%s, expired %v: %d shared accounts on the invitation", name, expired, n)
			}
			if n := count(`SELECT count(*) FROM users WHERE email = $1`, email); n != 0 {
				t.Errorf("%s, expired %v: an account was made", name, expired)
			}
		}
	}

	// The owner still does all of it.
	email := uniqueEmail(t, "ownerboss")
	inv := invite(f.owner, email, "admin")
	for _, action := range []string{"resend", "link"} {
		if r := f.owner.do("POST", "/v1/invitations/"+inv.str("id")+"/"+action, nil); r.Status != 200 {
			t.Fatalf("owner %s: %d %s", action, r.Status, r.Raw)
		}
	}
	inv = invite(f.owner, email, "admin")
	if inv.Status != 201 {
		t.Fatalf("owner replaces: %d %s", inv.Status, inv.Raw)
	}
	if r := f.owner.do("DELETE", "/v1/invitations/"+inv.str("id"), nil); r.Status != 204 {
		t.Fatalf("owner revokes: %d %s", r.Status, r.Raw)
	}
	if inv = invite(f.owner, email, "admin"); inv.Status != 201 {
		t.Fatalf("owner invites again: %d %s", inv.Status, inv.Raw)
	}
	if r := f.owner.do("POST", "/v1/members", map[string]any{"email": email, "role": "agent"}); r.Status != 201 {
		t.Fatalf("owner adds directly: %d %s", r.Status, r.Raw)
	}

	// Agents' and viewers' invitations stay in an admin's reach.
	for name, c := range map[string]*client{"members key": members, "admin": admin} {
		email := uniqueEmail(t, "hire")
		if r := invite(f.owner, email, "viewer"); r.Status != 201 {
			t.Fatalf("invite: %d %s", r.Status, r.Raw)
		}
		again := invite(c, email, "agent")
		if again.Status != 201 {
			t.Fatalf("%s replaces: %d %s", name, again.Status, again.Raw)
		}
		if r := c.do("POST", "/v1/invitations/"+again.str("id")+"/resend", nil); r.Status != 200 {
			t.Fatalf("%s resends: %d %s", name, r.Status, r.Raw)
		}
		if r := c.do("DELETE", "/v1/invitations/"+again.str("id"), nil); r.Status != 204 {
			t.Fatalf("%s revokes: %d %s", name, r.Status, r.Raw)
		}
	}
}
