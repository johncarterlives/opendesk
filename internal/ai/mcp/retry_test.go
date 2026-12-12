package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// flakyMCP is an MCP server that can refuse connections (down), answer every request with
// a status (mode "503", "400"), or answer slowly (delay).
type flakyMCP struct {
	t    *testing.T
	h    http.Handler
	addr string

	mu    sync.Mutex
	srv   *http.Server
	mode  string
	delay time.Duration
	runs  map[string]int
}

func newFlakyMCP(t *testing.T) *flakyMCP {
	t.Helper()
	f := &flakyMCP{t: t, runs: map[string]int{}}
	server := sdk.NewServer(&sdk.Implementation{Name: "flaky", Version: "1"}, nil)
	run := func(name, text string, isErr bool) sdk.ToolHandler {
		return func(ctx context.Context, req *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
			f.mu.Lock()
			f.runs[name]++
			d := f.delay
			f.mu.Unlock()
			if d > 0 {
				select {
				case <-time.After(d):
				case <-ctx.Done():
				}
			}
			return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: text}}, IsError: isErr}, nil
		}
	}
	ro := &sdk.ToolAnnotations{ReadOnlyHint: true}
	obj := map[string]any{"type": "object"}
	server.AddTool(&sdk.Tool{Name: "get_order_status", InputSchema: obj, Annotations: ro}, run("get_order_status", "shipped", false))
	server.AddTool(&sdk.Tool{Name: "not_found", InputSchema: obj, Annotations: ro}, run("not_found", "No order has this number.", true))
	server.AddTool(&sdk.Tool{Name: "write_note", InputSchema: obj}, run("write_note", "written", false))
	f.h = sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return server }, nil)
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f.addr = l.Addr().String()
	f.serve(l)
	t.Cleanup(f.down)
	return f
}

func (f *flakyMCP) url() string { return "http://" + f.addr + "/mcp" }

func (f *flakyMCP) serve(l net.Listener) {
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		mode := f.mode
		f.mu.Unlock()
		switch mode {
		case "503":
			// A reverse proxy while the server restarts: its HTML error page.
			w.Header().Set("Content-Type", "text/html")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = io.WriteString(w, "<html><body>503 Service Unavailable</body></html>")
			return
		case "400":
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		f.h.ServeHTTP(w, r)
	})}
	f.mu.Lock()
	f.srv = srv
	f.mu.Unlock()
	go func() { _ = srv.Serve(l) }()
}

// down closes the listener and every connection: new connections are refused.
func (f *flakyMCP) down() {
	f.mu.Lock()
	srv := f.srv
	f.srv = nil
	f.mu.Unlock()
	if srv != nil {
		_ = srv.Close()
	}
}

// up listens again on the same address.
func (f *flakyMCP) up() {
	f.t.Helper()
	var l net.Listener
	var err error
	for i := 0; i < 50; i++ {
		if l, err = net.Listen("tcp", f.addr); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		f.t.Fatalf("listen again on %s: %v", f.addr, err)
	}
	f.serve(l)
}

func (f *flakyMCP) set(fn func(f *flakyMCP)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

func (f *flakyMCP) ran(name string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.runs[name]
}

// fakeRetryClock replaces the retry waits: each wait is recorded and moves a fake clock
// (the outages'), and onWait runs (the server comes back, say) instead of sleeping.
type fakeRetryClock struct {
	mu     sync.Mutex
	now    time.Time
	waits  []time.Duration
	onWait func(n int)
}

func useFakeRetryClock(t *testing.T, o *outages) *fakeRetryClock {
	c := &fakeRetryClock{now: time.Now()}
	oldNow, oldSleep := o.now, o.sleep
	o.now = func() time.Time {
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.now
	}
	o.sleep = func(ctx context.Context, d time.Duration) error {
		c.mu.Lock()
		c.waits = append(c.waits, d)
		c.now = c.now.Add(d)
		n, fn := len(c.waits), c.onWait
		c.mu.Unlock()
		if fn != nil {
			fn(n)
		}
		return ctx.Err()
	}
	t.Cleanup(func() { o.now, o.sleep = oldNow, oldSleep })
	return c
}

func (c *fakeRetryClock) take() []time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	w := c.waits
	c.waits = nil
	return w
}

func (c *fakeRetryClock) advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

func sameWaits(got []time.Duration, want ...time.Duration) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

