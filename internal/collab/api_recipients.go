package collab

import (
	"context"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"github.com/jackc/pgx/v5"

	"github.com/useopendesk/opendesk/internal/auth"
	"github.com/useopendesk/opendesk/internal/httpx"
)

// Recipient suggestions (contracts/collab.md "Recipient suggestions"): the addresses on the
// conversations in Sent that the caller sees, offered in To, Cc and Bcc as Gmail and Outlook
// offer people you have written to, contact or not.

const (
	recipientsLimit    = 8    // suggestions by default
	maxSuggestions     = 20   // and at most
	recipientsMinQuery = 2    // characters typed before anything is suggested
	recipientThreads   = 2000 // newest sent conversations read
	// maxHiddenRecipients bounds the addresses one member removes from their suggestions.
	maxHiddenRecipients = 1000
)

// MailRecipient is an address the caller's accounts have written with.
type MailRecipient struct {
	Email string `json:"email"`
	// Name is the newest name it has on those conversations ("" none).
	Name string `json:"name"`
	// Conversations counts the sent conversations it is on, among those read.
	Conversations int       `json:"conversations"`
	LastAt        time.Time `json:"last_at"`
}

// noReplySQL matches automated addresses nobody writes to, on the lower-case address x.
const noReplySQL = `x.email ~ '^(no-?reply|do-?not-?reply|mailer-daemon|postmaster)([+._@-]|$)'`

func (s *service) registerRecipientRoutes(api huma.API) {
	collabOp(api, huma.Operation{OperationID: "list-collab-recipients", Method: http.MethodGet, Path: "/v1/collab/recipients",
		Summary: "Addresses you have sent mail to, for To, Cc and Bcc"},
		func(ctx context.Context, in *struct {
			Q     string `query:"q" maxLength:"254" doc:"What was typed: the start of an address, its domain or a word of the name"`
			Limit int    `query:"limit" minimum:"0" maximum:"20" doc:"Suggestions (8)"`
		}) (*struct {
			Body struct {
				Data []MailRecipient `json:"data"`
			}
		}, error) {
			p, err := s.require(ctx, auth.RoleViewer)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			limit := in.Limit
			if limit <= 0 || limit > maxSuggestions {
				limit = recipientsLimit
			}
			out := &struct {
				Body struct {
					Data []MailRecipient `json:"data"`
				}
			}{}
			out.Body.Data, err = s.recipients(ctx, p, in.Q, limit)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			return out, nil
		})

	// Hiding is the member's own: it changes their suggestions and nothing anyone else sees,
	// nor anything at the provider.
	type hiddenInput struct {
		Email string `path:"email" maxLength:"254"`
	}
	setHidden := func(on bool) func(context.Context, *hiddenInput) (*struct{}, error) {
		return func(ctx context.Context, in *hiddenInput) (*struct{}, error) {
			p, err := s.require(ctx, auth.RoleViewer)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			addr := cleanAddress(in.Email)
			if addr == "" {
				return nil, httpx.Validation("Enter an email address.")
			}
			if err := s.hideRecipient(ctx, p, addr, on); err != nil {
				return nil, httpx.Wrap(err)
			}
			return nil, nil
		}
	}
	collabOp(api, huma.Operation{OperationID: "hide-collab-recipient", Method: http.MethodPut, Path: "/v1/collab/recipients/hidden/{email}",
		Summary: "Remove an address from my recipient suggestions", DefaultStatus: http.StatusNoContent}, setHidden(true))
	collabOp(api, huma.Operation{OperationID: "unhide-collab-recipient", Method: http.MethodDelete, Path: "/v1/collab/recipients/hidden/{email}",
		Summary: "Suggest an address I removed again", DefaultStatus: http.StatusNoContent}, setHidden(false))
}

