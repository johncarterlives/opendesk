package mcpserver

import (
	"github.com/useopendesk/opendesk/internal/email"
)

// collabReplyQuote is the quote the API adds to a new AI reply draft (email.ReplyQuote), built
// from the message as the conversation shows it: a revision of an older draft saved without
// one gets it from the draft's reply target.
func collabReplyQuote(m *apiMailMessage) string {
	texts := func(list []mailAddress) []string {
		out := make([]string, len(list))
		for i, addr := range list {
			out[i] = addressText(addr)
		}
		return out
	}
	return email.ReplyQuote(email.QuotedMessage{From: addressText(m.From), To: texts(m.To), Cc: texts(m.Cc),
		Sent: m.SentAt, Subject: m.Subject, Text: m.BodyText})
}

func savedCollabReplyQuote(body string) string { return email.SavedReplyQuote(body) }
