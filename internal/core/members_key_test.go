package core

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/config"
	"github.com/useopendesk/opendesk/internal/ids"
)

// An API key with members:write provisions people with an admin's reach: it invites, changes
// and removes agents and viewers, never an owner or admin, and no other scope does.
func TestMembersWriteKey(t *testing.T) {
	f := newTeamFixture(t)
	_, adminID := f.e.memberOf(f.wid, "keyadmin", "admin")
	key, keyID := f.keyClient("members:write")
	settings, _ := f.keyClient("settings:read", "settings:write", "tickets:write")
	member := func(id uuid.UUID) string { return "/v1/members/" + id.String() }
	role := func(id uuid.UUID) string {
		t.Helper()
		var r string
		f.scalar(`SELECT COALESCE((SELECT role FROM members WHERE workspace_id = $1 AND user_id = $2), '')`, &r, f.wid, id)
		return r
	}

	// settings:write alone neither changes nor removes a member.
	if r := settings.do("PATCH", member(f.agentID), map[string]any{"role": "viewer"}); r.Status != 403 {
		t.Fatalf("settings key changed a role: %d %s", r.Status, r.Raw)
	}
	if r := settings.do("DELETE", member(f.agentID), nil); r.Status != 403 {
		t.Fatalf("settings key removed a member: %d %s", r.Status, r.Raw)
	}
	// members:write opens nothing else in the settings.
	for _, path := range []string{"/v1/teams", "/v1/audit-logs", "/v1/api-keys"} {
		if r := key.do("GET", path, nil); r.Status != 403 {
			t.Fatalf("members key read %s: %d %s", path, r.Status, r.Raw)
		}
	}

	if r := key.do("GET", "/v1/members", nil); r.Status != 200 || len(r.Body["data"].([]any)) != 5 {
		t.Fatalf("list: %d %s", r.Status, r.Raw)
	}

	// Owners and admins are out of reach, and so is making one.
	for name, id := range map[string]uuid.UUID{"owner": f.ownerID, "admin": adminID} {
		if r := key.do("PATCH", member(id), map[string]any{"role": "viewer"}); r.Status != 403 {
			t.Fatalf("changed the %s: %d %s", name, r.Status, r.Raw)
		}
		if r := key.do("DELETE", member(id), nil); r.Status != 403 {
			t.Fatalf("removed the %s: %d %s", name, r.Status, r.Raw)
		}
		if got := role(id); got != name {
			t.Fatalf("the %s is now %q", name, got)
		}
	}
	if r := key.do("PATCH", member(f.agentID), map[string]any{"role": "admin"}); r.Status != 403 {
		t.Fatalf("made an admin: %d %s", r.Status, r.Raw)
	}
	if r := key.do("POST", "/v1/invitations", map[string]any{"email": "boss@example.com", "role": "admin"}); r.Status != 403 {
		t.Fatalf("invited an admin: %d %s", r.Status, r.Raw)
	}

	// Someone of another workspace is not found.
	_, strangerEmail := f.e.signup("keystranger")
	if r := key.do("DELETE", member(f.e.userID(strangerEmail)), nil); r.Status != 404 {
		t.Fatalf("removed a stranger: %d %s", r.Status, r.Raw)
	}

	// Invitations: send, list, revoke. Their links stay with settings:write.
	inv := key.do("POST", "/v1/invitations", map[string]any{"email": "new.hire@example.com", "role": "agent"})
	if inv.Status != 201 {
		t.Fatalf("invite: %d %s", inv.Status, inv.Raw)
	}
	if r := key.do("GET", "/v1/invitations", nil); r.Status != 200 || len(r.Body["data"].([]any)) != 1 {
		t.Fatalf("invitations: %d %s", r.Status, r.Raw)
	}
	if r := key.do("POST", "/v1/invitations/"+inv.str("id")+"/link", nil); r.Status != 403 {
		t.Fatalf("copied a link: %d %s", r.Status, r.Raw)
	}
	if r := key.do("DELETE", "/v1/invitations/"+inv.str("id"), nil); r.Status != 204 {
		t.Fatalf("revoke: %d %s", r.Status, r.Raw)
	}

	// A role change, then removal: a private team's ticket is unassigned and access ends.
	team := f.privateTeam("Security", map[uuid.UUID]string{f.ownerID: "lead", f.agentID: "member"})
	ticket := f.ticket(&team, &f.agentID)
	if r := key.do("PATCH", member(f.otherID), map[string]any{"role": "viewer"}); r.Status != 200 || role(f.otherID) != "viewer" {
		t.Fatalf("change: %d %s", r.Status, r.Raw)
	}
	if r := f.agent.do("GET", "/v1/members", nil); r.Status != 200 {
		t.Fatalf("agent before: %d %s", r.Status, r.Raw)
	}
	if r := key.do("DELETE", member(f.agentID), nil); r.Status != 204 || role(f.agentID) != "" {
		t.Fatalf("remove: %d %s", r.Status, r.Raw)
	}
	// The workspace no longer resolves for them.
	if r := f.agent.do("GET", "/v1/members", nil); r.Status != 400 || r.str("code") != "workspace_required" {
		t.Fatalf("agent after: %d %s", r.Status, r.Raw)
	}
	if a := f.assignee(ticket); a != nil {
		t.Fatalf("ticket still assigned to %s", a)
	}

	// The audit log names the key.
	for _, action := range []string{"member.role_changed", "member.removed", "invitation.created", "invitation.revoked"} {
		var n int
		f.scalar(`SELECT count(*) FROM audit_logs WHERE workspace_id = $1 AND action = $2 AND actor_api_key_id = $3 AND actor_user_id IS NULL`, &n, f.wid, action, keyID)
		if n != 1 {
			t.Fatalf("%s logged %d times for the key", action, n)
		}
	}
}

