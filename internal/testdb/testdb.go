// Package testdb picks the Postgres database the Go tests use (GH#723).
//
// OPENDESK_TEST_DATABASE_URL, the variable qa/README.md documents, wins; the older
// TEST_DATABASE_URL still works on its own. With neither set, a package keeps its own
// default database on the local dev stack, or skips when it has none.
package testdb

import "os"

const (
	// Primary is the documented variable.
	Primary = "OPENDESK_TEST_DATABASE_URL"
	// Legacy is the variable most harnesses read.
	Legacy = "TEST_DATABASE_URL"
	// SkipMessage is what a database test says when it skips for want of a database.
	SkipMessage = "set OPENDESK_TEST_DATABASE_URL (or TEST_DATABASE_URL) to run database tests"
)

// URL is the configured test database, or "" when neither variable is set.
func URL() string {
	if v := os.Getenv(Primary); v != "" {
		return v
	}
	return os.Getenv(Legacy)
}

// Or is URL, or fallback when neither variable is set.
func Or(fallback string) string {
	if v := URL(); v != "" {
		return v
	}
	return fallback
}

// Prefer copies OPENDESK_TEST_DATABASE_URL into TEST_DATABASE_URL when it is set, so a
// TestMain that defaults TEST_DATABASE_URL, and the harness that reads it, use the
// documented database. Call it first in TestMain.
func Prefer() {
	if v := os.Getenv(Primary); v != "" {
		_ = os.Setenv(Legacy, v)
	}
}
