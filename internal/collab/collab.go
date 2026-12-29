// Package collab is the Collab area (contracts/collab.md): members' own mail accounts
// (Google, Microsoft, IMAP), private or shared, synced both ways and read and handled in
// opendesk like a mailbox, with conversations shared, assigned and discussed on their own.
// It is the collab plan's: every route but GET /v1/collab and the member's sidebar
// (/v1/collab/sidebar) needs effective workspace Mail availability.
package collab

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/danielgtaylor/huma/v2"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/riverqueue/river"

	"github.com/useopendesk/opendesk/internal/auth"
	"github.com/useopendesk/opendesk/internal/db"
	"github.com/useopendesk/opendesk/internal/deps"
	"github.com/useopendesk/opendesk/internal/email"
	"github.com/useopendesk/opendesk/internal/jobs"
	"github.com/useopendesk/opendesk/internal/mailsource"
	"github.com/useopendesk/opendesk/internal/products"
)

// Limits (contracts/collab.md "Sync").
const (
	initialWindow   = 30 * 24 * time.Hour // the first sync imports this much mail
	initialMax      = 500                 // and at most this many messages per account
	maxFolders      = 200                 // folders and labels kept per account
	maxIMAPFolders  = 30                  // IMAP folders synced
	maxRawBytes     = mailsource.MaxBytes // a larger message is skipped
	maxSendBytes    = 25 << 20            // files on one sent message
	maxRecipients   = 100                 // on one sent message
	activeInterval  = time.Minute         // sync interval while someone with access is active
	idleInterval    = 10 * time.Minute    // otherwise
	activeWindow    = 30 * time.Minute    // "active": seen in the app this recently
	providerTimeout = 60 * time.Second    // one provider HTTP call
	sessionTimeout  = 4 * time.Minute     // one IMAP or SMTP session
)

// service is the Collab area. It is cheap to construct and holds no per-request state.
type service struct {
	d     *deps.Deps
	log   *slog.Logger
	guard *email.Guard
	http  *http.Client

	// Provider endpoints, replaced in tests.
	gmailBase string // https://gmail.googleapis.com
	graphBase string // https://graph.microsoft.com/v1.0
	oauth     map[string]*oauthClient

	// newProvider builds the provider client of an account; tests replace it.
	newProvider func(ctx context.Context, a *accountRow) (Provider, error)

	// tickets is ticket email, for replies on tickets sent from an account ("Answering tickets").
	tickets *email.TicketMail
	// handover makes ticket mailboxes of accounts ("Using an account for tickets").
	handover *email.Handover

	// mailAI sorts mail into categories and suggests them ("Categories"); tests replace it.
	mailAI mailAI

	// busyWaits are the waits before asking a busy provider again (rest.go); tests shorten them.
	busyWaits []time.Duration

	// paceLimits pace each account's provider calls (rest.go); paced holds each account's.
	paceLimits map[string]paceLimit
	paceMu     sync.Mutex
	paced      map[uuid.UUID]*pace

	// pushKeys verify Gmail push tokens (push.go); tests replace them.
	pushKeys oidc.KeySet
}

func newService(d *deps.Deps) *service {
	s := &service{
		d:          d,
		log:        d.Log.With("area", "collab"),
		guard:      email.NewGuard(d.Cfg.Env == "development"),
		http:       &http.Client{Timeout: providerTimeout},
		gmailBase:  "https://gmail.googleapis.com",
		graphBase:  "https://graph.microsoft.com/v1.0",
		busyWaits:  []time.Duration{time.Second, 4 * time.Second},
		paceLimits: providerPaces,
		paced:      map[uuid.UUID]*pace{},
	}
	s.oauth = oauthClients(d.Cfg)
	s.newProvider = s.defaultProvider
	s.tickets = email.NewTicketMail(d)
	s.handover = email.NewHandover(d)
	s.mailAI = mailAIFor(d)
	return s
}

