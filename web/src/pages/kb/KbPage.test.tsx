import { act } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm";
import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import { useSession } from "@/lib/session";
import { installMock } from "@/mock";
import { db } from "@/mock/db";
import KbPage from "./KbPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ARTICLES = 250;
const COLLECTIONS = 12;
/** Every fifth article is a draft. */
const DRAFTS = ARTICLES / 5;

beforeAll(() => {
  installMock();
  const ws = db.workspaces[0];
  const [article] = ws.articles;
  ws.collections = Array.from({ length: COLLECTIONS }, (_, i) => ({ id: `col-${i}`, name: `Collection ${String(i).padStart(2, "0")}`, slug: `col-${i}`, description: "", position: i, article_count: 0 }));
  ws.articles = Array.from({ length: ARTICLES }, (_, i) => ({ ...article, id: `art-${i}`, title: `Article ${i}${i < 120 ? " zebra" : ""}${i < 3 ? " okapi" : ""}`, slug: `article-${i}`, excerpt: "", body_html: "", brand_id: null, collection_id: `col-${i % COLLECTIONS}`, status: i % 5 === 4 ? ("draft" as const) : ("published" as const), views: 1 }));
});

const cleanups: (() => Promise<void>)[] = [];
beforeEach(async () => {
  await i18n.changeLanguage("en");
  localStorage.clear();
  vi.stubGlobal("scrollTo", () => {});
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
/** The search params as the app's /kb route reads them (router.tsx). */
const validateSearch = (s: Record<string, unknown>): { collection?: string; status?: "draft" | "published"; q?: string; brand?: string } => ({
  collection: str(s.collection),
  status: s.status === "draft" || s.status === "published" ? s.status : undefined,
  q: str(s.q),
  brand: str(s.brand),
});

async function open(url = "/kb") {
  const { workspace } = db.workspaces[0];
  useSession.setState({ workspaceId: workspace.id, memberships: [{ workspace, role: "owner" }] as never });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({ component: Outlet });
  const app = createRoute({ getParentRoute: () => rootRoute, id: "app", component: Outlet });
  const kb = createRoute({ getParentRoute: () => app, path: "/kb", validateSearch, component: KbPage });
  const router = createRouter({ routeTree: rootRoute.addChildren([app.addChildren([kb])]), history: createMemoryHistory({ initialEntries: [url] }), defaultPendingMinMs: 0 });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await act(async () => root.unmount());
    host.remove();
    qc.clear();
  };
  cleanups.push(close);
  await router.load();
  await act(async () =>
    root.render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <ConfirmProvider>
            <RouterProvider router={router} />
          </ConfirmProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
  const rows = () => host.querySelectorAll('[role="listitem"]').length;
  const cards = () => [...host.querySelectorAll("#kb-collections a")].map((a) => a.textContent ?? "");
  const toggle = () => host.querySelector<HTMLButtonElement>('button[aria-controls="kb-collections"]');
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(rows()).toBeGreaterThan(0);
  }, 10_000);
  // The number beside the list's heading.
  const count = () => host.querySelector("h2.truncate")?.nextElementSibling?.textContent;
  const listed = (n: number) =>
    vi.waitFor(async () => {
      await act(async () => {});
      expect(count()).toBe(String(n));
      expect(rows()).toBe(n);
    }, 10_000);
  const search = (value: string) =>
    act(async () => {
      const input = host.querySelector<HTMLInputElement>('input[placeholder="Search articles"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const filter = (label: string) => act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent === label)!.click());
  return { host, router, rows, cards, toggle, close, listed, search, filter };
}

it("counts and lists every article, past the first page", async () => {
  const { host, rows, cards } = await open();
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(rows()).toBe(ARTICLES);
  }, 10_000);
  expect(cards()[0]).toContain(`${ARTICLES} articles`);
  expect(host.textContent).toContain(`Published${ARTICLES - DRAFTS}`);
  expect(host.textContent).toContain(`Drafts${DRAFTS}`);
}, 30_000);

it("counts what a search and a status filter leave, while the totals stay", async () => {
  const { host, router, cards, listed, search, filter } = await open();
  await listed(ARTICLES);

  await search("okapi");
  await listed(3);
  expect(router.state.location.search).toEqual({ q: "okapi" });
  // A search answers with its best 100 matches at most.
  await search("zebra");
  await listed(100);
  await search("");
  await listed(ARTICLES);

  await filter("Drafts");
  await listed(DRAFTS);
  expect(router.state.location.search).toEqual({ status: "draft" });
  await filter("Published");
  await listed(ARTICLES - DRAFTS);
  await filter("All");
  await listed(ARTICLES);

  expect(cards()[0]).toContain(`${ARTICLES} articles`);
  expect(host.textContent).toContain(`Published${ARTICLES - DRAFTS}`);
}, 30_000);

it("shows two rows of collections until asked for all of them, keeping the open one in sight", async () => {
  const { router, cards, toggle } = await open("/kb?collection=col-10");
  // "All articles" and seven collections, the open one among them.
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(cards()).toHaveLength(8);
  });
  expect(cards().some((c) => c.startsWith("Collection 10"))).toBe(true);
  expect(toggle()!.textContent).toBe(`Show all ${COLLECTIONS} collections`);
  expect(toggle()!.getAttribute("aria-expanded")).toBe("false");

  await act(async () => toggle()!.click());
  expect(cards()).toHaveLength(COLLECTIONS + 1);
  expect(toggle()!.getAttribute("aria-expanded")).toBe("true");
  expect(localStorage.getItem("od-kb-collections")).toBe("all");

  await act(async () => toggle()!.click());
  expect(cards()).toHaveLength(8);
  expect(router.state.location.search).toEqual({ collection: "col-10" });
}, 30_000);

it("opens with every collection again once that was chosen", async () => {
  const first = await open();
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(first.cards()).toHaveLength(8);
  });
  await act(async () => first.toggle()!.click());
  expect(first.cards()).toHaveLength(COLLECTIONS + 1);
  await first.close();

  const again = await open();
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(again.cards()).toHaveLength(COLLECTIONS + 1);
  });
  expect(again.toggle()!.getAttribute("aria-expanded")).toBe("true");
}, 30_000);
