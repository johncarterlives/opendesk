package email

import (
	"strings"
	"testing"

	"github.com/useopendesk/opendesk/internal/crypto"
	"github.com/useopendesk/opendesk/internal/domain"
)

// What the trusted receiving server says it did with a DMARC failure.
func TestDMARCNoAction(t *testing.T) {
	trusted := []string{"mx.in.test"}
	microsoft := []string{"", "mx.microsoft.com"}
	for _, c := range []struct {
		name, headers string
		trusted       []string
		want          bool
	}{
		{"google none", "Authentication-Results: mx.in.test; dkim=pass header.i=@x.onmicrosoft.com;\r\n" +
			" spf=pass (google.com: domain of a@x.test designates 192.0.2.1 as permitted sender);\r\n" +
			" dmarc=fail (p=NONE sp=NONE dis=NONE) header.from=x.test\r\n", trusted, true},
		{"subdomain policy reject, none applied", "Authentication-Results: mx.in.test; dmarc=fail (p=NONE sp=REJECT dis=NONE) header.from=x.test\r\n", trusted, true},
		{"arc header", "ARC-Authentication-Results: i=2; mx.in.test; dmarc=fail (p=NONE sp=NONE dis=NONE) header.from=x.test\r\n", trusted, true},
		{"arc pass beside it", "Authentication-Results: mx.in.test; arc=pass (i=1 spf=pass spfdomain=x.test; dkim=pass; dmarc=pass fromdomain=x.test);" +
			" dmarc=fail (p=NONE sp=NONE dis=NONE) header.from=x.test\r\n", trusted, true},
		{"microsoft none", "Authentication-Results: spf=fail (sender IP is 192.0.2.1) smtp.mailfrom=x.test; dkim=none (message not signed)\r\n" +
			" header.d=none;dmarc=fail action=none header.from=x.test;compauth=fail reason=001\r\n", microsoft, true},
		{"quarantined", "Authentication-Results: mx.in.test; dmarc=fail (p=QUARANTINE sp=NONE dis=QUARANTINE) header.from=x.test\r\n", trusted, false},
		{"microsoft reject override", "Authentication-Results: spf=fail smtp.mailfrom=x.test; dmarc=fail action=oreject header.from=x.test\r\n", microsoft, false},
		{"microsoft quarantine", "Authentication-Results: spf=fail smtp.mailfrom=x.test; dmarc=fail action=quarantine header.from=x.test\r\n", microsoft, false},
		{"dispositions disagree", "Authentication-Results: mx.in.test; dmarc=fail (p=REJECT dis=NONE) action=reject header.from=x.test\r\n", trusted, false},
		{"policy alone", "Authentication-Results: mx.in.test; dmarc=fail (p=none) header.from=x.test\r\n", trusted, false},
		{"nothing said", "Authentication-Results: mx.in.test; dmarc=fail header.from=x.test\r\n", trusted, false},
		{"pass", "Authentication-Results: mx.in.test; dmarc=pass (p=NONE dis=NONE) header.from=x.test\r\n", trusted, false},
		{"untrusted authserv-id", "Authentication-Results: other.test; dmarc=fail (p=NONE dis=NONE) header.from=x.test\r\n", trusted, false},
		{"nothing trusted", "Authentication-Results: mx.in.test; dmarc=fail (p=NONE dis=NONE) header.from=x.test\r\n", nil, false},
		{"in another result's comment", "Authentication-Results: mx.in.test; spf=fail (dmarc=fail dis=NONE);" +
			" dmarc=fail (p=REJECT dis=REJECT) header.from=x.test\r\n", trusted, false},
		{"in the sender's address", "Authentication-Results: mx.in.test; spf=pass smtp.mailfrom=\"a;dmarc=fail (dis=NONE)\"@x.test;" +
			" dmarc=fail (p=REJECT dis=REJECT) header.from=x.test\r\n", trusted, false},
		{"sender's own line below the server's", "Authentication-Results: mx.in.test; dmarc=fail (p=REJECT dis=REJECT) header.from=x.test\r\n" +
			"Authentication-Results: mx.in.test; dmarc=fail (p=NONE dis=NONE) header.from=x.test\r\n", trusted, false},
	} {
		raw := []byte(c.headers + "From: a@x.test\r\nSubject: s\r\n\r\nbody\r\n")
		if got := dmarcNoAction(raw, c.trusted); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

func TestClaimsOwnDomain(t *testing.T) {
	own := []string{"support@acme.test", "help@mail.shop.example", "acme.help@gmail.com"}
	for _, c := range []struct {
		sender string
		want   bool
	}{
		{"support@acme.test", true},
		{"ceo@acme.test", true},
		{"billing@eu.acme.test", true},
		{"orders@shop.example", true},
		{"acme.help@gmail.com", true},
		{"someone@gmail.com", false},
		{"jane@customer.test", false},
		{"no-domain", true},
	} {
		if got := claimsOwnDomain(own, c.sender); got != c.want {
			t.Errorf("claimsOwnDomain(%q) = %v, want %v", c.sender, got, c.want)
		}
	}
}

// A DMARC failure the receiving server took no action on opens a normal ticket, marked
// unverified and answered by nothing automatic; the customer's next reply reopens their
// ticket and runs the reply automations. A failure the server acted on, and mail claiming
// the workspace's own domain, stay spam.
func TestDMARCNoActionOpensTicket(t *testing.T) {
	w := newWorld(t)
	m := w.mailbox(InboundForwarding, OutboundSystem, func(m *mailboxRow, _ *credentials) {
		m.AutoReplyEnabled, m.AutoReplyHTML, m.AIAnswers = true, "<p>Thanks, we got your message.</p>", true
	})
	const none = "Authentication-Results: mx.in.test; dmarc=fail (p=NONE sp=NONE dis=NONE) header.from=customer.test\r\n"
	const acted = "Authentication-Results: mx.in.test; dmarc=fail (p=REJECT sp=REJECT dis=REJECT) header.from=customer.test\r\n"
	mail := func(auth, from, extra string) string {
		return auth + "From: Carla <" + from + ">\r\nTo: " + m.Email + "\r\nSubject: Where is my order\r\n" + extra +
			"Message-ID: <dm" + crypto.RandomString(8) + "@customer.test>\r\n\r\nHello\r\n"
	}

	// A verified sender gets the auto-reply: the mailbox answers.
	w.messageFor(w.receive(m, mail("", customer(), "")))
	autoReplies := w.jobCount("email.send_ticket_email", "", "")
	if autoReplies != 1 {
		t.Fatalf("auto-replies %d, want 1 for a verified sender", autoReplies)
	}

	from := customer()
	msg := w.messageFor(w.receive(m, mail(none, from, "")))
	tk := w.ticket(msg.TicketID)
	if tk.Spam || tk.Status != domain.StatusOpen {
		t.Fatalf("no action taken: spam %v status %s, want an open ticket", tk.Spam, tk.Status)
	}
	if w.count(`SELECT count(*) FROM messages WHERE id = $1 AND auth_failed AND no_auto_reply`, msg.ID) != 1 {
		t.Fatal("the message keeps the unverified mark and no automatic answer")
	}
	if n := w.jobCount("email.send_ticket_email", "", ""); n != autoReplies {
		t.Fatal("auto-reply queued for an unverified sender")
	}
	if n := w.jobCount("ai.email_answer", "", ""); n != 0 {
		t.Fatal("Ollie queued for an unverified sender")
	}
	// Its Reply-To, even at the sender's own organisation, is never where replies go.
	redirected := w.messageFor(w.receive(m, mail(none, customer(), "Reply-To: billing@customer.test\r\n")))
	lm, err := domain.LoadMessage(w.ctx, w.d.DB.Pool, w.wid, redirected.ID)
	if err != nil {
		t.Fatal(err)
	}
	if w.ticket(redirected.TicketID).Spam || !lm.AuthFailed || lm.ReplyAddress != "" {
		t.Fatalf("unverified Reply-To: spam %v, auth_failed %v, reply address %q", w.ticket(redirected.TicketID).Spam, lm.AuthFailed, lm.ReplyAddress)
	}

	// Their next reply reopens the ticket the team solved, and runs the reply automations.
	mustExec(t, w.d, `UPDATE tickets SET status = 'solved', solved_at = now() WHERE id = $1`, tk.ID)
	again := w.messageFor(w.receive(m, mail(none, from, "In-Reply-To: "+*msg.MsgID+"\r\n")))
	if got := w.ticket(tk.ID); again.TicketID != tk.ID || got.Status != domain.StatusOpen {
		t.Fatalf("reply: same ticket %v, status %s, want open", again.TicketID == tk.ID, got.Status)
	}
	if w.count(`SELECT count(*) FROM river_job WHERE kind = 'helpdesk.ticket_trigger' AND args->>'trigger' = 'customer_replied'
		AND args->>'ticket_id' = $1`, tk.ID.String()) != 1 {
		t.Fatal("customer_replied should run")
	}
	if w.count(`SELECT count(*) FROM messages WHERE id = $1 AND auth_failed AND no_auto_reply`, again.ID) != 1 {
		t.Fatal("the reply keeps the unverified mark")
	}
	if n := w.jobCount("ai.email_answer", "", ""); n != 0 {
		t.Fatal("Ollie queued for an unverified reply")
	}

	// A failure the server acted on stays spam.
	if !w.ticket(w.messageFor(w.receive(m, mail(acted, customer(), ""))).TicketID).Spam {
		t.Fatal("dis=REJECT: spam")
	}
	// Mail claiming the workspace's own mailbox, or another address at its domain, stays spam.
	ownNone := strings.ReplaceAll(none, "customer.test", "acme.test")
	for _, ours := range []string{m.Email, "ceo@acme.test"} {
		if !w.ticket(w.messageFor(w.receive(m, mail(ownNone, ours, ""))).TicketID).Spam {
			t.Fatalf("%s failing DMARC stays spam", ours)
		}
	}
}