// Register adds this area's routes.
func Register(d *deps.Deps, api huma.API, r chi.Router) {
	s := newService(d)
	s.registerStatusRoutes(api)
	s.registerAccountRoutes(api)
	s.registerHistoryRoutes(api)
	s.registerSettingsRoutes(api)
	s.registerConnectRoutes(api, r)
	s.registerFolderRoutes(api)
	s.registerOrganizationRoutes(api)
	s.registerThreadRoutes(api)
	s.registerPeopleRoutes(api)
	s.registerRecipientRoutes(api)
	s.registerSendRoutes(api)
	s.registerDraftRoutes(api)
	s.registerQueueRoutes(api)
	s.registerOutcomeRoutes(api)
	s.registerCommentRoutes(api)
	s.registerFollowRoutes(api)
	s.registerFollowUpRoutes(api)
	s.registerDetailRoutes(api)
	s.registerSidebarRoutes(api)
	s.registerCategoryRoutes(api)
	s.registerHandoverRoutes(api)
	r.Get("/v1/collab/attachments/{message_id}/{index}", s.attachmentHandler)
	r.Post(gmailPushPath, s.gmailPush)
	d.Overview.MailCounts = s.overviewCounts
}

// overviewCounts is GET /v1/collab/counts for one workspace of the caller's overview, or
// nil when that workspace has no Collab.
func (s *service) overviewCounts(ctx context.Context, p *auth.Principal) (any, error) {
	if p.Kind != auth.KindUser || p.Assistant || p.GrantID != uuid.Nil {
		return nil, nil
	}
	if err := products.RequireMail(ctx, s.d.DB.Pool, s.d.Plan, s.d.Cfg.Collab, p.WorkspaceID); err != nil {
		var disabled *products.DisabledError
		if errors.As(err, &disabled) {
			return nil, nil
		}
		return nil, err
	}
	return s.counts(ctx, s.d.DB.Pool, p)
}

// RegisterWorkers adds this area's River workers.
func RegisterWorkers(d *deps.Deps, w *river.Workers) {
	s := newService(d)
	river.AddWorker(w, &syncDueWorker{s: s})
	river.AddWorker(w, &syncAccountWorker{s: s})
	river.AddWorker(w, &applyWorker{s: s})
	river.AddWorker(w, &cleanupWorker{s: s})
	river.AddWorker(w, &sendTicketReplyWorker{s: s})
	river.AddWorker(w, &ticketAnswerWorker{s: s})
	river.AddWorker(w, &categorizeWorker{s: s})
	river.AddWorker(w, &snoozeWakeWorker{s: s})
	river.AddWorker(w, &followUpDueWorker{s: s})
	river.AddWorker(w, &followUpSendWorker{s: s})
}

// Periodic returns this area's scheduled jobs: every minute, queue a sync for each due
// account, wake passed snoozes and send due follow-ups; every hour, clean up.
func Periodic(d *deps.Deps) []*river.PeriodicJob {
	return []*river.PeriodicJob{
		river.NewPeriodicJob(river.PeriodicInterval(time.Minute), func() (river.JobArgs, *river.InsertOpts) {
			return syncDueArgs{}, &river.InsertOpts{Queue: jobs.QueueEmail, MaxAttempts: 1,
				UniqueOpts: river.UniqueOpts{ByPeriod: time.Minute}}
		}, &river.PeriodicJobOpts{RunOnStart: true}),
		river.NewPeriodicJob(river.PeriodicInterval(time.Minute), func() (river.JobArgs, *river.InsertOpts) {
			return snoozeWakeArgs{}, &river.InsertOpts{MaxAttempts: 3, UniqueOpts: river.UniqueOpts{ByPeriod: time.Minute}}
		}, &river.PeriodicJobOpts{RunOnStart: true, ID: snoozeWakeArgs{}.Kind()}),
		river.NewPeriodicJob(river.PeriodicInterval(time.Minute), func() (river.JobArgs, *river.InsertOpts) {
			return followUpDueArgs{}, &river.InsertOpts{MaxAttempts: 3, UniqueOpts: river.UniqueOpts{ByPeriod: time.Minute}}
		}, &river.PeriodicJobOpts{RunOnStart: true, ID: followUpDueArgs{}.Kind()}),
		river.NewPeriodicJob(river.PeriodicInterval(time.Hour), func() (river.JobArgs, *river.InsertOpts) {
			return jobs.CollabCleanupArgs{}, &river.InsertOpts{MaxAttempts: 3, UniqueOpts: river.UniqueOpts{ByPeriod: time.Hour}}
		}, nil),
	}
}

