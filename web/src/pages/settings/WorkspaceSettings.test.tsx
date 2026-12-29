import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import "@/i18n";
import { ConfirmProvider } from "@/components/ui/confirm";
import { TooltipProvider } from "@/components/ui/tooltip";
import { api } from "@/lib/api/endpoints";
import type { Workspace } from "@/lib/api/types";
import { qk } from "@/lib/queries";
import { currentMembership, useSession } from "@/lib/session";
import { FOCUS } from "@/lib/test/fixtures";
import WorkspaceSettings from "./WorkspaceSettings";

vi.mock("@tanstack/react-router", async (load) => ({
  ...await load<typeof import("@tanstack/react-router")>(),
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};

it("defaults to all chats, saves the admin's choice and shows it read-only to agents", async () => {
  const ws = { id: FOCUS, name: "Acme", slug: "acme", settings: {} } as Workspace;
  const qc = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  qc.setQueryData(qk.workspace, ws);
  const update = vi.spyOn(api.workspaces, "update").mockImplementation(async (patch) => ({ ...ws, ...patch }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (role: "admin" | "agent") => act(async () => {
    useSession.setState({ workspaceId: FOCUS, memberships: [{ workspace: qc.getQueryData<Workspace>(qk.workspace)!, role }] });
    root.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider><WorkspaceSettings key={role} /></ConfirmProvider></TooltipProvider></QueryClientProvider>);
  });
  const picker = () => host.querySelector<HTMLButtonElement>('[aria-label="Waiting in chat"]')!;
  try {
    await render("admin");
    expect(picker().textContent).toBe("All chats");
    await act(async () => picker().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.map((option) => option.textContent)).toEqual(["All chats", "Except AI handoffs", "Off"]);
    await act(async () => options[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(update).not.toHaveBeenCalled();
    await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Save changes")!.click());
    expect(update.mock.calls[0][0].settings?.chat_waiting_alerts).toBe("except_handoffs");
    expect(currentMembership()?.workspace.settings.chat_waiting_alerts).toBe("except_handoffs");
    await render("agent");
    expect(picker().textContent).toBe("Except AI handoffs");
    expect(picker().disabled).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
    qc.clear();
    update.mockRestore();
  }
});
