package collab

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/useopendesk/opendesk/internal/httpx"
	"github.com/useopendesk/opendesk/internal/ids"
	"github.com/useopendesk/opendesk/internal/jobs"
)

// Filing answered mail (contracts/collab.md "Filing answered mail"): an account may name a
// folder that the message an answer replies to moves to once the answer is sent. Only that
// message moves, and only from the inbox, so mail that arrived since stays where it is.
// Answers sent from opendesk file when the provider has taken them (any Undo send window has
// passed by then); answers sent elsewhere file when the sync brings them, if they were sent
// after the setting was turned on.

var errFileAnsweredFolder = httpx.Validation("Choose one of the account's own folders, other than the inbox, Sent, Drafts, Trash or Spam.")

// notFilingRoles are the special folders answered mail never moves to.
var notFilingRoles = []string{RoleInbox, RoleSent, RoleDrafts, RoleTrash, RoleSpam, RoleStarred, RoleImportant, RoleAll}

// fileAnsweredTarget checks the folder answered mail moves to: one of the account's folders
// (a label on Gmail), not a special one but Archive, and not an Outlook category. "" is off.
func (s *service) fileAnsweredTarget(ctx context.Context, a *accountRow, raw string) (*uuid.UUID, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	id, ok := ids.Parse(raw)
	if !ok {
		return nil, errFileAnsweredFolder
	}
	folders, err := loadFolders(ctx, s.d.DB.Pool, a.ID)
	if err != nil {
		return nil, httpx.Wrap(err)
	}
	for _, f := range folders {
		if f.ID != id {
			continue
		}
		if f.Role != nil && slices.Contains(notFilingRoles, *f.Role) {
			return nil, errFileAnsweredFolder
		}
		if a.Provider == ProviderMicrosoft && f.Kind == KindLabel {
			return nil, errMoveToCategory
		}
		return &f.ID, nil
	}
	return nil, errFileAnsweredFolder
}

// inSent reports folders that include the account's Sent folder.
func (p *pass) inSent(folderIDs []uuid.UUID) bool {
	sent := p.roleFolder(RoleSent)
	return sent != nil && slices.Contains(folderIDs, sent.ID)
}

func sameIDPtr(a, b *uuid.UUID) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// fileAnswered moves the message an answer of the account replies to (inReplyTo, a bare
// Message-ID) from the inbox to the account's filing folder, in opendesk in tx and at the
// provider by collab.apply after commit. sentAt is when the answer was sent; sentHere is an
// answer sent from opendesk. It does nothing when filing is off, the answer predates it,
// or the message is not in the inbox.
func (p *pass) fileAnswered(ctx context.Context, tx pgx.Tx, inReplyTo string, sentAt time.Time, sentHere bool) error {
	a := p.a
	if a.FileAnsweredFolderID == nil || inReplyTo == "" || p.quiet {
		return nil
	}
	// An answer synced from the provider files only when sent after filing was turned on, so
	// a first sync or a history import never moves mail answered long ago.
	if !sentHere && (a.FileAnsweredSince == nil || sentAt.Before(*a.FileAnsweredSince)) {
		return nil
	}
	var target *folderRow
	for _, f := range p.folders {
		if f.ID == *a.FileAnsweredFolderID {
			target = f
		}
	}
	inbox := p.roleFolder(RoleInbox)
	if target == nil || inbox == nil {
		return nil
	}
	rows, err := tx.Query(ctx, `SELECT `+storedColumns+` FROM collab_messages m
		WHERE m.account_id = $1 AND m.message_id = $2 AND NOT m.draft
			AND EXISTS (SELECT 1 FROM collab_message_folders mf WHERE mf.message_id = m.id AND mf.folder_id = $3)`,
		a.ID, inReplyTo, inbox.ID)
	if err != nil {
		return err
	}
	msgs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (*storedMsg, error) { return scanStored(r) })
	if err != nil || len(msgs) == 0 {
		return err
	}
	action := normalizeAction(ActionMove, target)
	roleID := func(role string) uuid.UUID {
		if f := p.roleFolder(role); f != nil {
			return f.ID
		}
		return uuid.Nil
	}
	labels := map[uuid.UUID]bool{}
	for _, f := range p.folders {
		if f.Kind == KindLabel {
			labels[f.ID] = true
		}
	}
	var threadIDs, messageIDs []uuid.UUID
	for _, m := range msgs {
		st := state{Unread: m.Unread, Starred: m.Starred, Draft: m.Draft, FolderIDs: slices.Clone(m.FolderIDs)}
		if a.Provider == ProviderGoogle {
			st.FolderIDs = gmailMove(st.FolderIDs, action, target, roleID)
		} else {
			st.FolderIDs = folderMove(st.FolderIDs, target.ID, func(id uuid.UUID) bool {
				return id == roleID(RoleSent) || id == roleID(RoleDrafts) || labels[id]
			})
		}
		if err := p.update(ctx, tx, m, st); err != nil {
			return err
		}
		messageIDs = append(messageIDs, m.ID)
		if !slices.Contains(threadIDs, m.ThreadID) {
			threadIDs = append(threadIDs, m.ThreadID)
		}
	}
	if p.s.d.Jobs == nil || a.Config.Demo {
		return nil // a demo account's mail is only here
	}
	args := jobs.CollabApplyArgs{WorkspaceID: a.WorkspaceID, AccountID: a.ID, ThreadIDs: threadIDs, MessageIDs: messageIDs, Action: action}
	if action == ActionMove {
		args.FolderID = &target.ID
	}
	_, err = p.s.d.Jobs.InsertTx(ctx, tx, args, &river.InsertOpts{Queue: jobs.QueueEmail, MaxAttempts: 8})
	return err
}
