package email

import (
	"errors"
	"net/http"
	"net/mail"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/domain"
	"github.com/useopendesk/opendesk/internal/helpdesk/hd"
)

func TestPublicAddr(t *testing.T) {
	for _, s := range []string{"10.0.0.1", "172.16.4.4", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
		"::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1"} {
		if publicAddr(netip.MustParseAddr(s)) {
			t.Errorf("%s treated as public", s)
		}
	}
	for _, s := range []string{"8.8.8.8", "142.250.1.108", "2a00:1450:4001::6d"} {
		if !publicAddr(netip.MustParseAddr(s)) {
			t.Errorf("%s treated as private", s)
		}
	}
	prod := &netGuard{}
	for _, h := range []string{"localhost", "db.internal", "printer.local", "10.0.0.2", "imap.example.com:993", "user@host", ""} {
		if prod.validHost(h) == nil {
			t.Errorf("validHost(%q) accepted", h)
		}
	}
	if err := prod.validHost("imap.example.com"); err != nil {
		t.Error(err)
	}
	if err := (&netGuard{allowPrivate: true}).validHost("localhost"); err != nil {
		t.Error("development allows local hosts")
	}
	if cfg := prod.tlsConfig("imap.example.com"); cfg.MinVersion < 0x0303 || cfg.InsecureSkipVerify || cfg.ServerName != "imap.example.com" {
		t.Error("TLS config must verify and require 1.2+")
	}
}

func TestXOAUTH2(t *testing.T) {
	mech, ir, err := (&xoauth2{user: "a@b.test", token: "tok"}).Start()
	if err != nil || mech != "XOAUTH2" || string(ir) != "user=a@b.test\x01auth=Bearer tok\x01\x01" {
		t.Fatalf("%s %q %v", mech, ir, err)
	}
}

func TestSplitRecipient(t *testing.T) {
	tok, tag, dom, ok := splitRecipient(" <Acme-AB12+T42@In.Test> ")
	if !ok || tok != "acme-ab12" || tag != "t42" || dom != "in.test" {
		t.Fatalf("%q %q %q %v", tok, tag, dom, ok)
	}
	for _, bad := range []string{"", "nobody", "@in.test", "x@", "+t1@in.test"} {
		if _, _, _, ok := splitRecipient(bad); ok {
			t.Errorf("%q accepted", bad)
		}
	}
	if n, ok := plusTicketNumber("t42"); !ok || n != 42 {
		t.Errorf("plusTicketNumber %d %v", n, ok)
	}
}

func TestSubjects(t *testing.T) {
	cases := map[string]string{
		"Re: RE: Fwd: Printer [#12]": "Printer",
		"AW: Drucker":                "Drucker",
		"  spaced   out ":            "spaced out",
	}
	for in, want := range cases {
		if got := baseSubject(in); got != want {
			t.Errorf("baseSubject(%q) = %q", in, got)
		}
	}
	if got := replySubject("Re: Printer [#12]", 12, true, true); got != "Re: Printer [#12]" {
		t.Errorf("replySubject %q", got)
	}
	if got := replySubject("", 3, false, true); got != "Your request [#3]" {
		t.Errorf("replySubject %q", got)
	}
	if got := replySubject("Re: Printer [#12]", 12, true, false); got != "Re: Printer" {
		t.Errorf("replySubject without the tag %q", got)
	}
	if got := autoSubject("", "Printer", "12", false); got != "Re: Printer" {
		t.Errorf("autoSubject without the tag %q", got)
	}
	if got := autoSubject("We got it", "Printer", "12", false); got != "We got it" {
		t.Errorf("autoSubject written %q", got)
	}
	if n, ok := subjectTicketNumber("Re: help [#77]"); !ok || n != 77 {
		t.Errorf("subjectTicketNumber %d %v", n, ok)
	}
}

