package domain

import (
	"context"
	"sync/atomic"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// SLAPauseFunc keeps a ticket's SLA pause in step with its status and policy, and reports
// whether it changed the ticket.
type SLAPauseFunc func(ctx context.Context, tx pgx.Tx, wid, tid uuid.UUID) (bool, error)

var slaPause atomic.Pointer[SLAPauseFunc]

// SetSLAPause installs the SLA pause (internal/helpdesk/hd does, since it owns business
// hours).
func SetSLAPause(f SLAPauseFunc) { slaPause.Store(&f) }

// SyncSLAPause runs after every status change. On reopen the tickets_resolution
// trigger carries the old solved_at into sla_paused_at. This resumes running
// targets or continues the pause if the ticket now waits on the customer.
func SyncSLAPause(ctx context.Context, tx pgx.Tx, wid, tid uuid.UUID) (bool, error) {
	f := slaPause.Load()
	if f == nil {
		return false, nil
	}
	return (*f)(ctx, tx, wid, tid)
}

// syncSLAPause runs SyncSLAPause and adds "sla" to changes when it changed the ticket.
func syncSLAPause(ctx context.Context, tx pgx.Tx, wid, tid uuid.UUID, changes *[]string) error {
	changed, err := SyncSLAPause(ctx, tx, wid, tid)
	if changed {
		*changes = append(*changes, "sla")
	}
	return err
}
