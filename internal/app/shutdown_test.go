package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivertype"

	"github.com/useopendesk/opendesk/internal/helpdesk/hdtest"
)

type holdArgs struct {
	Hold time.Duration `json:"hold"`
}

func (holdArgs) Kind() string { return "test.hold" }

// holdWorker holds its job for Hold, or until its context ends, and says which.
type holdWorker struct {
	river.WorkerDefaults[holdArgs]
	started chan struct{}
	ended   chan error // nil: held to the end; else the context's error
}

func (w *holdWorker) Work(ctx context.Context, job *river.Job[holdArgs]) error {
	w.started <- struct{}{}
	select {
	case <-time.After(job.Args.Hold):
		w.ended <- nil
		return nil
	case <-ctx.Done():
		w.ended <- ctx.Err()
		return ctx.Err()
	}
}

type heldJob struct {
	client *river.Client[pgx.Tx]
	worker *holdWorker
	id     int64
	signal context.CancelFunc // the stop signal: cancels the context River was started with
}

func discardLog() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// startHeldJob starts a River client configured as Build does, with the given grace, on a
// queue of its own, and waits until a job holding for hold is running.
func startHeldJob(t *testing.T, grace, hold time.Duration) *heldJob {
	t.Helper()
	d := hdtest.Deps(t)
	queue := fmt.Sprintf("test_stop_%d", time.Now().UnixNano())
	w := &holdWorker{started: make(chan struct{}, 1), ended: make(chan error, 1)}
	workers := river.NewWorkers()
	river.AddWorker(workers, w)
	rc := riverConfig(workers, discardLog(), grace)
	rc.Queues = map[string]river.QueueConfig{queue: {MaxWorkers: 2}}
	rc.FetchCooldown, rc.FetchPollInterval, rc.TestOnly = 20*time.Millisecond, 100*time.Millisecond, true
	client, err := river.NewClient[pgx.Tx](riverpgxv5.New(d.DB.Direct), rc)
	if err != nil {
		t.Fatal(err)
	}
	signalCtx, signal := context.WithCancel(context.Background())
	t.Cleanup(signal)
	if err := client.Start(signalCtx); err != nil {
		t.Fatal(err)
	}
	res, err := client.Insert(context.Background(), holdArgs{Hold: hold}, &river.InsertOpts{Queue: queue, MaxAttempts: 2})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = client.StopAndCancel(ctx)
		_, _ = client.JobDelete(context.Background(), res.Job.ID)
	})
	select {
	case <-w.started:
	case <-time.After(10 * time.Second):
		t.Fatal("the job never started")
	}
	return &heldJob{client: client, worker: w, id: res.Job.ID, signal: signal}
}

// stop sends the stop signal and runs Serve's stopJobs with budget, returning how long it took.
func (j *heldJob) stop(budget time.Duration) time.Duration {
	start := time.Now()
	j.signal()
	ctx, cancel := context.WithTimeout(context.Background(), budget)
	defer cancel()
	stopJobs(ctx, j.client, discardLog())
	return time.Since(start)
}

func (j *heldJob) ended(t *testing.T) error {
	t.Helper()
	select {
	case err := <-j.worker.ended:
		return err
	case <-time.After(10 * time.Second):
		t.Fatal("the job never ended")
		return nil
	}
}

func (j *heldJob) row(t *testing.T) *rivertype.JobRow {
	t.Helper()
	row, err := j.client.JobGet(context.Background(), j.id)
	if err != nil {
		t.Fatal(err)
	}
	return row
}

// A job shorter than the grace finishes after the stop signal and is completed, not cancelled.
func TestStopLetsRunningJobFinish(t *testing.T) {
	grace := 3 * time.Second
	job := startHeldJob(t, grace, 800*time.Millisecond)
	took := job.stop(6 * time.Second)
	if err := job.ended(t); err != nil {
		t.Fatalf("the running job was cancelled by the signal: %v", err)
	}
	if took >= grace {
		t.Fatalf("stopping took %s, the grace is %s", took, grace)
	}
	if row := job.row(t); row.State != rivertype.JobStateCompleted || len(row.Errors) != 0 {
		t.Fatalf("job state %s, errors %v; want completed without error", row.State, row.Errors)
	}
}

// A job longer than the grace is cancelled once the grace is over, and handed back:
// available again, its attempt given back, no error recorded.
func TestStopHandsBackJobAfterGrace(t *testing.T) {
	grace := 700 * time.Millisecond
	job := startHeldJob(t, grace, time.Minute)
	took := job.stop(5 * time.Second)
	if err := job.ended(t); !errors.Is(err, context.Canceled) {
		t.Fatalf("the job ended with %v; want its context cancelled", err)
	}
	if took < grace || took > grace+3*time.Second {
		t.Fatalf("stopping took %s; want the grace (%s) and a little", took, grace)
	}
	if row := job.row(t); row.State != rivertype.JobStateAvailable || row.Attempt != 0 || len(row.Errors) != 0 {
		t.Fatalf("job state %s, attempt %d, errors %v; want available, attempt 0, no error", row.State, row.Attempt, row.Errors)
	}
}

// Without a grace, the signal cancels the running job at once and its cut attempt is
// recorded as a failure: why Build sets one.
func TestStopWithoutGraceCancelsAtOnce(t *testing.T) {
	job := startHeldJob(t, 0, time.Minute)
	start := time.Now()
	job.signal()
	if err := job.ended(t); !errors.Is(err, context.Canceled) {
		t.Fatalf("the job ended with %v; want its context cancelled", err)
	}
	if took := time.Since(start); took > time.Second {
		t.Fatalf("the job was cancelled after %s; expected at once", took)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	stopJobs(ctx, job.client, discardLog())
	if row := job.row(t); row.Attempt != 1 || len(row.Errors) != 1 {
		t.Fatalf("job state %s, attempt %d, errors %v; want the attempt counted with its error", row.State, row.Attempt, row.Errors)
	}
}

type neverStops struct{}

func (neverStops) Stop(ctx context.Context) error {
	<-ctx.Done()
	return ctx.Err()
}

// stopJobs never outlives its budget, so HTTP still gets the rest of it.
func TestStopJobsReturnsAtDeadline(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	stopJobs(ctx, neverStops{}, discardLog())
	if took := time.Since(start); took < 200*time.Millisecond || took > 2*time.Second {
		t.Fatalf("stopJobs returned after %s; want the deadline (200ms)", took)
	}
}
