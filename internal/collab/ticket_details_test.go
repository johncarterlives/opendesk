package collab

import (
	"slices"
	"strings"
	"testing"

	"github.com/useopendesk/opendesk/internal/plan"
)

// The details column's folds are the member's, saved with their sidebar, with or without
// Collab; a client that leaves them out keeps them.
func TestAPISidebarTicketDetails(t *testing.T) {
	w := newWorld(t)
	off := *w.d
	off.Plan = &plan.Service{CollabOff: true}
	w.s = newService(&off)
	srv := w.api(w.agent)
	var prefs SidebarPrefs
	if st := doJSON(t, "GET", srv.URL+"/v1/collab/sidebar", nil, &prefs); st != 200 || prefs.TicketDetails != nil {
		t.Fatalf("default: %d %+v", st, prefs.TicketDetails)
	}
	folded := []string{"fields", "panel:shopify-1"}
	in := SidebarPrefs{Order: []string{"inbox"}, TicketDetails: &TicketDetailsPrefs{Folded: folded}}
	if st := doJSON(t, "PUT", srv.URL+"/v1/collab/sidebar", in, &prefs); st != 200 || prefs.TicketDetails == nil ||
		!slices.Equal(prefs.TicketDetails.Folded, folded) {
		t.Fatalf("put: %d %+v", st, prefs.TicketDetails)
	}
	prefs = SidebarPrefs{}
	if st := doJSON(t, "PUT", srv.URL+"/v1/collab/sidebar", SidebarPrefs{Order: []string{"inbox"}}, &prefs); st != 200 ||
		prefs.TicketDetails == nil || !slices.Equal(prefs.TicketDetails.Folded, folded) {
		t.Fatalf("left out: %d %+v", st, prefs.TicketDetails)
	}
	prefs = SidebarPrefs{}
	if st := doJSON(t, "GET", w.api(w.agent2).URL+"/v1/collab/sidebar", nil, &prefs); st != 200 || prefs.TicketDetails != nil {
		t.Fatalf("other member: %+v", prefs.TicketDetails)
	}
	if st := doJSON(t, "PUT", srv.URL+"/v1/collab/sidebar", SidebarPrefs{TicketDetails: &TicketDetailsPrefs{Folded: []string{strings.Repeat("x", 101)}}}, nil); st != 422 {
		t.Fatalf("long id: %d", st)
	}
}
