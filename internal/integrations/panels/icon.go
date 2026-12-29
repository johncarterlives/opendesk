package panels

import (
	"errors"
	"slices"
	"strings"

	"github.com/useopendesk/opendesk/internal/helpdesk/hd"
)

// IconPrefix marks an icon of the list, as in "lucide:bug".
const IconPrefix = "lucide:"

// PanelIcons are the icons an http panel can wear, by their lucide name. The web app's copy,
// with the components it renders, is web/src/components/tickets/detail/panelIcons.ts;
// TestPanelIconNames keeps the two the same.
var PanelIcons = []string{
	"globe", "bug", "ticket", "square-kanban", "git-pull-request", "credit-card", "receipt", "wallet",
	"shield-check", "wrench", "settings", "terminal", "book-open", "file-text", "database", "server",
	"shopping-cart", "store", "package", "truck", "building-2", "chart-line", "life-buoy", "calendar",
}

// normalizeIcon checks an http panel's icon: one emoji, or IconPrefix and a name of
// PanelIcons. Empty wears the default globe.
func normalizeIcon(raw string) (string, error) {
	v := strings.TrimSpace(raw)
	switch {
	case v == "":
		return "", nil
	case strings.HasPrefix(v, IconPrefix):
		if !slices.Contains(PanelIcons, strings.TrimPrefix(v, IconPrefix)) {
			return "", errors.New("icon is not an icon of the list")
		}
		return v, nil
	case len(v) <= 64 && hd.IsEmoji(v):
		return v, nil
	}
	return "", errors.New("icon must be one emoji or lucide:<name> of the list")
}
