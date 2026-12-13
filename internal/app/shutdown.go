package app

import (
	"context"
	"log/slog"
	"time"

	"github.com/riverqueue/river"
)

const (
	// jobStopGrace is how long the jobs running when the stop signal comes may go on.
	// Then River cancels their contexts and hands them back to the queue (available,
	// their attempt given back), and the next process runs them.
	jobStopGrace = 20 * time.Second
	// stopBudget bounds the whole stop, from the signal to Serve's return: the running
	// jobs first, then HTTP with what is left. It stays under the 30 seconds Docker
	// (stop_grace_period in docker-compose.yml) and Kubernetes give by default.
	stopBudget = 28 * time.Second
)

// riverConfig is River's configuration in every role; Build adds the queues and periodic
// jobs where jobs are worked. Serve starts River on the stop signal's context. With a soft
// stop timeout, the signal stops River fetching and leaves the running jobs grace to
// finish; without one, River would cancel every running job the moment the signal comes.
func riverConfig(workers *river.Workers, log *slog.Logger, grace time.Duration) *river.Config {
	return &river.Config{Workers: workers, Logger: slog.New(minLevel{log.Handler(), slog.LevelInfo}).With("component", "river"),
		JobTimeout: 5 * time.Minute, SoftStopTimeout: grace}
}

// stopJobs waits, after the stop signal, for River to stop: the jobs that were running
// have finished, or were cancelled after the grace and handed back. It returns when ctx
// ends at the latest. HTTP keeps serving meanwhile, so a request made during the stop is
// answered; the jobs it queues wait for the next process.
func stopJobs(ctx context.Context, jobs interface{ Stop(context.Context) error }, log *slog.Logger) {
	start := time.Now()
	log.Info("shutdown: letting running jobs finish", "grace", jobStopGrace.String())
	if err := jobs.Stop(ctx); err != nil {
		log.Warn("shutdown: jobs still stopping at the deadline", "after_ms", time.Since(start).Milliseconds())
		return
	}
	log.Info("shutdown: jobs stopped", "after_ms", time.Since(start).Milliseconds())
}
