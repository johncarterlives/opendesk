package core

import "testing"

// TestInboxLayout: a person's inbox is split until they choose the list alone, the
// choice is kept on their account, and other profile changes leave it alone.
func TestInboxLayout(t *testing.T) {
	e := newEnv(t)
	c, _ := e.signup("layout")
	if got := c.do("GET", "/v1/me", nil).str("user", "inbox_layout"); got != "split" {
		t.Fatalf("default inbox_layout %q", got)
	}
	if r := c.do("PATCH", "/v1/me", map[string]any{"inbox_layout": "grid"}); r.Status != 422 {
		t.Fatalf("unknown inbox_layout: %d", r.Status)
	}
	r := c.do("PATCH", "/v1/me", map[string]any{"inbox_layout": "list"})
	if r.Status != 200 || r.str("inbox_layout") != "list" {
		t.Fatalf("set list: %d %v", r.Status, r.Body)
	}
	if got := c.do("GET", "/v1/me", nil).str("user", "inbox_layout"); got != "list" {
		t.Fatalf("stored inbox_layout %q", got)
	}
	if r := c.do("PATCH", "/v1/me", map[string]any{"name": "Sam Lee", "time_format": "24h"}); r.str("inbox_layout") != "list" {
		t.Fatalf("profile change reset inbox_layout: %v", r.Body)
	}
	if r := c.do("PATCH", "/v1/me", map[string]any{"inbox_layout": "split"}); r.Status != 200 || r.str("inbox_layout") != "split" || r.str("time_format") != "24h" {
		t.Fatalf("back to split: %d %v", r.Status, r.Body)
	}
}