func TestStripQuotesText(t *testing.T) {
	cases := []struct{ in, want string }{
		{"Thanks, that worked.\n\nOn Sat, Oct 10, 2026 at 9:00 AM Acme <help@acme.test> wrote:\n> old", "Thanks, that worked."},
		{"Merci\n\nLe sam. 10 oct. 2026 à 09:00, Acme <help@acme.test> a écrit :\n> vieux", "Merci"},
		{"Danke\n\nAm 10.10.2026 um 09:00 schrieb Acme <help@acme.test>:\n> alt", "Danke"},
		{"Yes\n\n-----Original Message-----\nFrom: Acme\nSent: today", "Yes"},
		{"Ok\n________________________________\nFrom: Acme <help@acme.test>\nSent: Saturday", "Ok"},
		{"Got it\n\n-- \nCarla\nCEO", "Got it"},
		{"Sure thing\n\nSent from my iPhone", "Sure thing"},
		{"Fine\n> quoted\n> more", "Fine"},
		{"Line one\n> inline quote\nmy answer", "Line one\n> inline quote\nmy answer"},
	}
	for _, c := range cases {
		got, cut := stripQuotesText(c.in)
		if got != c.want {
			t.Errorf("stripQuotesText(%q) = %q", c.in, got)
		}
		if cut != (got != strings.TrimSpace(c.in)) {
			t.Errorf("cut flag wrong for %q", c.in)
		}
	}
	// Nothing left means nothing is stripped.
	if got, cut := stripQuotesText("> all quoted"); cut || got != "> all quoted" {
		t.Errorf("all-quoted: %q %v", got, cut)
	}
}

func TestRenderBodyKeepsDesign(t *testing.T) {
	pm := &parsedMail{Subject: "Your receipt", HTML: `<html><head><style>.card{border-radius:8px}</style></head>` +
		`<body bgcolor="#f6f9fc" style="font-family:Arial"><table class="card" width="600" align="center"><tr><td style="padding:24px">Receipt #1221</td></tr></table></body></html>`}
	body := renderBody(pm, nil)
	for _, want := range []string{`<style>.card{border-radius:8px}</style>`, `<div style="background-color: #f6f9fc; font-family: Arial">`, `width="600"`, `padding: 24px`} {
		if !strings.Contains(body.html, want) {
			t.Errorf("missing %q in %s", want, body.html)
		}
	}
	if body.text != "Receipt #1221" {
		t.Errorf("text %q", body.text)
	}
}

func TestBuildMIMEHeaderInjection(t *testing.T) {
	m := &outMessage{
		From:      mail.Address{Name: "Eve\r\nBcc: victim@x.test", Address: "help@acme.test"},
		To:        []string{"carla@customer.test"},
		Subject:   "Hi\r\nBcc: victim@x.test",
		MessageID: "<m_1.t1@acme.test>",
		HTML:      "<p>Hello</p>",
		Text:      "Hello",
		Bcc:       []string{"secret@acme.test"},
	}
	raw, err := buildMIME(m, false)
	if err != nil {
		t.Fatal(err)
	}
	head, _, _ := strings.Cut(string(raw), "\r\n\r\n")
	for _, line := range strings.Split(head, "\r\n") {
		if strings.HasPrefix(strings.ToLower(line), "bcc:") {
			t.Fatalf("injected or leaked Bcc header: %q", line)
		}
	}
	if !strings.Contains(head, "Message-ID: <m_1.t1@acme.test>") || !strings.Contains(head, "multipart/alternative") {
		t.Fatalf("headers:\n%s", head)
	}
	raw, _ = buildMIME(m, true)
	if !strings.Contains(string(raw), "Bcc: <secret@acme.test>") {
		t.Fatal("Bcc missing when requested (Gmail API needs it in the MIME)")
	}
}