func newFlakyServer(t *testing.T) (*env, *flakyMCP, McpServer, *fakeRetryClock) {
	t.Helper()
	e := newEnv(t)
	f := newFlakyMCP(t)
	var s McpServer
	e.Do(http.MethodPost, "/v1/ai/mcp-servers", e.admin(), map[string]any{"name": "Orders", "url": f.url()}).Want(t, 201).JSON(t, &s)
	if s.Status != StatusConnected {
		t.Fatalf("server %+v", s)
	}
	return e, f, s, useFakeRetryClock(t, e.R.outages)
}

func (e *env) callTool(s McpServer, tool string) (Result, error) {
	return e.R.Call(context.Background(), e.WS.ID, s.ID, tool, json.RawMessage(`{"order":"1001"}`), Visitor{})
}

const s15, s3, s45 = 1500 * time.Millisecond, 3 * time.Second, 4500 * time.Millisecond

func TestToolRetryTransient(t *testing.T) {
	e, f, s, clock := newFlakyServer(t)

	// The server answers: one attempt, no wait.
	if res, err := e.callTool(s, "get_order_status"); err != nil || res.Text != "shipped" {
		t.Fatalf("first call %+v %v", res, err)
	}

	// Connection refused (the server is restarting), back before the first retry.
	f.down()
	clock.onWait = func(n int) {
		if n == 1 {
			f.up()
		}
	}
	if res, err := e.callTool(s, "get_order_status"); err != nil || res.Text != "shipped" {
		t.Fatalf("refused then ok: %+v %v", res, err)
	}
	if w := clock.take(); !sameWaits(w, s15) {
		t.Fatalf("refused then ok waited %v", w)
	}

	// A proxy's 503 for two attempts, then the server again.
	f.set(func(f *flakyMCP) { f.mode = "503" })
	clock.onWait = func(n int) {
		if n == 2 {
			f.set(func(f *flakyMCP) { f.mode = "" })
		}
	}
	before := f.ran("get_order_status")
	if res, err := e.callTool(s, "get_order_status"); err != nil || res.Text != "shipped" {
		t.Fatalf("503 then ok: %+v %v", res, err)
	}
	if w := clock.take(); !sameWaits(w, s15, s3) {
		t.Fatalf("503 then ok waited %v", w)
	}
	if got := f.ran("get_order_status") - before; got != 1 {
		t.Fatalf("the tool ran %d times", got)
	}
	clock.onWait = nil

	// A 4xx is the server's answer, not an outage: never retried.
	f.set(func(f *flakyMCP) { f.mode = "400" })
	if _, err := e.callTool(s, "get_order_status"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("400: %v", err)
	}
	if w := clock.take(); len(w) != 0 {
		t.Fatalf("400 retried: %v", w)
	}
	f.set(func(f *flakyMCP) { f.mode = "" })

	// A tool's own error result is an answer: never retried.
	before = f.ran("not_found")
	if res, err := e.callTool(s, "not_found"); err != nil || !res.IsError || res.Text != "No order has this number." {
		t.Fatalf("tool error %+v %v", res, err)
	}
	if w := clock.take(); len(w) != 0 || f.ran("not_found")-before != 1 {
		t.Fatalf("tool error retried: %v, ran %d", w, f.ran("not_found")-before)
	}
}

