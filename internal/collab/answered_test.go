package collab

import (
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/useopendesk/opendesk/internal/ids"
	"github.com/useopendesk/opendesk/internal/jobs"
)

// userFolder adds a user folder to the account.
func (w *world) userFolder(a *accountRow, name string) *folderRow {
	w.t.Helper()
	id := ids.New()
	mustExec(w.t, w.d, `INSERT INTO collab_folders (id, workspace_id, account_id, remote_id, name, path, kind)
		VALUES ($1, $2, $3, $4, $4, $4, 'folder')`, id, w.wid, a.ID, name)
	f, err := scanFolder(w.d.DB.Pool.QueryRow(w.ctx, `SELECT `+folderColumns+` FROM collab_folders WHERE id = $1`, id))
	if err != nil {
		w.t.Fatal(err)
	}
	return f
}

func (w *world) folderIDsOf(mid uuid.UUID) []uuid.UUID {
	w.t.Helper()
	var out []uuid.UUID
	if err := w.d.DB.Pool.QueryRow(w.ctx, `SELECT coalesce(array_agg(folder_id), '{}') FROM collab_message_folders WHERE message_id = $1`, mid).Scan(&out); err != nil {
		w.t.Fatal(err)
	}
	return out
}

// fileJobs are the queued collab.apply jobs that file single messages.
func (w *world) fileJobs(a *accountRow) []jobs.CollabApplyArgs {
	w.t.Helper()
	rows, err := w.d.DB.Pool.Query(w.ctx, `SELECT args FROM river_job WHERE kind = 'collab.apply' AND args->>'account_id' = $1
		AND args ? 'message_ids' ORDER BY id`, a.ID.String())
	if err != nil {
		w.t.Fatal(err)
	}
	list, err := pgx.CollectRows(rows, pgx.RowTo[jobs.CollabApplyArgs])
	if err != nil {
		w.t.Fatal(err)
	}
	return list
}

func TestFileAnsweredSetting(t *testing.T) {
	w := newWorld(t)
	a := w.account(w.agent, ProviderMicrosoft, VisibilityShared, Audience{Everyone: true})
	done := w.userFolder(a, "Erledigt")
	category := ids.New()
	mustExec(t, w.d, `INSERT INTO collab_folders (id, workspace_id, account_id, remote_id, name, path, kind)
		VALUES ($1, $2, $3, 'category:Blue', 'Blue', 'Blue', 'label')`, category, w.wid, a.ID)
	srv := w.api(w.agent)
	path := srv.URL + "/v1/collab/accounts/" + a.ID.String()
	for _, bad := range []string{w.folder(a, RoleInbox).ID.String(), w.folder(a, RoleSent).ID.String(), category.String(), ids.New().String(), "nope"} {
		if st := doJSON(t, "PATCH", path, map[string]any{"file_answered_folder_id": bad}, nil); st != 422 {
			t.Fatalf("%s: %d", bad, st)
		}
	}
	var out MailAccount
	if st := doJSON(t, "PATCH", path, map[string]any{"file_answered_folder_id": done.ID.String()}, &out); st != 200 ||
		out.FileAnsweredFolderID == nil || *out.FileAnsweredFolderID != done.ID {
		t.Fatalf("set: %d %+v", st, out.FileAnsweredFolderID)
	}
	stored, _ := loadAccount(w.ctx, w.d.DB.Pool, w.wid, a.ID)
	if stored.FileAnsweredSince == nil {
		t.Fatal("since not recorded")
	}
	if st := doJSON(t, "PATCH", path, map[string]any{"file_answered_folder_id": w.folder(a, RoleArchive).ID.String()}, &out); st != 200 {
		t.Fatalf("archive: %d", st)
	}
	if st := doJSON(t, "PATCH", path, map[string]any{"file_answered_folder_id": ""}, &out); st != 200 || out.FileAnsweredFolderID != nil {
		t.Fatalf("off: %d %+v", st, out.FileAnsweredFolderID)
	}
	stored, _ = loadAccount(w.ctx, w.d.DB.Pool, w.wid, a.ID)
	if stored.FileAnsweredSince != nil {
		t.Fatal("since kept after turning off")
	}
}

