package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/jsonrpc"

	"github.com/useopendesk/opendesk/internal/netsafe"
)

// A tool call that meets its server briefly unreachable (a restart behind a proxy:
// connections refused or reset, the proxy's 502, 503 or 504) is tried again after a short
// wait, instead of failing in a few milliseconds.
//
//   - Only transient failures are retried: a connection-level error, or HTTP 502, 503 or
//     504 on the attempt's last request. Never a 4xx, a refused credential, an address the
//     SSRF guard refuses, a protocol error, a tool's own error result, or a call whose
//     context ended.
//   - A read-only tool is retried on any transient failure; any other tool only when no
//     request of the attempt reached a server (every one failed to connect), so it cannot
//     have run.
//   - Waits of retryWaits, within the call's own callTimeout, and no wait past
//     retryBudget from the first failure of the server's outage, shared by every call to
//     it: a turn that calls four tools during a long outage waits once, not four times.
//     An outage ends at the server's next answer, or outageGap after its last failure.
var (
	// retryWaits are the waits before the second, third and fourth attempt.
	retryWaits = []time.Duration{1500 * time.Millisecond, 3 * time.Second, 4500 * time.Millisecond}
	// retryBudget bounds the waits of one outage of a server, from its first failure.
	retryBudget = 10 * time.Second
	// outageGap: a failure this long after the server's previous one starts a new outage.
	outageGap = 30 * time.Second
	// retryMinLeft is the least time of the call an attempt needs after its wait.
	retryMinLeft = 3 * time.Second
)

// codeRejectedByTransport is the SDK's "rejected by transport" (jsonrpc2.ErrRejected, in an
// internal package of the SDK, hence the code). Its streamable client returns it for a
// request it could not deliver: the connection failed, or the server answered 429, 500,
// 502, 503 or 504 without a JSON-RPC error of its own.
const codeRejectedByTransport = -32005

// rejectedByTransport reports the SDK's "rejected by transport", which is a connection
// failure and not the server's protocol error. A server's own JSON-RPC error in such a
// response comes first in the error chain and stays a protocol error.
func rejectedByTransport(e *jsonrpc.Error) bool { return e != nil && e.Code == codeRejectedByTransport }

// attemptProbe is what the HTTP requests of one attempt met, filled by the transport.
type attemptProbe struct {
	mu      sync.Mutex
	status  int  // the last request's HTTP status (0: it got no answer)
	connErr bool // the last request failed at the connection level
	blocked bool // the SSRF guard refused an address
	reached bool // a request reached a server (an answer, or a failure after connecting)
}

type probeKey struct{}

// noteAttempt records one request's outcome on its attempt's probe, if any. The
// transport calls it after each round trip.
func noteAttempt(req *http.Request, res *http.Response, err error) {
	p, _ := req.Context().Value(probeKey{}).(*attemptProbe)
	if p == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if err != nil {
		p.status = 0
		p.blocked = p.blocked || errors.Is(err, netsafe.ErrBlocked)
		p.connErr = req.Context().Err() == nil &&
			!errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded)
		var op *net.OpError
		var dns *net.DNSError
		if !(errors.As(err, &op) && op.Op == "dial") && !errors.As(err, &dns) {
			p.reached = true
		}
		return
	}
	p.status, p.connErr, p.reached = res.StatusCode, false, true
}

// transient reports whether the attempt failed in a way worth trying again, and how.
func (p *attemptProbe) transient() (bool, string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch {
	case p.blocked:
		return false, ""
	case p.connErr:
		return true, "connection"
	case p.status == http.StatusBadGateway, p.status == http.StatusServiceUnavailable,
		p.status == http.StatusGatewayTimeout:
		return true, strconv.Itoa(p.status)
	}
	return false, ""
}

func (p *attemptProbe) sent() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.reached
}

// outage is a run of transient failures of one server.
type outage struct{ start, last time.Time }

// outages are the servers' current outages, and the clock their waits run on.
type outages struct {
	mu    sync.Mutex
	m     map[uuid.UUID]*outage
	now   func() time.Time
	sleep func(context.Context, time.Duration) error
}

func newOutages() *outages {
	return &outages{m: map[uuid.UUID]*outage{}, now: time.Now, sleep: sleepCtx}
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// wait records a transient failure of server id and returns the wait before the call's
// next attempt, or false when the call should give up (left: what remains of the call's
// own time).
func (o *outages) wait(id uuid.UUID, attempt int, left time.Duration) (time.Duration, bool) {
	now := o.now()
	o.mu.Lock()
	defer o.mu.Unlock()
	out := o.m[id]
	if out == nil || now.Sub(out.last) > outageGap {
		out = &outage{start: now}
		o.m[id] = out
	}
	out.last = now
	if attempt >= len(retryWaits) {
		return 0, false
	}
	wait := retryWaits[attempt]
	if now.Add(wait).Sub(out.start) > retryBudget || left < wait+retryMinLeft {
		return 0, false
	}
	return wait, true
}

func (o *outages) end(id uuid.UUID) {
	o.mu.Lock()
	delete(o.m, id)
	o.mu.Unlock()
}

// callWithRetry is call, tried again after a transient failure as described above.
func (r *Registry) callWithRetry(ctx context.Context, s *server, tool string, args json.RawMessage, v Visitor) (Result, error) {
	ctx, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()
	deadline, _ := ctx.Deadline()
	t, _ := s.tool(tool)
	log := r.d.Log.With("workspace_id", s.WorkspaceID, "server_id", s.ID, "tool", tool)
	start := time.Now()
	for attempt := 0; ; attempt++ {
		p := &attemptProbe{}
		res, err := r.call(context.WithValue(ctx, probeKey{}, p), s, tool, args, v)
		ms := time.Since(start).Milliseconds()
		if err == nil {
			r.outages.end(s.ID)
			if attempt > 0 {
				log.Info("mcp: tool call answered after retries", "attempts", attempt+1, "ms", ms)
			}
			return res, nil
		}
		ok, why := p.transient()
		if !ok || ctx.Err() != nil || errors.Is(err, ErrNeedsAuth) || (!t.ReadOnly && p.sent()) {
			log.Warn("mcp: tool call failed", "attempts", attempt+1, "ms", ms, "transient", why, "ctx_err", ctx.Err(), "err", err)
			return res, err
		}
		wait, ok := r.outages.wait(s.ID, attempt, time.Until(deadline))
		if !ok {
			log.Warn("mcp: tool call failed, retry budget spent", "attempts", attempt+1, "ms", ms, "transient", why, "err", err)
			return res, err
		}
		log.Info("mcp: tool call retried", "attempt", attempt+1, "transient", why, "wait_ms", wait.Milliseconds())
		if r.outages.sleep(ctx, wait) != nil {
			return res, err
		}
	}
}
