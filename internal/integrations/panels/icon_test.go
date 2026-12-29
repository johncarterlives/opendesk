package panels

import (
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"slices"
	"testing"
)

func TestPanelIcon(t *testing.T) {
	e, ws := apiEnv(t)
	srv := httptest.NewServer(http.NotFoundHandler())
	defer srv.Close()
	shop := httptest.NewServer(newFakeShopify("shpat_good"))
	defer shop.Close()
	For(e.D).shopifyBase = func(string) string { return shop.URL }
	admin, agent := ws.Admin.As(ws), ws.Agent.As(ws)

	type created struct {
		Panel Panel `json:"panel"`
	}
	// Without one, an http panel wears the globe.
	var plain created
	e.Do("POST", "/v1/ticket-panels", admin, map[string]any{"kind": "http", "url": srv.URL + "/plain"}).Want(t, 201).JSON(t, &plain)
	if plain.Panel.Icon != "" {
		t.Fatalf("default icon = %q", plain.Panel.Icon)
	}

	// An emoji and an icon of the list are taken on create.
	for _, icon := range []string{"🐞", "👩🏽‍💻", "🇳🇱", "lucide:bug", " lucide:database "} {
		var c created
		e.Do("POST", "/v1/ticket-panels", admin, map[string]any{"kind": "http", "url": srv.URL + "/p", "icon": icon}).Want(t, 201).JSON(t, &c)
		want := icon
		if icon == " lucide:database " {
			want = "lucide:database"
		}
		if c.Panel.Icon != want {
			t.Fatalf("icon %q saved as %q", icon, c.Panel.Icon)
		}
		e.Do("DELETE", "/v1/ticket-panels/"+c.Panel.ID.String(), admin, nil).Want(t, 204)
	}

	// Anything else is refused.
	for _, icon := range []string{"bug", "lucide:skull", "lucide:", "lucide:Bug", "🐞🐞", "a", "🐞 bug", "<svg>", "https://example.com/i.png", "​"} {
		e.Do("POST", "/v1/ticket-panels", admin, map[string]any{"kind": "http", "url": srv.URL + "/p", "icon": icon}).Want(t, 422)
		e.Do("PATCH", "/v1/ticket-panels/"+plain.Panel.ID.String(), admin, map[string]any{"icon": icon}).Want(t, 422)
	}

	// PATCH sets it, keeps it when left out, and "" puts the globe back.
	path := "/v1/ticket-panels/" + plain.Panel.ID.String()
	e.Do("PATCH", path, agent, map[string]any{"icon": "lucide:wallet"}).Want(t, 403)
	var p Panel
	e.Do("PATCH", path, admin, map[string]any{"icon": "lucide:wallet"}).Want(t, 200).JSON(t, &p)
	if p.Icon != "lucide:wallet" {
		t.Fatalf("patched icon = %q", p.Icon)
	}
	e.Do("PATCH", path, admin, map[string]any{"name": "Billing"}).Want(t, 200).JSON(t, &p)
	if p.Icon != "lucide:wallet" || p.Name != "Billing" {
		t.Fatalf("rename lost the icon: %+v", p)
	}
	var list struct {
		Data []Panel `json:"data"`
	}
	e.Do("GET", "/v1/ticket-panels", ws.Viewer.As(ws), nil).Want(t, 200).JSON(t, &list)
	if i := slices.IndexFunc(list.Data, func(x Panel) bool { return x.ID == p.ID }); i < 0 || list.Data[i].Icon != "lucide:wallet" {
		t.Fatalf("list = %+v", list.Data)
	}
	var cleared Panel
	e.Do("PATCH", path, admin, map[string]any{"icon": ""}).Want(t, 200).JSON(t, &cleared)
	if cleared.Icon != "" {
		t.Fatalf("cleared icon = %q", cleared.Icon)
	}

	// A Shopify panel keeps Shopify's logo.
	e.Do("POST", "/v1/ticket-panels", admin, map[string]any{"kind": "shopify", "shop": "lumen-store", "token": "shpat_good", "icon": "🛍️"}).Want(t, 422)
	var s created
	e.Do("POST", "/v1/ticket-panels", admin, map[string]any{"kind": "shopify", "shop": "lumen-store", "token": "shpat_good"}).Want(t, 201).JSON(t, &s)
	e.Do("PATCH", "/v1/ticket-panels/"+s.Panel.ID.String(), admin, map[string]any{"icon": "lucide:store"}).Want(t, 422)
}

func TestPanelIconNames(t *testing.T) {
	src, err := os.ReadFile("../../../web/src/components/tickets/detail/panelIcons.ts")
	if err != nil {
		t.Skip("web sources not here")
	}
	var web []string
	for _, m := range regexp.MustCompile(`\{ name: "([^"]+)", icon: `).FindAllStringSubmatch(string(src), -1) {
		web = append(web, m[1])
	}
	if !slices.Equal(web, PanelIcons) {
		t.Fatalf("web %v\napi %v", web, PanelIcons)
	}
	if len(slices.Compact(slices.Sorted(slices.Values(web)))) != len(web) {
		t.Fatalf("a name is listed twice: %v", web)
	}
}
