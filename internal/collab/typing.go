package collab

import (
	"context"
	"net/http"
	"slices"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"

	"github.com/useopendesk/opendesk/internal/auth"
	"github.com/useopendesk/opendesk/internal/events"
	"github.com/useopendesk/opendesk/internal/httpx"
)

// Typing is ephemeral. Only the people who can see this conversation receive it.
func (s *service) registerTyping(api huma.API) {
	collabOp(api, huma.Operation{OperationID: "collab-typing", Method: http.MethodPost, Path: "/v1/collab/threads/{id}/typing",
		Summary: "Show teammates you are writing a reply", DefaultStatus: http.StatusNoContent},
		func(ctx context.Context, in *struct {
			ID   string `path:"id"`
			Body struct {
				Active bool `json:"active"`
			}
		}) (*struct{}, error) {
			p, err := s.require(ctx, auth.RoleAgent)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			id, err := parseID(in.ID, "Conversation")
			if err != nil {
				return nil, err
			}
			if !s.d.Limiter.Allow("collab-typing:"+p.UserID.String(), 60, time.Minute) {
				return nil, httpx.RateLimited()
			}
			pool := s.d.DB.Pool
			t, err := visibleThread(ctx, pool, p, id)
			if err != nil {
				return nil, notFound(err, "Conversation")
			}
			viewers, err := accountAudience(ctx, pool, p.WorkspaceID, t.AccountID)
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			others, err := threadsAudience(ctx, pool, p.WorkspaceID, []uuid.UUID{id})
			if err != nil {
				return nil, httpx.Wrap(err)
			}
			recipients := slices.DeleteFunc(appendNew(viewers, others...), func(uid uuid.UUID) bool { return uid == p.UserID })
			if len(recipients) == 0 || s.d.NATS == nil {
				return nil, nil
			}
			var name string
			if err := pool.QueryRow(ctx, `SELECT u.name FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=$1 AND m.user_id=$2`, p.WorkspaceID, p.UserID).Scan(&name); err != nil {
				return nil, httpx.Wrap(err)
			}
			events.PublishLive(s.d.NATS.Conn, events.LiveEvent{WorkspaceID: p.WorkspaceID, Users: recipients, Type: "collab.typing",
				Data: map[string]any{"thread_id": id, "user": map[string]any{"id": p.UserID, "name": name}, "active": in.Body.Active}})
			return nil, nil
		})
}