func TestKeptCopy(t *testing.T) {
	domain.Configure("http://api.test", testSecret) // as the test world does: attachment links are absolute
	id := "0b6f3c2e-8f4a-4d3b-9c1e-2a7d5e6f8a90"
	got := keptCopy(`<!doctype html><html><head><style>p{color:#111}</style></head><body><p onclick="x()">Hi<img src="cid:` + id + `@opendesk"></p><script>alert(1)</script><img src="cid:other@example.com"></body></html>`)
	for _, want := range []string{"<style>", "http://api.test/v1/attachments/" + id, "<p>Hi"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in %s", want, got)
		}
	}
	for _, bad := range []string{"<script", "onclick", "cid:" + id} {
		if strings.Contains(got, bad) {
			t.Errorf("kept %q in %s", bad, got)
		}
	}
	if keptCopy("  ") != "" {
		t.Error("nothing sent keeps nothing")
	}
}

// A forwarded email keeps its layout and its own inline images, now its copies'; the email
// policy still applies, its style sheets stay out, and no other link to our files goes.
func TestForwardedImages(t *testing.T) {
	domain.Configure("http://api.test", testSecret)
	orig, cp, other := uuid.New(), uuid.New(), uuid.New()
	stored := `<style>p{color:#111}</style><table width="600" bgcolor="#ffffff"><tr><td style="padding: 12px">` +
		`<p onclick="x()">Hi</p><img src="` + domain.AttachmentURL(orig) + `" width="200" alt="shot">` +
		`<img src="` + domain.AttachmentURL(other) + `"><img src="https://cdn.example.com/logo.png"><script>alert(1)</script>` +
		`<a href="javascript:alert(1)">bad</a></td></tr></table>`
	got := forwardedImages(hd.SanitizeForwardedEmail(stored), map[uuid.UUID]uuid.UUID{orig: cp})
	for _, want := range []string{`<table width="600" bgcolor="#ffffff">`, `<td style="padding: 12px">`, "<p>Hi</p>",
		`src="/v1/attachments/` + cp.String() + `"`, `src="https://cdn.example.com/logo.png"`} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in %s", want, got)
		}
	}
	for _, bad := range []string{"<style", "color:#111", "onclick", "<script", "javascript:", orig.String(), other.String(), "sig="} {
		if strings.Contains(got, bad) {
			t.Errorf("kept %q in %s", bad, got)
		}
	}
}

// Gmail's rate limit says when to try again; a send waits until a minute past it, within bounds.
func TestGmailRetryAt(t *testing.T) {
	now := time.Date(2026, 11, 24, 13, 21, 37, 0, time.UTC)
	body := []byte(`{"error":{"code":429,"message":"User-rate limit exceeded.  Retry after 2026-11-24T15:20:44.171Z (Mail sending)","status":"RESOURCE_EXHAUSTED"}}`)
	var se *sendError
	if err := providerFailure("Gmail", http.StatusTooManyRequests, body); !errors.As(err, &se) || se.permanent ||
		!se.retryAt.Equal(time.Date(2026, 11, 24, 15, 20, 44, 171e6, time.UTC)) {
		t.Fatalf("providerFailure %#v", err)
	}
	if err := providerFailure("Gmail", http.StatusServiceUnavailable, []byte(`{"error":{"message":"Backend Error"}}`)); !errors.As(err, &se) || !se.retryAt.IsZero() {
		t.Fatalf("no time given %#v", err)
	}
	at, _ := GmailRetryAt("Retry after 2026-11-24T15:20:44.171Z")
	if got := providerWait(at, now); got != time.Hour+59*time.Minute+7171*time.Millisecond+time.Minute {
		t.Fatalf("wait %v", got)
	}
	if got := providerWait(at, now.Add(3*time.Hour)); got != time.Minute {
		t.Fatalf("past %v", got)
	}
	if got := providerWait(at, now.Add(-24*time.Hour)); got != providerWaitMax {
		t.Fatalf("far %v", got)
	}
	if at, ok := GmailRetryAt("Retry after 2026-11-24T16:20:44+01:00"); !ok || !at.Equal(time.Date(2026, 11, 24, 15, 20, 44, 0, time.UTC)) {
		t.Fatalf("offset %v %v", at, ok)
	}
	for _, m := range []string{"Backend Error", "Retry after tomorrow", ""} {
		if _, ok := GmailRetryAt(m); ok {
			t.Fatalf("%q read as a time", m)
		}
	}
}

