import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/confirm";
import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import { ApiError, setWorkspaceId } from "@/lib/api/client";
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
        <MailComposer variant="floating" accounts={[account]} accountId={account.id} initial={{ mode: "new", to: ["a@x.test"], cc: [], bcc: [], subject: "Quote", html: "<p>Hi</p>", showCc: false, showBcc: false, draftId: "d1", draftVersion: "v1", threadId: "th1" }} />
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
  const savedDraft = { id: "d1", thread_id: "th1", draft_version: "v2", attachments: [], from: { email: "me@x.test" }, to: [], cc: [], bcc: [] } as unknown as MailMessage;
  const sentMail = { ...savedDraft, id: "m1", sent_at: "2026-12-16T10:00:00Z" } as unknown as MailMessage;

  async function open(undoSeconds?: number) {
    vi.useFakeTimers();
    if (undoSeconds !== undefined) qc.setQueryData(qk.workspace, { ...db.workspaces[0].workspace, settings: { undo_send_seconds: undoSeconds } } as never);
    const update = vi.spyOn(api.collab.drafts, "update").mockResolvedValue(savedDraft);
    const sendDraft = vi.spyOn(api.collab.drafts, "send").mockResolvedValue(sentMail);
    const onSent = vi.fn();
    const onDiscard = vi.fn();
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
          <MailComposer variant="floating" accounts={[account]} accountId={account.id} onSent={onSent} onDiscard={onDiscard} initial={{ mode: "new", to: ["a@x.test"], cc: [], bcc: [], subject: "Quote", html: "<p>Hi</p>", showCc: false, showBcc: false, draftId: "d1", draftVersion: "v1", threadId: "th1" }} />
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
    expect(update.mock.calls[0][2]).toBe("v1");
    const discard = async () => {
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Discard"]')!.click());
      await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((b) => b.textContent === "Discard")!.click());
      return onDiscard.mock.calls[0];
    };
    return { update, sendDraft, onSent, type, clickSend, discard };
  }

  it.each(["edited", "removed"])("stops autosave when the open draft is %s live and keeps my text", async (event) => {
    const { update, sendDraft, type, clickSend } = await open(0);
    const refresh = (messages: MailMessage[]) => act(async () => {
      qc.setQueryData(qk.mailThread("th1"), { messages });
      await vi.advanceTimersByTimeAsync(5);
    });
    const mine = { ...savedDraft, draft: true };
    await refresh([mine]);
    expect(host.textContent).not.toContain("This draft changed");
    await type("Keep this local subject");
    await refresh(event === "removed" ? [] : [{ ...mine, draft_version: "v3", subject: "Their subject" }]);
    expect(host.textContent).toContain("This draft changed");
    expect(host.querySelector<HTMLInputElement>("#subject-new")?.value).toBe("Keep this local subject");
    await act(async () => vi.advanceTimersByTime(2_000));
    await clickSend();
    expect(update).toHaveBeenCalledTimes(1);
    expect(sendDraft).not.toHaveBeenCalled();
  });

  it("recognizes its own live update arriving before the save response", async () => {
    const { update, type } = await open(0);
    const mine = { ...savedDraft, draft: true, draft_version: "v3" };
    let finish!: () => void;
    update.mockReturnValueOnce(new Promise<MailMessage>((resolve) => { finish = () => resolve(mine); }));
    await type("Quote v3");
    await act(async () => vi.advanceTimersByTime(2_000));
    await act(async () => {
      qc.setQueryData(qk.mailThread("th1"), { messages: [mine] });
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(host.textContent).not.toContain("This draft changed");
    await act(async () => finish());
    expect(host.textContent).not.toContain("This draft changed");
    await type("Quote v4");
    await act(async () => vi.advanceTimersByTime(2_000));
    expect(update.mock.calls[2][2]).toBe("v3");
  });

  it.each(["saved", "conflict"])("waits for the pending save before discarding only my revision (%s)", async (outcome) => {
    const { update, discard, type } = await open();
    const remove = vi.spyOn(api.collab.drafts, "remove").mockResolvedValue(undefined);
    let settle!: () => void;
    update.mockReturnValueOnce(new Promise<MailMessage>((resolve, reject) => {
      settle = () => outcome === "saved" ? resolve({ ...savedDraft, draft_version: "v3" }) : reject(new ApiError({ status: 409, code: "draft_changed" }));
    }));
    await type("Quote v3");
    await act(async () => vi.advanceTimersByTime(2_000));
    expect(update).toHaveBeenCalledTimes(2);
    const [removed] = await discard();
    expect(remove).not.toHaveBeenCalled();
    await act(async () => {
      settle();
      expect(await removed).toBe(outcome === "saved");
    });
    if (outcome === "saved") expect(remove).toHaveBeenCalledWith("d1", "v3");
    else expect(remove).not.toHaveBeenCalled();
  });

  it("keeps local edits without sending or recreating a draft when a teammate saves first", async () => {
    const { update, sendDraft, type, clickSend } = await open(5);
    update.mockRejectedValueOnce(new ApiError({ status: 409, code: "draft_changed" }));
    const create = vi.spyOn(api.collab.drafts, "create");
    await type("Keep my unsent edits");
    await clickSend();
    expect(sendDraft).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(useHeldSends.getState()).toEqual({});
    expect(host.querySelector<HTMLInputElement>("#subject-new")?.value).toBe("Keep my unsent edits");
    expect(host.textContent).toContain("This draft changed");
  });

  it("holds the saved draft without saving it again when nothing changed since", async () => {
    const { update, sendDraft, onSent, clickSend } = await open();
    await clickSend();
    expect(update).toHaveBeenCalledTimes(1);
    expect(onSent).toHaveBeenCalledWith(savedDraft);
    expect(useHeldSends.getState()).toEqual({ d1: true });
    await act(async () => void (await releaseSend("d1")));
    expect(sendDraft).toHaveBeenCalledWith("d1", undefined, expect.objectContaining({ query: { draft_version: "v2" } }));
  });

  it("saves first when something changed after the last save", async () => {
    const { update, onSent, type, clickSend } = await open();
    await type("Quote v3");
    await clickSend();
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1][1]).toMatchObject({ subject: "Quote v3" });
    expect(update.mock.calls[1][2]).toBe("v2");
    expect(onSent).toHaveBeenCalledWith(savedDraft);
    await act(async () => void (await releaseSend("d1")));
  });

  const enter = (el: HTMLElement) => act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
  });
  const write = (el: HTMLInputElement, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const fix = async (email: string, text: string) => {
    await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="Edit ${email}"]`)!.click());
    const input = host.querySelector<HTMLInputElement>(`input[aria-label="Edit ${email}"]`)!;
    await write(input, text);
    return input;
  };

  it("sends to the address as fixed when Send is pressed from the keyboard in it", async () => {
    const { sendDraft } = await open(0);
    await enter(await fix("a@x.test", "b@x.test"));
    expect(sendDraft).toHaveBeenCalledTimes(1);
    expect(sendDraft.mock.calls[0][1]).toMatchObject({ to: ["b@x.test"] });
  });

  it("sends to an address typed just before Send is pressed from the keyboard", async () => {
    const { sendDraft } = await open(0);
    const to = host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await write(to, "b@x.test");
    await enter(to);
    expect(sendDraft.mock.calls[0][1]).toMatchObject({ to: ["a@x.test", "b@x.test"] });
  });

  it("sends nothing while a recipient is not an address", async () => {
    const { sendDraft, clickSend } = await open(0);
    const input = await fix("a@x.test", "b at x");
    await act(async () => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await clickSend();
    expect(sendDraft).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("is not an email address");
    await write(input, "b@x.test");
    await act(async () => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await clickSend();
    expect(sendDraft.mock.calls[0][1]).toMatchObject({ to: ["b@x.test"] });
  });

  it("sends the saved draft with no body when there is no undo window", async () => {
    const { update, sendDraft, onSent, clickSend } = await open(0);
    await clickSend();
    expect(update).toHaveBeenCalledTimes(1);
    expect(sendDraft).toHaveBeenCalledWith("d1", undefined, { query: { draft_version: "v2" } });
    expect(onSent).toHaveBeenCalledWith(sentMail);
  });
});
