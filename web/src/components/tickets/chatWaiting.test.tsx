import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@/i18n";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatWaitingAlerts, Ticket, Workspace } from "@/lib/api/types";
import { blinkTitle } from "@/lib/chatWaiting";
import { qk } from "@/lib/queries";
import { applyEnvelope } from "@/lib/realtime/apply";
import { useSession } from "@/lib/session";
import { env, FOCUS, ticket } from "@/lib/test/fixtures";
import { TicketRow } from "./TicketRow";
import { useWaitingAlerts } from "./useWaitingAlerts";
import { WaitingBanner } from "./waiting";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const play = vi.hoisted(() => vi.fn());
const watch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alertSound", () => ({ playAlertOnce: play, alertSoundOn: () => true, useAlertSound: () => true }));
vi.mock("@/lib/realtime/manager", () => ({ realtime: () => ({ setWatched: watch }) }));

let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;
const workspace = (mode?: ChatWaitingAlerts) => ({ id: FOCUS, settings: { chat_waiting_alerts: mode } }) as Workspace;
const direct = ticket({ id: "direct", channel: "chat", waiting_since: "2026-10-12T10:00:00Z" });
const handoff = ticket({
  id: "handoff", channel: "chat", waiting_since: null,
  custom: { ai_handoff: true, ai_handoff_at: "2026-10-12T09:55:00Z", ai_handoff_bot: "Pip" },
});

function Alerts() {
  useWaitingAlerts(true);
  return null;
}

function cacheChats(tickets: Ticket[]) {
  qc.setQueryData(qk.tickets({ status: ["open", "pending"], assignee: "none", channel: "chat" }), {
    pages: [{ data: tickets.filter((t) => !t.assignee), next_cursor: null }], pageParams: [null],
  });
}

function mount(tickets: Ticket[], mode?: ChatWaitingAlerts) {
  useSession.setState({ workspaceId: FOCUS, memberships: [{ workspace: workspace(mode), role: "agent" }] });
  qc.setQueryData(qk.workspace, workspace(mode));
  qc.setQueryData(qk.aiConfig, { enabled: false });
  cacheChats(tickets);
  act(() => root.render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <Alerts />
        <WaitingBanner tickets={tickets} onOpen={vi.fn()} />
        {tickets.map((t) => (
          <TicketRow key={t.id} ticket={t} href="/" active={false} focused={false} selected={false}
            selecting={false} compact={false} onOpen={vi.fn()} onToggle={vi.fn()} />
        ))}
      </TooltipProvider>
    </QueryClientProvider>,
  ));
}

function change(mode: ChatWaitingAlerts) {
  act(() => applyEnvelope(qc, env(1, { type: "workspace.updated", data: { workspace: workspace(mode) } }), { me: "me" }));
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-10-12T10:01:00Z") });
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  document.title = "Inbox";
  qc = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("applies the workspace choice live to cached chats, timers, the banner, presence, title and reminders", () => {
  const assigned = ticket({ ...direct, id: "assigned", assignee: { id: "u", name: "Ada", email: "ada@example.com", avatar_url: null } });
  mount([direct, handoff, assigned]);
  expect(host.querySelectorAll('[role="timer"]')).toHaveLength(3);
  expect(host.textContent).toContain("2 customers waiting in live chat");
  expect(watch).toHaveBeenLastCalledWith(["direct", "handoff"], "waiting");
  act(() => vi.advanceTimersByTime(1200));
  expect(document.title).toContain("2 customers waiting");

  change("except_handoffs");
  expect(host.querySelectorAll('[role="timer"]')).toHaveLength(2);
  expect(host.textContent).toContain("1 customer waiting in live chat");
  expect(host.textContent).toContain("Wants a person");
  expect(host.textContent).toContain("Pip:");
  expect(watch).toHaveBeenLastCalledWith(["direct"], "waiting");
  act(() => vi.advanceTimersByTime(1200));
  expect(document.title).toContain("1 customer waiting");

  change("off");
  expect(watch).toHaveBeenLastCalledWith([], "waiting");
  expect(host.querySelector('[role="timer"]')).toBeNull();
  expect(host.textContent).not.toContain("waiting in live chat");
  expect(host.querySelectorAll("[data-ticket-id]")).toHaveLength(3);
  expect(host.textContent).toContain("Live chat");
  expect(document.title).toBe("Inbox");
  act(() => vi.advanceTimersByTime(120_000));
  expect(play).not.toHaveBeenCalled();
  expect(document.title).toBe("Inbox");
});

it("keeps handed-off chats quiet even when the visitor writes again", () => {
  const at = "2026-10-12T10:00:00Z";
  mount([{ ...handoff, waiting_since: at, last_message_at: at, last_customer_message_at: at, unanswered_count: 1 }], "except_handoffs");
  expect(host.querySelector('[role="timer"]')).toBeNull();
  expect(host.textContent).toContain("Wants a person");
  expect(host.textContent).toContain("1 new");
  expect(host.textContent).not.toContain("Pip:");
  expect(host.textContent).not.toContain("waiting in live chat");
  act(() => vi.advanceTimersByTime(65_000));
  expect(document.title).toBe("Inbox");
  expect(play).not.toHaveBeenCalled();
});

it("chimes only for new chats after alerts are turned back on", () => {
  mount([], "except_handoffs");
  act(() => {
    cacheChats([handoff]);
    vi.advanceTimersByTime(10);
  });
  expect(play).not.toHaveBeenCalled();
  change("all");
  expect(play).not.toHaveBeenCalled();
  act(() => {
    cacheChats([handoff, direct]);
    vi.advanceTimersByTime(10);
  });
  expect(play).toHaveBeenCalledExactlyOnceWith("waiting", direct.id);
});

it("restarts the reminder clock when a workspace resumes alerts", () => {
  mount([direct]);
  change("off");
  act(() => vi.advanceTimersByTime(120_000));
  change("all");
  act(() => vi.advanceTimersByTime(59_999));
  expect(play).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(play).toHaveBeenCalledExactlyOnceWith("reminder", expect.any(String));
});

it("restores the page title when assigned and unassigned alerts stop together", () => {
  mount([direct]);
  const dismiss = blinkTitle("● New chat");
  act(() => vi.advanceTimersByTime(2400));
  change("off");
  dismiss();
  expect(document.title).toBe("Inbox");
});