// foldedDiagnostic is how Google answers a full mailbox: folded over five lines, the reply
// code repeated on each, its trace at the end.
const foldedDiagnostic = "Diagnostic-Code: smtp; 550-5.7.1 The user you are attempting to contact has\r\n" +
	"    reached their Google storage 550-5.7.1 limit and cannot send or receive\r\n" +
	"    email. They must reduce 550-5.7.1 their storage under the limit to restore\r\n" +
	"    account and email 550-5.7.1 functionality. 550 5.7.1  - gcdp\r\n" +
	"    d75a77b69052e-55d789be540si127999731cf.224 - gsmtp\r\n"

// A delivery report keeps the server's whole answer, not only the first of the lines it is
// folded over, without the codes it repeats.
func TestBounceDiagnostic(t *testing.T) {
	for _, c := range []struct{ raw, want string }{
		{"Status: 5.7.1\r\n" + foldedDiagnostic + "\r\n--dsn--\r\n",
			"The user you are attempting to contact has reached their Google storage limit and cannot send or receive email. " +
				"They must reduce their storage under the limit to restore account and email functionality."},
		{"Diagnostic-Code: smtp; 550 5.1.1 The email account that you tried to reach does not exist.\r\n\r\n",
			"The email account that you tried to reach does not exist."},
		{"Diagnostic-Code: smtp; 550-5.1.1 The email account that you tried to reach does\r\n 550-5.1.1 not exist.\r\n" +
			" 550 5.1.1  https://support.google.com/mail/?p=NoSuchUser 41be03b00d2f7-b7a2f1e8c3asi4567890a.12 - gsmtp\r\n",
			"The email account that you tried to reach does not exist. https://support.google.com/mail/?p=NoSuchUser"},
		{"Diagnostic-Code: smtp; 552-Requested mail action aborted: exceeded storage allocation\r\n",
			"Requested mail action aborted: exceeded storage allocation"},
		{"Diagnostic-Code: smtp; 550 5.7.515 Access denied, sending domain EXAMPLE.COM doesn't meet the required authentication level.\r\n" +
			"Last-Attempt-Date: Tue, 24 Nov 2026 10:00:00 +0000\r\n", "Access denied, sending domain EXAMPLE.COM doesn't meet the required authentication level."},
		{"Diagnostic-Code: X-Postfix; Host or domain name not found. Name service error\r\n",
			"X-Postfix; Host or domain name not found. Name service error"},
		{"Diagnostic-Code: smtp; 550 5.1.1\r\n", ""},
		{"no report here", ""},
	} {
		if got := bounceDiagnostic([]byte(c.raw)); got != c.want {
			t.Errorf("bounceDiagnostic(%q)\n got %q\nwant %q", c.raw, got, c.want)
		}
	}
	long := "Diagnostic-Code: smtp; 550 " + strings.Repeat("word ", 200) + "\r\n"
	if got := bounceDiagnostic([]byte(long)); len([]rune(got)) != bounceDiagnosticMax {
		t.Errorf("long answer kept at %d characters", len([]rune(got)))
	}
	detail := bounceDetail([]byte("Final-Recipient: rfc822; full@customer.test\r\nStatus: 5.7.1\r\n" + foldedDiagnostic))
	if want := "The recipient's mail server returned the message: recipient full@customer.test; status 5.7.1; The user you"; !strings.HasPrefix(detail, want) ||
		!strings.HasSuffix(detail, "email functionality.") {
		t.Errorf("detail %q", detail)
	}
}