// Another system adds people without an invitation: no email, no password, and only the
// address's owner gets in.
func TestAddMemberDirectly(t *testing.T) {
	f := newTeamFixture(t)
	ctx := context.Background()
	key, keyID := f.keyClient("members:write")
	settings, _ := f.keyClient("settings:read", "settings:write")
	tag := ids.New().String()
	email := "dana-" + tag + "@example.com"
	add := func(c *client, email, role string) resp {
		return c.do("POST", "/v1/members", map[string]any{"email": email, "name": "Dana Levi", "role": role})
	}

	for name, c := range map[string]*client{"settings key": settings, "agent": f.agent, "viewer": f.view} {
		if r := add(c, email, "agent"); r.Status != 403 {
			t.Fatalf("%s added a member: %d %s", name, r.Status, r.Raw)
		}
	}
	if r := add(key, email, "admin"); r.Status != 403 {
		t.Fatalf("a key added an admin: %d %s", r.Status, r.Raw)
	}
	if r := add(key, "not an address", "agent"); r.Status != 422 {
		t.Fatalf("bad address: %d %s", r.Status, r.Raw)
	}

	// A pending invitation is settled by adding them.
	if r := key.do("POST", "/v1/invitations", map[string]any{"email": email, "role": "viewer"}); r.Status != 201 {
		t.Fatalf("invite: %d %s", r.Status, r.Raw)
	}
	r := add(key, email, "agent")
	if r.Status != 201 || r.str("role") != "agent" {
		t.Fatalf("add: %d %s", r.Status, r.Raw)
	}
	uid := f.e.userID(email)
	var password, verified bool
	if err := f.e.d.DB.Pool.QueryRow(ctx, `SELECT password_hash IS NOT NULL, email_verified_at IS NOT NULL FROM users WHERE id = $1`, uid).Scan(&password, &verified); err != nil {
		t.Fatal(err)
	}
	if password || verified {
		t.Fatalf("new account: password %v, verified %v", password, verified)
	}
	var pending, logged int
	f.scalar(`SELECT count(*) FROM invitations WHERE workspace_id = $1 AND accepted_at IS NULL`, &pending, f.wid)
	f.scalar(`SELECT count(*) FROM audit_logs WHERE workspace_id = $1 AND action = 'member.added' AND actor_api_key_id = $2 AND entity_id = $3`, &logged, f.wid, keyID, uid)
	if pending != 0 || logged != 1 {
		t.Fatalf("%d invitations pending, logged %d times", pending, logged)
	}
	if r := add(key, email, "viewer"); r.Status != 409 || r.str("code") != "already_member" {
		t.Fatalf("again: %d %s", r.Status, r.Raw)
	}

	// Registering the address does not take the account over; a provider that did not verify
	// the address does not open it, one that did links to it and confirms it.
	if r := f.e.client().do("POST", "/v1/auth/register", map[string]any{"email": email, "name": "Mallory", "password": "a long enough passphrase 42"}); r.Status != 409 {
		t.Fatalf("register over it: %d %s", r.Status, r.Raw)
	}
	id := &fedIdentity{Provider: "oidc", Issuer: "https://id.example.com", Subject: tag, Email: email, Name: "Dana"}
	if _, code := f.e.s.resolveIdentity(ctx, id, "/inbox", "", reqInfo{}); code != "email_unverified" {
		t.Fatalf("unverified sign-in: %q", code)
	}
	id.EmailVerified = true
	if code, errCode := f.e.s.resolveIdentity(ctx, id, "/inbox", "", reqInfo{}); code == "" || errCode != "" {
		t.Fatalf("sign-in: %q", errCode)
	}
	var linked uuid.UUID
	if err := f.e.d.DB.Pool.QueryRow(ctx, `SELECT i.user_id, u.email_verified_at IS NOT NULL FROM identities i JOIN users u ON u.id = i.user_id
		WHERE i.issuer = $1 AND i.subject = $2`, id.Issuer, id.Subject).Scan(&linked, &verified); err != nil {
		t.Fatal(err)
	}
	if linked != uid || !verified {
		t.Fatalf("linked %s, verified %v", linked, verified)
	}

	// An existing account joins once its address is confirmed, and keeps its name.
	_, other := f.e.signup("directadd")
	before := f.e.userID(other)
	f.exec(`UPDATE users SET email_verified_at = NULL WHERE id = $1`, before)
	if r := add(f.owner, other, "agent"); r.Status != 409 || r.str("code") != "email_unverified" {
		t.Fatalf("add an unconfirmed account: %d %s", r.Status, r.Raw)
	}
	f.exec(`UPDATE users SET email_verified_at = now() WHERE id = $1`, before)
	var was, is string
	f.scalar(`SELECT name FROM users WHERE id = $1`, &was, before)
	if r := add(f.owner, other, "admin"); r.Status != 201 {
		t.Fatalf("add an existing account: %d %s", r.Status, r.Raw)
	}
	f.scalar(`SELECT name FROM users WHERE id = $1`, &is, before)
	if was != is {
		t.Fatalf("renamed %q to %q", was, is)
	}
}

// Where customers share the instance, people join by invitation only.
func TestAddMemberDirectlyOff(t *testing.T) {
	e := newEnv(t, func(c *config.Config) { c.MemberDirectAdd = false })
	owner, _ := e.signup("directoff")
	owner.workspace = owner.newWorkspace("Direct Off Co")
	email := "nobody-" + ids.New().String() + "@example.com"
	if r := owner.do("POST", "/v1/members", map[string]any{"email": email, "role": "agent"}); r.Status != 403 || r.str("code") != "direct_add_disabled" {
		t.Fatalf("add: %d %s", r.Status, r.Raw)
	}
	var n int
	if err := e.d.DB.Pool.QueryRow(context.Background(), `SELECT count(*) FROM users WHERE email = $1`, email).Scan(&n); err != nil || n != 0 {
		t.Fatalf("%d accounts made: %v", n, err)
	}
}