// A reply sent from opendesk moves the message it answers, and only that one, out of the
// inbox; the customer's later email stays.
func TestFileAnsweredOnSend(t *testing.T) {
	w := newWorld(t)
	a := w.account(w.agent, ProviderMicrosoft, VisibilityShared, Audience{Everyone: true})
	inbox, sent := w.folder(a, RoleInbox), w.folder(a, RoleSent)
	done := w.userFolder(a, "Erledigt")
	tid, first := w.seedThread(a, "Quote", inbox)
	second := ids.New()
	mustExec(t, w.d, `INSERT INTO collab_messages (id, workspace_id, account_id, thread_id, remote_id, message_id, from_addr, to_addrs,
		subject, snippet, body_html, body_text, sent_at, unread) SELECT $1, workspace_id, account_id, thread_id, 'm-second', 'second@example.com',
		from_addr, to_addrs, subject, 'More', '<p>More</p>', 'More', sent_at + interval '1 minute', true FROM collab_messages WHERE id = $2`, second, first)
	mustExec(t, w.d, `INSERT INTO collab_message_folders (message_id, folder_id) VALUES ($1, $2)`, second, inbox.ID)
	fake := &fakeProvider{}
	w.useFake(fake)
	srv := w.api(w.agent)
	body := map[string]any{"account_id": a.ID, "mode": "reply", "message_id": first,
		"to": []string{"from@example.com"}, "subject": "Re: Quote", "body_html": "<p>Thanks</p>"}

	// Off: nothing moves.
	if st := doJSON(t, "POST", srv.URL+"/v1/collab/messages", body, nil); st != 200 {
		t.Fatalf("send: %d", st)
	}
	if got := w.folderIDsOf(first); !slices.Equal(got, []uuid.UUID{inbox.ID}) {
		t.Fatalf("filed while off: %v", got)
	}

	if st := doJSON(t, "PATCH", srv.URL+"/v1/collab/accounts/"+a.ID.String(), map[string]any{"file_answered_folder_id": done.ID.String()}, nil); st != 200 {
		t.Fatalf("set: %d", st)
	}
	var reply MailMessage
	if st := doJSON(t, "POST", srv.URL+"/v1/collab/messages", body, &reply); st != 200 || reply.ThreadID != tid {
		t.Fatalf("send: %d %+v", st, reply)
	}
	if got := w.folderIDsOf(first); !slices.Equal(got, []uuid.UUID{done.ID}) {
		t.Fatalf("answered message folders: %v", got)
	}
	if got := w.folderIDsOf(second); !slices.Equal(got, []uuid.UUID{inbox.ID}) {
		t.Fatalf("later message moved: %v", got)
	}
	if got := w.folderIDsOf(reply.ID); !slices.Equal(got, []uuid.UUID{sent.ID}) {
		t.Fatalf("reply folders: %v", got)
	}
	queued := w.fileJobs(a)
	if len(queued) != 1 || !slices.Equal(queued[0].MessageIDs, []uuid.UUID{first}) || queued[0].Action != ActionMove ||
		queued[0].FolderID == nil || *queued[0].FolderID != done.ID {
		t.Fatalf("queued: %+v", queued)
	}
	fresh, _ := loadAccount(w.ctx, w.d.DB.Pool, w.wid, a.ID)
	if err := w.s.applyAtProvider(w.ctx, fresh, queued[0]); err != nil {
		t.Fatal(err)
	}
	if len(fake.applied) != 1 || len(fake.applied[0].Messages) != 1 || fake.applied[0].Messages[0].RemoteID != "m-"+first.String() ||
		fake.applied[0].Target == nil || fake.applied[0].Target.RemoteID != "Erledigt" {
		t.Fatalf("at the provider: %+v", fake.applied)
	}

	// Answering it again finds it out of the inbox: nothing more is queued.
	if st := doJSON(t, "POST", srv.URL+"/v1/collab/messages", body, nil); st != 200 {
		t.Fatalf("send again: %d", st)
	}
	if n := len(w.fileJobs(a)); n != 1 {
		t.Fatalf("queued again: %d", n)
	}
}

// A reply sent from the provider's own app files when the sync brings it, only when it was
// sent after filing was turned on.
func TestFileAnsweredOnSync(t *testing.T) {
	w := newWorld(t)
	a := w.account(w.agent, ProviderMicrosoft, VisibilityPrivate, Audience{})
	inbox, sent := w.folder(a, RoleInbox), w.folder(a, RoleSent)
	done := w.userFolder(a, "Done")
	since := time.Now().Add(-time.Hour).UTC().Truncate(time.Second)
	mustExec(t, w.d, `UPDATE collab_accounts SET file_answered_folder_id = $2, file_answered_since = $3 WHERE id = $1`, a.ID, done.ID, since)
	a, _ = loadAccount(w.ctx, w.d.DB.Pool, w.wid, a.ID)
	_, old := w.seedThread(a, "Old", inbox)
	_, fresh := w.seedThread(a, "Fresh", inbox)

	p, err := w.s.newPass(w.ctx, w.d.DB.Pool, a)
	if err != nil {
		t.Fatal(err)
	}
	insert := func(remote, inReplyTo string, at time.Time) {
		t.Helper()
		err := p.batch(w.ctx, func(tx pgx.Tx) error {
			_, err := p.insert(w.ctx, tx, &newMessage{RemoteID: remote, Raw: testMail{from: a.Email, to: "from@example.com", subject: "Re",
				msgID: remote + "@acme.test", inReplyTo: inReplyTo, body: "Answer", date: at}.raw(), Date: at, State: state{FolderIDs: []uuid.UUID{sent.ID}}})
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	insert("before", old.String()+"@example.com", since.Add(-time.Minute))
	insert("after", fresh.String()+"@example.com", since.Add(time.Minute))
	if got := w.folderIDsOf(old); !slices.Equal(got, []uuid.UUID{inbox.ID}) {
		t.Fatalf("answered before filing was on, moved: %v", got)
	}
	if got := w.folderIDsOf(fresh); !slices.Equal(got, []uuid.UUID{done.ID}) {
		t.Fatalf("answered after, folders: %v", got)
	}
	if q := w.fileJobs(a); len(q) != 1 || !slices.Equal(q[0].MessageIDs, []uuid.UUID{fresh}) {
		t.Fatalf("queued: %+v", q)
	}
}
