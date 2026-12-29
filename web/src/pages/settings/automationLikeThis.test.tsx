import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSession } from "@/lib/session";
import { qk } from "@/lib/queries";
import { installMock } from "@/mock";
import { db } from "@/mock/db";
import { api } from "@/lib/api/endpoints";
import { setWorkspaceId } from "@/lib/api/client";
import { i18n } from "@/i18n";
import AutomationEdit from "@/pages/settings/AutomationEdit";

const search = vi.hoisted(() => ({ current: {} as { from?: string; subject?: string } }));
vi.mock("@/components/settings2/UnsavedGuard", () => ({ UnsavedGuard: () => null }));
vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  Link: ({ to, children, ...props }: ComponentProps<"a"> & { to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
  useParams: () => ({ automationId: "new" }),
  useSearch: () => search.current,
}));
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value() {} });

let root: Root;
let el: HTMLDivElement;
let qc: QueryClient;
const ws = () => db.workspaces[0];

beforeEach(async () => {
  installMock();
  await i18n.changeLanguage("en");
  setWorkspaceId(ws().workspace.id);
  useSession.setState({ status: "authed", workspaceId: ws().workspace.id, memberships: [{ workspace: ws().workspace, role: "owner" }] });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  qc.setQueryData(qk.workspace, ws().workspace);
  qc.setQueryData(qk.automations, []);
  qc.setQueryData(qk.teams, []);
  qc.setQueryData(qk.brands, []);
  qc.setQueryData(qk.phoneConnections, []);
  qc.setQueryData(qk.customFields, []);
  el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
});

afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
  qc.clear();
  setWorkspaceId(null);
  search.current = {};
  vi.restoreAllMocks();
  useSession.setState({ memberships: [], workspaceId: null, user: null });
});

const render = () =>
  act(async () =>
    root.render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <ConfirmProvider>
            <AutomationEdit />
          </ConfirmProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
const ADD_LABEL = i18n.t("settingsInbox:actionTypes.add_tag");
const MARK_SPAM = i18n.t("settingsInbox:actionTypes.mark_spam");
const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

it("starts a new automation for mail from the sender, switches it to the sender's domain, and saves only on Create", async () => {
  search.current = { from: "pat@example.com" };
  const create = vi.spyOn(api.automations, "create");
  await render();

  expect((el.querySelector('input[maxlength="80"]') as HTMLInputElement).value).toBe("Messages from pat@example.com");
  expect((el.querySelector('input[value="pat@example.com"]') as HTMLInputElement | null)).not.toBeNull();
  expect(el.textContent).toContain("Add at least one action.");
  expect(create).not.toHaveBeenCalled();

  await act(async () => button("Match everyone at example.com")?.click());
  expect(el.querySelector('input[value="@example.com"]')).not.toBeNull();
  expect(button("Match only pat@example.com")).toBeDefined();

  await act(async () => button("Add action")?.click());
  await act(async () => button(ADD_LABEL)?.click());
  await act(async () => ([...document.querySelectorAll<HTMLElement>("[cmdk-item]")].find((e) => e.textContent?.trim() === MARK_SPAM))?.click());
  await act(async () => button("Create automation")?.click());
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][0]).toMatchObject({
    name: "Messages from pat@example.com",
    trigger: "ticket_created",
    conditions: [{ field: "from_email", op: "contains", value: "@example.com" }],
    actions: [{ type: "mark_spam" }],
  });
});

it("starts a new automation blank without a sender", async () => {
  await render();
  expect((el.querySelector('input[maxlength="80"]') as HTMLInputElement).value).toBe("");
  expect([...el.querySelectorAll("button")].some((b) => b.textContent?.startsWith("Match "))).toBe(false);
});

it("offers the ticket's subject without its prefixes as a condition, and stops offering it once the admin edits that condition", async () => {
  search.current = { from: "pat@example.com", subject: "Re: Fwd: Invoice 42" };
  const create = vi.spyOn(api.automations, "create");
  await render();

  expect((el.querySelector('input[maxlength="80"]') as HTMLInputElement).value).toBe("Messages from pat@example.com");
  expect(el.querySelector('input[value="Invoice 42"]')).toBeNull();
  await act(async () => button("Also match the subject")?.click());
  expect(el.querySelector('input[value="Invoice 42"]')).not.toBeNull();
  expect(button("Don't match the subject")).toBeDefined();
  await act(async () => button("Don't match the subject")?.click());
  expect(button("Also match the subject")).toBeDefined();
  await act(async () => button("Also match the subject")?.click());

  await act(async () => button("Add action")?.click());
  await act(async () => button(ADD_LABEL)?.click());
  await act(async () => ([...document.querySelectorAll<HTMLElement>("[cmdk-item]")].find((e) => e.textContent?.trim() === MARK_SPAM))?.click());
  await act(async () => button("Create automation")?.click());
  expect(create.mock.calls[0][0]).toMatchObject({
    name: "Messages from pat@example.com",
    conditions: [
      { field: "from_email", op: "equals", value: "pat@example.com" },
      { field: "subject", op: "contains", value: "Invoice 42" },
    ],
  });

  const input = [...el.querySelectorAll<HTMLInputElement>('input[value="Invoice 42"]')].at(-1)!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, "Invoice");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(el.querySelector('input[value="Invoice"]')).not.toBeNull();
  expect(button("Also match the subject")).toBeUndefined();
  expect(button("Don't match the subject")).toBeUndefined();
});