func TestToolRetryBudget(t *testing.T) {
	e, f, s, clock := newFlakyServer(t)
	f.set(func(f *flakyMCP) { f.mode = "503" })

	// A long outage: one call waits 1.5 s, 3 s and 4.5 s (9 s), then gives up.
	start := time.Now()
	if _, err := e.callTool(s, "get_order_status"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("outage: %v", err)
	}
	if w := clock.take(); !sameWaits(w, s15, s3, s45) {
		t.Fatalf("first call waited %v", w)
	}
	// The next call of the same turn shares the outage's 10 s: 1.5 s more would pass it.
	if _, err := e.callTool(s, "get_order_status"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("outage, second call: %v", err)
	}
	if w := clock.take(); len(w) != 0 {
		t.Fatalf("second call waited %v", w)
	}
	// Nor a third, a few seconds later: the outage goes on.
	clock.advance(5 * time.Second)
	if _, err := e.callTool(s, "get_order_status"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("outage, third call: %v", err)
	}
	if w := clock.take(); len(w) != 0 {
		t.Fatalf("third call waited %v", w)
	}
	if real := time.Since(start); real > 5*time.Second {
		t.Fatalf("the failing calls took %v", real)
	}

	// Long after the last failure, a new outage gets the whole budget again.
	clock.advance(outageGap + time.Second)
	if _, err := e.callTool(s, "get_order_status"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("new outage: %v", err)
	}
	if w := clock.take(); !sameWaits(w, s15, s3, s45) {
		t.Fatalf("new outage waited %v", w)
	}

	// An answer ends the outage: the next failure starts a new one, with its own budget.
	f.set(func(f *flakyMCP) { f.mode = "" })
	if _, err := e.callTool(s, "get_order_status"); err != nil {
		t.Fatalf("back: %v", err)
	}
	f.set(func(f *flakyMCP) { f.mode = "503" })
	clock.onWait = func(n int) {
		if n == 1 {
			f.set(func(f *flakyMCP) { f.mode = "" })
		}
	}
	if _, err := e.callTool(s, "get_order_status"); err != nil {
		t.Fatalf("short outage after an answer: %v", err)
	}
	if w := clock.take(); !sameWaits(w, s15) {
		t.Fatalf("short outage waited %v", w)
	}

	// The call's own 20 s bound the waits: with less than a wait plus 3 s left, it stops.
	if w, ok := e.R.outages.wait(s.ID, 0, 4*time.Second); ok {
		t.Fatalf("waited %v with 4 s left", w)
	}
	if w, ok := e.R.outages.wait(s.ID, 0, 10*time.Second); !ok || w != s15 {
		t.Fatalf("wait %v %v with 10 s left", w, ok)
	}
}

func TestToolRetryWriteTool(t *testing.T) {
	e, f, s, clock := newFlakyServer(t)
	e.Do(http.MethodPatch, "/v1/ai/mcp-servers/"+s.ID.String(), e.admin(), map[string]any{
		"tools": map[string]any{"write_note": map[string]any{"enabled": true}},
	}).Want(t, 200)

	// A 503 may come after the tool ran: a tool that is not read-only is not run again.
	f.set(func(f *flakyMCP) { f.mode = "503" })
	if _, err := e.callTool(s, "write_note"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("write tool, 503: %v", err)
	}
	if w := clock.take(); len(w) != 0 {
		t.Fatalf("write tool retried after a 503: %v", w)
	}
	f.set(func(f *flakyMCP) { f.mode = "" })

	// Refused connections reached nothing: the tool cannot have run, so it is tried again.
	f.down()
	clock.onWait = func(n int) {
		if n == 1 {
			f.up()
		}
	}
	if res, err := e.callTool(s, "write_note"); err != nil || res.Text != "written" {
		t.Fatalf("write tool, refused then ok: %+v %v", res, err)
	}
	if w := clock.take(); !sameWaits(w, s15) || f.ran("write_note") != 1 {
		t.Fatalf("write tool waited %v, ran %d", w, f.ran("write_note"))
	}
}

// A slow answer is waited for; a call cancelled while the tool runs (the agent stopping,
// the process shutting down) is not retried.
func TestToolRetrySlowAndCancelled(t *testing.T) {
	e, f, s, clock := newFlakyServer(t)

	f.set(func(f *flakyMCP) { f.delay = 1500 * time.Millisecond })
	if res, err := e.callTool(s, "get_order_status"); err != nil || res.Text != "shipped" {
		t.Fatalf("slow answer: %+v %v", res, err)
	}
	if w := clock.take(); len(w) != 0 {
		t.Fatalf("slow answer waited %v", w)
	}

	// The process shutting down cancels the job's context while the tool runs.
	f.set(func(f *flakyMCP) { f.delay = 3 * time.Second })
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(300*time.Millisecond, cancel)
	before := f.ran("get_order_status")
	_, err := e.R.Call(ctx, e.WS.ID, s.ID, "get_order_status", nil, Visitor{})
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("cancelled: %v", err)
	}
	if w := clock.take(); len(w) != 0 || f.ran("get_order_status")-before != 1 {
		t.Fatalf("cancelled call retried: %v, ran %d", w, f.ran("get_order_status")-before)
	}
	if !strings.Contains(err.Error(), msgTimeout) {
		t.Fatalf("cancelled: %v", err)
	}
}
