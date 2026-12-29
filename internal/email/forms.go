package email

import (
	"context"
	"regexp"
	"strings"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/httpx"
)

// Website contact forms (contracts/api.md "Inbound email"). A form sends From an address
// of the website with the visitor in Reply-To. A mailbox lists the form addresses it
// trusts; mail from one of them that passed sender authentication is from the visitor.

const maxFormSenders = 50

var formDomainRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)

// publicMailDomains are providers anyone can sign up to: a domain entry for one of them
// would let any of their users write as any visitor. List the exact address instead.
var publicMailDomains = map[string]bool{
	"gmail.com": true, "googlemail.com": true, "outlook.com": true, "hotmail.com": true, "live.com": true,
	"msn.com": true, "yahoo.com": true, "ymail.com": true, "icloud.com": true, "me.com": true, "mac.com": true,
	"aol.com": true, "proton.me": true, "protonmail.com": true, "pm.me": true, "gmx.com": true, "gmx.net": true,
	"mail.com": true, "yandex.com": true, "yandex.ru": true, "zoho.com": true, "fastmail.com": true,
}

// cleanFormSenders normalizes trusted_form_senders: at most 50 distinct entries, each an
// email address or "@domain", lowercased. A domain entry cannot be a public email
// provider, and no entry can be the mailbox's own address or one of its aliases.
func cleanFormSenders(list []string, own []string) ([]string, error) {
	if len(list) > maxFormSenders {
		return nil, httpx.Validation("A mailbox can trust at most 50 form senders.")
	}
	out := make([]string, 0, len(list))
	seen := map[string]bool{}
	for _, e := range list {
		e = strings.ToLower(strings.TrimSpace(e))
		if d, ok := strings.CutPrefix(e, "@"); ok {
			if !formDomainRe.MatchString(d) || len(d) > 253 {
				return nil, httpx.Validation("Enter form senders as an email address or @domain.")
			}
			if publicMailDomains[d] {
				return nil, httpx.Validation("@" + d + " is a public email provider: enter the form's exact address instead.")
			}
		} else if !validAddress(e) {
			return nil, httpx.Validation("Enter form senders as an email address or @domain.")
		}
		if slicesContainsFold(own, e) {
			return nil, httpx.Validation("A form sender cannot be the mailbox's own address or one of its aliases.")
		}
		if seen[e] {
			continue
		}
		seen[e] = true
		out = append(out, e)
	}
	return out, nil
}

// formSenderTrusted reports whether from matches an entry: the exact address, or an
// "@domain" entry for its domain (not its subdomains).
func formSenderTrusted(list []string, from string) bool {
	from = strings.ToLower(strings.TrimSpace(from))
	if from == "" {
		return false
	}
	dom := "@" + emailDomain(from)
	for _, e := range list {
		if e == from || strings.HasPrefix(e, "@") && e == dom {
			return true
		}
	}
	return false
}

// formVisitorOK reports whether a form's Reply-To may stand for the visitor: a valid
// address that is not one of the workspace's own addresses or on the inbound forwarding
// domain.
func (s *service) formVisitorOK(visitor string, own []string) bool {
	return visitor != "" && validAddress(visitor) && !slicesContainsFold(own, visitor) &&
		!strings.EqualFold(emailDomain(visitor), s.inboundDomain())
}

// siteMailerRe is the X-Mailer of what websites send their own mail with, never of a mail
// client or webmail a person writes in: PHPMailer (WordPress and most PHP sites), the
// WordPress mail plugins, Drupal, Nodemailer and PHP's own mail().
var siteMailerRe = regexp.MustCompile(`(?i)^\s*(PHPMailer|WPMailSMTP|Postman SMTP|Drupal|nodemailer|PHP/\d)`)

// ownFormVisitor is the visitor of a website form that sends From one of the workspace's
// own addresses, or "". The mail of a teammate, whose Reply-To may be anything, comes from
// the same addresses, so only a message that says it is a form's counts: a website's
// software sent it (siteMailerRe), it answers nothing, and it reports the Reply-To address
// in its text, as a form does with what the visitor entered. The address is never one of
// the workspace's own, at its own domain, or one a teammate signs in with.
func (s *service) ownFormVisitor(ctx context.Context, wid uuid.UUID, pm *parsedMail, own []string) (string, error) {
	visitor := pm.replyTo()
	if !s.formVisitorOK(visitor, own) || claimsOwnDomain(own, visitor) || pm.InReplyTo != "" || len(pm.References) > 0 ||
		!siteMailerRe.MatchString(pm.header("X-Mailer")) || !namesAddress(pm, visitor) {
		return "", nil
	}
	var teammate bool
	err := s.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM members mb JOIN users u ON u.id = mb.user_id WHERE mb.workspace_id = $1 AND u.email = $2)`, wid, visitor).Scan(&teammate)
	if err != nil || teammate {
		return "", err
	}
	return visitor, nil
}

// namesAddress reports addr written out in the message, not as part of a longer address.
func namesAddress(pm *parsedMail, addr string) bool {
	re := regexp.MustCompile(`(?i)(^|[^\w.+%-])` + regexp.QuoteMeta(addr) + `($|[^\w-])`)
	return re.MatchString(pm.Text) || re.MatchString(pm.HTML)
}

// PublicMailDomain reports a provider anyone can sign up to (gmail.com, outlook.com and the like):
// its users have nothing in common but the provider.
func PublicMailDomain(d string) bool { return publicMailDomains[strings.ToLower(d)] }