// Background runs nothing: Collab works through jobs.
func Background(context.Context, *deps.Deps) {}

// require is the gate of every Collab route but GET /v1/collab and the sidebar: a member
// (see member) of a workspace that has Collab.
func (s *service) require(ctx context.Context, min auth.Role) (*auth.Principal, error) {
	p, err := s.member(ctx, min)
	if err != nil {
		return nil, err
	}
	if err := products.RequireMail(ctx, s.d.DB.Pool, s.d.Plan, s.d.Cfg.Collab, p.WorkspaceID); err != nil {
		return nil, err
	}
	return p, nil
}

// member is a signed-in member of the workspace: never an API key, an AI client or the
// assistant. Alone it gates the routes every member has with or without Collab: whether
// Collab is on, and the member's own sidebar.
func (s *service) member(ctx context.Context, min auth.Role) (*auth.Principal, error) {
	p, err := auth.RequireWorkspace(ctx, min, "")
	if err != nil {
		return nil, err
	}
	if p.Kind != auth.KindUser || p.Assistant || p.ViaAssistant || p.GrantID != uuid.Nil {
		return nil, auth.ErrForbidden
	}
	return p, nil
}

// requireDrafter allows members and keys explicitly granted access to draft replies.
func (s *service) requireDrafter(ctx context.Context, min auth.Role) (*auth.Principal, error) {
	if p := auth.FromContext(ctx); p != nil && p.Kind == auth.KindAPIKey {
		member, _, err := s.collabKeyMember(ctx, s.d.DB.Pool, min, auth.ScopeCollabDraft, false)
		return member, err
	}
	return s.require(ctx, min)
}

// collabKeyMember resolves a key to its creator's current role. Writes can hold the
// key and membership until the resulting transaction commits.
func (s *service) collabKeyMember(ctx context.Context, q db.Querier, min auth.Role, scope string, lock bool) (*auth.Principal, []uuid.UUID, error) {
	p, err := auth.RequireWorkspace(ctx, min, scope)
	if err != nil {
		return nil, nil, err
	}
	if p.Kind != auth.KindAPIKey {
		return nil, nil, auth.ErrForbidden
	}
	if err := products.RequireMail(ctx, q, s.d.Plan, s.d.Cfg.Collab, p.WorkspaceID); err != nil {
		return nil, nil, err
	}
	query := `SELECT m.user_id, m.role, k.mail_account_ids FROM api_keys k
		JOIN members m ON m.workspace_id = k.workspace_id AND m.user_id = k.created_by
		JOIN users u ON u.id = m.user_id AND u.suspended_at IS NULL
		WHERE k.id = $1 AND k.workspace_id = $2 AND k.revoked_at IS NULL
		AND (k.expires_at IS NULL OR k.expires_at > now()) AND $3 = ANY(k.scopes)`
	if lock {
		query += " FOR SHARE OF k, m, u"
	}
	var member uuid.UUID
	var role string
	accounts := []uuid.UUID{}
	err = q.QueryRow(ctx, query, p.APIKeyID, p.WorkspaceID, scope).Scan(&member, &role, &accounts)
	if db.IsNotFound(err) || (err == nil && !auth.Role(role).AtLeast(min)) {
		return nil, nil, auth.ErrForbidden
	}
	if err != nil {
		return nil, nil, err
	}
	return &auth.Principal{Kind: auth.KindUser, UserID: member, Role: auth.Role(role), WorkspaceID: p.WorkspaceID,
		APIKeyID: p.APIKeyID, Scopes: p.Scopes, IP: p.IP, UserAgent: p.UserAgent, ResolvedAt: p.ResolvedAt}, accounts, nil
}

// viaAIClient reports a request an AI credential makes as a member (requireDrafter).
func viaAIClient(p *auth.Principal) bool { return p.Kind == auth.KindUser && p.APIKeyID != uuid.Nil }
