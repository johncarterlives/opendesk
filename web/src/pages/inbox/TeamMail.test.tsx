import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setWorkspaceId } from "@/lib/api/client";
import { api, rows } from "@/lib/api/endpoints";
import { installMock } from "@/mock";
import { db } from "@/mock/db";
import { loadAgentCatalogs } from "@/i18n";
import { qk } from "@/lib/queries";
import { router as app } from "@/router";
import TeamMail from "./TeamMail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value() {} });
beforeAll(() => loadAgentCatalogs("en"));
afterEach(() => {
  setWorkspaceId(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("routes a team's Mail separately from ticket details, including My teams", () => {
  for (const id of ["admin", "mine"]) {
    const route = (suffix: string) => app.matchRoutes(`/teams/${id}${suffix}`, {}).at(-1)?.routeId;
    expect(route("/mail")).toBe("/app/teams/$teamId/mail/{-$threadId}");
    expect(route("/mail/abc")).toBe(route("/mail"));
    expect(route("")).toBe("/app/teams/$teamId/{-$ticketId}");
    expect(route("/123")).toBe(route(""));
  }
});

it("links to the shared inbox with its own unread count, and removes it when unshared", async () => {
  installMock();
  setWorkspaceId(db.workspaces[0].workspace.id);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const parent = createRootRoute({ component: Outlet });
  const shell = createRoute({ getParentRoute: () => parent, id: "app", component: Outlet });
  const page = createRoute({ getParentRoute: () => shell, path: "/teams/$teamId/mail/{-$threadId}", component: TeamMail });
  const router = createRouter({ routeTree: parent.addChildren([shell.addChildren([page])]), history: createMemoryHistory({ initialEntries: ["/teams/admin/mail"] }) });
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(qk.collabStatus, { enabled: true });
  qc.setQueryData(qk.teams, [{ id: "admin", name: "Admin", members: [], member_ids: [] }]);
  qc.setQueryData(qk.brands, []);
  qc.setQueryData(qk.mailboxes, []);
  qc.setQueryData(qk.mailCounts, { accounts: { shared: 54, other: 27 } });
  const sample = rows(await api.collab.accounts.list())[0];
  const inbox = await api.collab.threads.list({ account_id: sample.id, box: "inbox" });
  const conversation = { ...inbox.data[0], account_id: "shared", subject: "Team delivery request" };
  qc.setQueryData(qk.mailThreads({ box: "inbox", team_id: "admin" }), { pages: [{ data: [conversation], next_cursor: null }], pageParams: [null] });
  const account = { ...sample, id: "shared", name: "Team", email: "team@example.com", color: "blue", visibility: "shared", unread: 2, shared_with: { team_ids: ["admin"] } };
  qc.setQueryData(qk.mailAccounts, [account, { ...account, id: "other", name: "Private", visibility: "private" }]);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await router.load();
    await act(async () => root.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider><RouterProvider router={router} /></ConfirmProvider></TooltipProvider></QueryClientProvider>));
    expect(host.querySelector("h1")?.textContent).toBe("Admin");
    expect(host.querySelector("nav")?.textContent).toContain("Mail54");
    expect(host.textContent).not.toContain("Private");
    expect(host.querySelector('[role="listbox"]')?.textContent).toContain("Team delivery request");
    const link = host.querySelector("li a");
    expect(link?.textContent).toContain("team@example.com");
    expect(link?.textContent).toContain("54 unread");
    expect(link?.getAttribute("href")).toBe("/mail/inbox?account=shared");
    await act(async () => host.querySelector<HTMLElement>("[data-thread-id]")!.click());
    expect(router.state.location.pathname).toBe(`/teams/admin/mail/${conversation.id}`);
    await act(async () => {
      qc.setQueryData(qk.mailAccounts, []);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(host.querySelector("li a")).toBeNull();
    expect(host.textContent).not.toContain("Team delivery request");
    expect(host.textContent).toContain("No shared mail accounts");
  } finally {
    await act(async () => root.unmount());
    qc.clear();
    host.remove();
  }
});
