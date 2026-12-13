package email

import (
	"html"
	"strings"
	"time"

	"golang.org/x/net/html/atom"
)

// The quote a reply carries of the message it answers (contracts/collab.md "Drafts" and
// "AI drafts"): the original's text, so the quote can be edited in another mail client, and
// only the headers that were visible on it. AI reply drafts saved through the API and the
// MCP draft tool build the same one here.

// QuotedMessage is the message a reply quotes; addresses as AddressText shows them.
type QuotedMessage struct {
	From    string
	To, Cc  []string
	Sent    time.Time
	Subject string
	Text    string
}

// AddressText shows an address as a quote's headers do: "Name <addr>", or the bare address.
func AddressText(name, addr string) string {
	if name != "" && !strings.EqualFold(name, addr) {
		return name + " <" + addr + ">"
	}
	return addr
}

// ReplyQuote is the HTML quote of m: a gmail_quote blockquote with its headers inside, so
// the composer and other mail clients keep and strip it as one block.
func ReplyQuote(m QuotedMessage) string {
	var quote strings.Builder
	quote.WriteString(`<blockquote class="gmail_quote"><p>----- Original Message -----<br>`)
	row := func(label, value string) {
		quote.WriteString(label + ": " + html.EscapeString(value) + "<br>")
	}
	row("From", m.From)
	row("Sent", m.Sent.Format(time.RFC1123Z))
	row("To", strings.Join(m.To, ", "))
	if len(m.Cc) > 0 {
		row("Cc", strings.Join(m.Cc, ", "))
	}
	row("Subject", m.Subject)
	quote.WriteString("</p>")
	quote.WriteString(textToHTML(m.Text))
	quote.WriteString("</blockquote>")
	return quote.String()
}

// SavedReplyQuote is the first gmail_quote blockquote of an HTML body, or "" when it has none.
func SavedReplyQuote(body string) string {
	if !strings.Contains(body, "gmail_quote") {
		return ""
	}
	doc := parseFragment(body)
	if doc == nil {
		return ""
	}
	for node := range doc.Descendants() {
		if node.DataAtom == atom.Blockquote && hasClass(node, "gmail_quote") {
			return render(node)
		}
	}
	return ""
}