// hideRecipient removes the address from the caller's suggestions (on) or brings it back.
// A member keeps at most maxHiddenRecipients; hiding one already hidden changes nothing.
func (s *service) hideRecipient(ctx context.Context, p *auth.Principal, addr string, on bool) error {
	pool := s.d.DB.Pool
	if !on {
		_, err := pool.Exec(ctx, `DELETE FROM collab_hidden_recipients WHERE workspace_id = $1 AND user_id = $2 AND email = $3`,
			p.WorkspaceID, p.UserID, addr)
		return err
	}
	tag, err := pool.Exec(ctx, `INSERT INTO collab_hidden_recipients (workspace_id, user_id, email)
		SELECT $1, $2, $3 WHERE (SELECT count(*) FROM collab_hidden_recipients WHERE workspace_id = $1 AND user_id = $2) < $4
		ON CONFLICT DO NOTHING`, p.WorkspaceID, p.UserID, addr, maxHiddenRecipients)
	if err != nil || tag.RowsAffected() > 0 {
		return err
	}
	var hidden bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM collab_hidden_recipients WHERE workspace_id = $1 AND user_id = $2 AND email = $3)`,
		p.WorkspaceID, p.UserID, addr).Scan(&hidden); err != nil || hidden {
		return err
	}
	return httpx.Validation("You have removed the most addresses from suggestions that opendesk keeps.")
}

// recipients lists the people on the newest conversations in Sent the caller sees whose
// address starts with q (or a word of it before the @, or its domain does) or whose name has
// a word starting with q. Each account's own addresses, trash, spam and automated addresses
// are left out. Newest first, then the most conversations.
func (s *service) recipients(ctx context.Context, p *auth.Principal, q string, limit int) ([]MailRecipient, error) {
	out := []MailRecipient{}
	q = strings.ToLower(strings.TrimSpace(q))
	if utf8.RuneCountInString(q) < recipientsMinQuery {
		return out, nil
	}
	re := regexp.QuoteMeta(q)
	rows, err := s.d.DB.Pool.Query(ctx, `WITH sent AS (
			SELECT t.account_id, t.participants, t.last_message_at FROM collab_threads t
			WHERE t.workspace_id = $1 AND t.folder_ids && `+roleSQL(RoleSent)+`
				AND NOT (t.folder_ids && `+roleSQL(RoleTrash, RoleSpam)+`) AND `+threadVisibleSQL("t", "$2")+`
			ORDER BY t.last_message_at DESC LIMIT $3
		), x AS (
			SELECT lower(trim(pp->>'email')) AS email, coalesce(pp->>'name', '') AS name, s.account_id, s.last_message_at AS at
			FROM sent s, jsonb_array_elements(s.participants) pp
		)
		SELECT x.email, coalesce((array_agg(x.name ORDER BY x.at DESC) FILTER (WHERE trim(x.name) <> ''))[1], ''),
			count(*), max(x.at)
		FROM x
		WHERE x.email LIKE '%@%'
			AND (x.email ~ ('^([^@]*[._+-])?' || $4) OR x.email ~ ('@' || $4) OR (' ' || lower(x.name)) LIKE $5)
			AND NOT `+noReplySQL+`
			AND NOT EXISTS (SELECT 1 FROM collab_accounts a WHERE a.id = x.account_id AND lower(a.email) = x.email)
			AND NOT EXISTS (SELECT 1 FROM collab_identities i WHERE i.account_id = x.account_id AND i.email = x.email)
			AND NOT EXISTS (SELECT 1 FROM collab_hidden_recipients h WHERE h.workspace_id = $1 AND h.user_id = $2 AND h.email = x.email)
		GROUP BY x.email
		ORDER BY max(x.at) DESC, count(*) DESC, x.email
		LIMIT $6`,
		p.WorkspaceID, p.UserID, recipientThreads, re, "% "+escapeLike(q)+"%", limit)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (MailRecipient, error) {
		var m MailRecipient
		err := r.Scan(&m.Email, &m.Name, &m.Conversations, &m.LastAt)
		m.Name = cleanName(m.Name)
		return m, err
	})
	if err != nil {
		return nil, err
	}
	return append(out, list...), nil
}
