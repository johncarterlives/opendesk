import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm";
import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import { setWorkspaceId } from "@/lib/api/client";
import { api } from "@/lib/api/endpoints";
import type { MailMessage } from "@/lib/api/types";
import { compose, useCompose } from "@/lib/collab/compose";
import { qk } from "@/lib/queries";
import { installMock } from "@/mock";
import { db } from "@/mock/db";
import { MailComposer, stopComposers, type ComposerAccount } from "./MailComposer";
import { releaseSend, useHeldSends } from "./outbox";

vi.mock("@tanstack/react-router", async (original) => ({ ...await original<typeof import("@tanstack/react-router")>(), useNavigate: () => vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let qc: QueryClient;
const account: ComposerAccount = { id: "acc1", email: "me@x.test", name: "Me", color: "blue", signature_html: "", display_name: "" };

beforeEach(async () => {
  installMock();
  setWorkspaceId(db.workspaces[0].workspace.id);
  await i18n.changeLanguage("en");
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  qc.clear();
  setWorkspaceId(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("stops a composer whose drafts are discarded from the list: its save settles first, then nothing is saved again", async () => {
  vi.useFakeTimers();
  let saved: (m: MailMessage) => void = () => undefined;
  const update = vi.spyOn(api.collab.drafts, "update").mockImplementation(() => new Promise<MailMessage>((r) => (saved = r)));
  const create = vi.spyOn(api.collab.drafts, "create");
  compose.open({ fromDraft: { id: "d1", thread_id: "th1" } as MailMessage });
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
        <MailComposer variant="floating" accounts={[account]} accountId={account.id} initial={{ mode: "new", to: ["a@x.test"], cc: [], bcc: [], subject: "Quote", html: "<p>Hi</p>", showCc: false, showBcc: false, draftId: "d1", threadId: "th1" }} />
      </ConfirmProvider></TooltipProvider></QueryClientProvider>,
    );
  });
  const subject = host.querySelector<HTMLInputElement>("#subject-new")!;
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(subject, text);
      subject.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type("Quote v2");
  await act(async () => vi.advanceTimersByTime(2_000));
  expect(update).toHaveBeenCalledTimes(1);

  // Another conversation's discard leaves it alone.
  await stopComposers(new Set(["th9"]));
  expect(useCompose.getState().open).toBe(true);

  // Its own waits for the save under way, then closes it.
  let done = false;
  const stopping = stopComposers(new Set(["th1"])).then(() => (done = true));
  await act(async () => undefined);
  expect(done).toBe(false);
  await act(async () => saved({ id: "d1", thread_id: "th1", attachments: [] } as unknown as MailMessage));
  await stopping;
  expect(useCompose.getState().open).toBe(false);

  // Typing on, or closing, saves nothing more: the draft is not made again.
  await type("Quote v3");
  await act(async () => vi.advanceTimersByTime(5_000));
  await act(async () => root.render(<></>));
  expect(update).toHaveBeenCalledTimes(1);
  expect(create).not.toHaveBeenCalled();
});

describe("Send after the draft is saved", () => {
  const savedDraft = { id: "d1", thread_id: "th1", attachments: [], from: { email: "me@x.test" }, to: [], cc: [], bcc: [] } as unknown as MailMessage;
  const sentMail = { ...savedDraft, id: "m1", sent_at: "2026-12-16T10:00:00Z" } as unknown as MailMessage;

  async function open(undoSeconds?: number) {
    vi.useFakeTimers();
    if (undoSeconds !== undefined) qc.setQueryData(qk.workspace, { ...db.workspaces[0].workspace, settings: { undo_send_seconds: undoSeconds } } as never);
    const update = vi.spyOn(api.collab.drafts, "update").mockResolvedValue(savedDraft);
    const sendDraft = vi.spyOn(api.collab.drafts, "send").mockResolvedValue(sentMail);
    const onSent = vi.fn();
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
          <MailComposer variant="floating" accounts={[account]} accountId={account.id} onSent={onSent} initial={{ mode: "new", to: ["a@x.test"], cc: [], bcc: [], subject: "Quote", html: "<p>Hi</p>", showCc: false, showBcc: false, draftId: "d1", threadId: "th1" }} />
        </ConfirmProvider></TooltipProvider></QueryClientProvider>,
      );
    });
    const subject = host.querySelector<HTMLInputElement>("#subject-new")!;
    const type = (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(subject, text);
        subject.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const clickSend = () => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Send")!.click());
    // Written, then saved once typing stops.
    await type("Quote v2");
    await act(async () => vi.advanceTimersByTime(2_000));
    expect(update).toHaveBeenCalledTimes(1);
    return { update, sendDraft, onSent, type, clickSend };
  }

  it("holds the saved draft without saving it again when nothing changed since", async () => {
    const { update, sendDraft, onSent, clickSend } = await open();
    await clickSend();
    expect(update).toHaveBeenCalledTimes(1);
    expect(onSent).toHaveBeenCalledWith(savedDraft);
    expect(useHeldSends.getState()).toEqual({ d1: true });
    await act(async () => void (await releaseSend("d1")));
    expect(sendDraft).toHaveBeenCalledWith("d1", undefined, expect.anything());
  });

  it("saves first when something changed after the last save", async () => {
    const { update, onSent, type, clickSend } = await open();
    await type("Quote v3");
    await clickSend();
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1][1]).toMatchObject({ subject: "Quote v3" });
    expect(onSent).toHaveBeenCalledWith(savedDraft);
    await act(async () => void (await releaseSend("d1")));
  });

  it("sends the saved draft with no body when there is no undo window", async () => {
    const { update, sendDraft, onSent, clickSend } = await open(0);
    await clickSend();
    expect(update).toHaveBeenCalledTimes(1);
    expect(sendDraft).toHaveBeenCalledWith("d1", undefined, undefined);
    expect(onSent).toHaveBeenCalledWith(sentMail);
  });
});
