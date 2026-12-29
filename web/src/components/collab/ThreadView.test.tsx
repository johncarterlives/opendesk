import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Editor } from "@tiptap/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@/components/ui/confirm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import { ApiError, setWorkspaceId } from "@/lib/api/client";
import { api, rows } from "@/lib/api/endpoints";
import type { MailAccount, MailThreadDetail } from "@/lib/api/types";
import { useCompose } from "@/lib/collab/compose";
import { qk } from "@/lib/queries";
import { installMock } from "@/mock";
import { db } from "@/mock/db";
import { ThreadView } from "./ThreadView";

// Navigation belongs to the surrounding page; the conversation renders normally.
vi.mock("@tanstack/react-router", async (original) => ({ ...await original<typeof import("@tanstack/react-router")>(), useNavigate: () => vi.fn() }));

let detail: MailThreadDetail;
let account: MailAccount;
let qc: QueryClient;
let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(async () => {
  installMock();
  setWorkspaceId(db.workspaces[0].workspace.id);
  await i18n.changeLanguage("en");
  const accounts = rows(await api.collab.accounts.list());
  account = accounts[0];
  const threads = await api.collab.threads.list({ account_id: account.id });
  detail = await api.collab.threads.get(threads.data[0].id);
  const message = detail.messages.find((m) => !m.draft);
  if (!message) throw new Error("Missing received message");
  detail = {
    ...detail, comments: [], can_act: true,
    account: { ...detail.account, reply_all: true },
    messages: [{ ...message, draft: false, outgoing: false, from: { name: "Sender", email: "sender@example.com" }, to: [{ name: "", email: account.email }], cc: [{ name: "Other", email: "other@example.com" }], reply_to: [] }],
  };
  qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(qk.collabStatus, { enabled: true });
  qc.setQueryData(qk.mailAccounts, []);
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  qc.clear();
  setWorkspaceId(null);
  vi.unstubAllGlobals();
});

function renderMarkup() {
  qc.setQueryData(qk.mailThread(detail.thread.id), detail);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}><TooltipProvider>
      <ThreadView threadId={detail.thread.id} onClose={() => undefined} onAction={() => undefined} markReadOnOpen={false} />
    </TooltipProvider></QueryClientProvider>,
  );
}

/** The footer's reply buttons, in order: the account's usual reply first. */
function replyButtons() {
  const html = renderMarkup();
  const doc = new DOMParser().parseFromString(html, "text/html");
  return [...doc.querySelectorAll("footer button[aria-label]")].map((b) => b.getAttribute("aria-label")).filter((name) => name === "Reply" || name === "Reply all");
}

it("says the conversation is in your Mentions, with a way out, only while you follow it", () => {
  const doc = (following: boolean) => {
    detail = { ...detail, following };
    return new DOMParser().parseFromString(renderMarkup(), "text/html");
  };
  const control = (d: Document) => d.querySelector("button[aria-label='Remove from Mentions']");
  expect(control(doc(true))?.textContent).toBe("In your Mentions");
  expect(control(doc(false))).toBeNull();
  expect(doc(false).body.textContent).not.toContain("In your Mentions");
});

it("offers plain Reply, Forward and Comment buttons, with no mode toggle and no composer", () => {
  const doc = new DOMParser().parseFromString(renderMarkup(), "text/html");
  const names = [...doc.querySelectorAll("footer button[aria-label]")].map((b) => b.getAttribute("aria-label"));
  expect(names).toEqual(["Reply all", "Reply", "Forward", "Comment"]);
  expect(doc.querySelector("footer [aria-pressed]")).toBeNull();
  expect(doc.querySelector('footer [contenteditable="true"]')).toBeNull();
});

it("switches between an internal comment and a reply whose Send comes first", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  qc.setQueryData(qk.mailThread(detail.thread.id), detail);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
      <ThreadView threadId={detail.thread.id} onClose={() => undefined} onAction={() => undefined} markReadOnOpen={false} />
    </ConfirmProvider></TooltipProvider></QueryClientProvider>);
  });
  const switchTo = (name: string) => [...host!.querySelectorAll<HTMLButtonElement>("[role='radiogroup'] [role='radio']")].find((b) => b.textContent === name);
  const comment = host.querySelector<HTMLButtonElement>("footer button[aria-label='Comment']");
  expect(comment).toBeTruthy();
  await act(async () => comment?.click());
  expect(host.querySelector("footer [role='radiogroup']")?.getAttribute("aria-label")).toBe("Choose whether to reply to the sender or comment for your team");
  expect(switchTo("Comment")?.getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).toContain("Only your team sees this. It will not be sent to the sender.");
  expect(host.querySelector('footer [contenteditable="true"]')).not.toBeNull();
  // The account's usual reply opens in the same footer.
  await act(async () => switchTo("Reply all")?.click());
  expect(host.textContent).not.toContain("Only your team sees this. It will not be sent to the sender.");
  expect(host.querySelector('footer [contenteditable="true"]')).not.toBeNull();
  expect(host.querySelector("footer button[aria-label='Reply all']")).toBeNull();
  expect(switchTo("Comment")?.getAttribute("aria-checked")).toBe("false");
  expect(switchTo("Reply all")?.getAttribute("aria-checked")).toBe("true");
  // Send is the composer toolbar's first button.
  const send = [...host.querySelectorAll<HTMLButtonElement>("footer button")].find((b) => b.textContent === "Send");
  const toolbar = send?.parentElement?.parentElement;
  expect(toolbar?.querySelector("button")).toBe(send);
  expect(toolbar?.querySelectorAll("button").length).toBeGreaterThan(3);
});

it("focuses the pinned reply above the quote and keeps the editor across a comment switch", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  qc.setQueryData(qk.mailThread(detail.thread.id), detail);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
      <ThreadView threadId={detail.thread.id} onClose={() => undefined} onAction={() => undefined} markReadOnOpen={false} />
    </ConfirmProvider></TooltipProvider></QueryClientProvider>);
  });
  const switchTo = (name: string) => [...host!.querySelectorAll<HTMLButtonElement>("[role='radiogroup'] [role='radio']")].find((b) => b.textContent === name);
  await act(async () => host?.querySelector<HTMLButtonElement>("footer button[aria-label='Reply all']")?.click());
  const editor = host.querySelector<HTMLElement & { editor: Editor }>('footer .tiptap[contenteditable="true"]');
  expect(editor).not.toBeNull();
  for (let i = 0; i < 2; i++) await act(async () => frames.splice(0).forEach((cb) => cb(0)));
  expect(document.activeElement).toBe(editor);
  expect(editor?.editor.state.selection.from).toBe(1);
  await act(async () => { editor?.editor.commands.insertContent("My reply"); });
  const caret = editor?.editor.state.selection.from;
  await act(async () => switchTo("Comment")?.click());
  const back = host.querySelector<HTMLButtonElement>("footer [role='radio'][aria-checked='false']");
  back?.focus();
  frames.length = 0;
  await act(async () => back?.click());
  await act(async () => frames.splice(0).forEach((cb) => cb(0)));
  expect(host.querySelector('footer .tiptap[contenteditable="true"]')).toBe(editor);
  expect(document.activeElement).toBe(editor);
  expect(editor?.editor.state.selection.from).toBe(caret);
  expect(editor?.textContent).toMatch(/^My reply/);
});

it("sends the edited quote and keeps its reply target when more mail arrives", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const typing = vi.spyOn(api.collab.threads, "typing").mockResolvedValue();
  const threadId = "reply-quote-thread";
  const original = {
    ...detail.messages[0], id: "original-message", thread_id: threadId,
    body_text: "Original text.\nSecond line.", body_html: "<p>Original text.</p><img src=\"https://example.com/tracker\">",
  };
  detail = { ...detail, thread: { ...detail.thread, id: threadId }, messages: [original] };
  const loadThread = vi.spyOn(api.collab.threads, "get").mockImplementation(async () => detail);
  qc.setQueryData(qk.mailThread(detail.thread.id), detail);
  const workspace = db.workspaces[0].workspace;
  qc.setQueryData(qk.workspace, { ...workspace, settings: { ...workspace.settings, undo_send_seconds: 0 } });
  const send = vi.spyOn(api.collab, "send").mockResolvedValue({ ...original, id: "sent-reply", outgoing: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
      <ThreadView threadId={detail.thread.id} onClose={() => undefined} onAction={() => undefined} markReadOnOpen={false} />
    </ConfirmProvider></TooltipProvider></QueryClientProvider>);
  });
  await act(async () => host?.querySelector<HTMLButtonElement>("footer button[aria-label='Reply all']")?.click());
  const editable = host.querySelector<HTMLElement & { editor: Editor }>('.tiptap[contenteditable="true"]');
  const originalQuote = editable?.querySelector("blockquote.gmail_quote");
  expect(originalQuote?.textContent).toContain("Original message");
  expect(originalQuote?.textContent).toContain("Cc: Other <other@example.com>");
  expect(originalQuote?.textContent).toContain("Original text.");
  expect(originalQuote?.querySelector("img")).toBeNull();
  const sendButton = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Send");
  await act(async () => sendButton?.click());
  expect(send).not.toHaveBeenCalled(); // The quote alone is an empty reply.
  const dialog = document.querySelector("[role=alertdialog], [role=dialog]");
  const cancel = [...(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => b.textContent === "Cancel");
  expect(cancel).toBeTruthy();
  await act(async () => cancel?.click());
  if (!editable) throw new Error("Missing mail editor");
  await act(async () => {
    editable.focus();
    const edited = editable.editor.getHTML().replace("Second line.", "Trimmed quote.");
    editable.editor.commands.setContent("<p>My reply.</p>" + edited);
    detail = {
      ...detail,
      messages: [original, { ...original, id: "newer-message", body_text: "Newer mail.", from: { name: "Second sender", email: "second@example.com" } }],
    };
    qc.setQueryData(qk.mailThread(detail.thread.id), detail);
  });
  expect(typing).toHaveBeenCalledWith(threadId, true);
  await act(async () => {
    detail = { ...detail, thread: { ...detail.thread, last_sent_id: "teammate-reply" } };
    qc.setQueryData(qk.mailThread(threadId), detail);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  expect(sendButton?.disabled).toBe(true);
  await act(async () => sendButton?.click());
  expect(send).not.toHaveBeenCalled();
  const reviewed = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "I've reviewed the reply");
  await act(async () => reviewed?.click());
  await act(async () => sendButton?.click());
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][1]).toEqual({ reply_after: "teammate-reply" });
  expect(typing).toHaveBeenLastCalledWith(threadId, false);
  typing.mockRestore();
  const sent = send.mock.calls[0][0];
  expect(sent.message_id).toBe(original.id);
  expect(sent.body_html).toContain("My reply.");
  expect(sent.body_html).toContain('<blockquote class="gmail_quote">');
  expect(sent.body_html).toContain("Trimmed quote.");
  expect(sent.body_html).not.toContain("Second line.");
  send.mockRestore();
  loadThread.mockRestore();
});

it("answers or forwards an earlier message from under it, never with what was written to another one", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const threadId = "earlier-message-thread";
  const received = { ...detail.messages[0], thread_id: threadId, cc: [], attachments: [] };
  const ours = { ...received, id: "our-answer", outgoing: true, from: { name: "Us", email: account.email }, to: [{ name: "Customer", email: "customer@example.com" }], body_text: "Our answer.", body_html: "<p>Our answer.</p>" };
  const newest = { ...received, id: "newest", from: { name: "Newest", email: "newest@example.com" }, body_text: "Blocked.", body_html: "<p>Blocked.</p>" };
  detail = { ...detail, thread: { ...detail.thread, id: threadId }, messages: [ours, newest] };
  const loadThread = vi.spyOn(api.collab.threads, "get").mockImplementation(async () => detail);
  const saveDraft = vi.spyOn(api.collab.drafts, "create").mockResolvedValue({ ...newest, id: "saved-draft", draft: true });
  qc.setQueryData(qk.mailThread(threadId), detail);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
      <ThreadView threadId={threadId} onClose={() => undefined} onAction={() => undefined} markReadOnOpen={false} />
    </ConfirmProvider></TooltipProvider></QueryClientProvider>);
  });
  const underMessage = (name: string) => [...host!.querySelectorAll<HTMLButtonElement>("article button")].filter((b) => b.textContent === name);
  const editable = () => host!.querySelector<HTMLElement & { editor: Editor }>('.tiptap[contenteditable="true"]')!;
  // The newest message is answered from the bar at the bottom.
  expect(underMessage("Forward")).toHaveLength(0);
  await act(async () => host?.querySelector<HTMLButtonElement>("button[aria-expanded='false'][aria-label*='Us']")?.click());
  expect(underMessage("Forward")).toHaveLength(1);
  expect(underMessage("Reply all")).toHaveLength(0);

  // A reply to the newest message, half written, then a reply to ours instead.
  await act(async () => host?.querySelector<HTMLButtonElement>("footer button[aria-label='Reply']")?.click());
  expect(editable().textContent).toContain("Blocked.");
  await act(async () => editable().focus());
  await act(async () => void editable().editor.commands.insertContentAt(0, "<p>Half written.</p>"));
  await act(async () => underMessage("Reply")[0].click());
  expect(editable().textContent).toContain("Our answer.");
  expect(editable().textContent).not.toContain("Half written.");
  expect(host.textContent).toContain("customer@example.com");
  // What was half written is kept as a draft of the message it answers.
  expect(saveDraft).toHaveBeenCalledTimes(1);
  expect(saveDraft.mock.calls[0][0]).toMatchObject({ message_id: "newest", mode: "reply" });
  expect(saveDraft.mock.calls[0][0].body_html).toContain("Half written.");

  await act(async () => underMessage("Forward")[0].click());
  expect(editable().textContent).toContain("Forwarded message");
  expect(editable().textContent).toContain("Our answer.");
  expect(editable().textContent).not.toContain("Blocked.");

  // Opened and left as it was, it is not remembered: the bar answers the newest message again.
  await act(async () => underMessage("Reply")[0].click());
  expect(editable().textContent).toContain("Our answer.");
  await act(async () => root?.unmount());
  root = createRoot(host);
  await act(async () => {
    root?.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
      <ThreadView threadId={threadId} onClose={() => undefined} onAction={() => undefined} markReadOnOpen={false} />
    </ConfirmProvider></TooltipProvider></QueryClientProvider>);
  });
  await act(async () => host?.querySelector<HTMLButtonElement>("footer button[aria-label='Reply']")?.click());
  expect(editable().textContent).toContain("Blocked.");
  expect(editable().textContent).not.toContain("Our answer.");
  saveDraft.mockRestore();
  loadThread.mockRestore();
});

it("keeps an unsent answer for each message, also when saving it as a draft fails", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  const threadId = "two-answers-thread";
  const received = { ...detail.messages[0], thread_id: threadId, cc: [], attachments: [] };
  const earlier = { ...received, id: "earlier", from: { name: "Earlier", email: "earlier@example.com" }, body_text: "First.", body_html: "<p>First.</p>" };
  const newest = { ...received, id: "newest", from: { name: "Newest", email: "newest@example.com" }, body_text: "Second.", body_html: "<p>Second.</p>" };
  detail = { ...detail, thread: { ...detail.thread, id: threadId }, messages: [earlier, newest] };
  const loadThread = vi.spyOn(api.collab.threads, "get").mockImplementation(async () => detail);
  const saveDraft = vi.spyOn(api.collab.drafts, "create").mockRejectedValue(new Error("offline"));
  const updateDraft = vi.spyOn(api.collab.drafts, "update").mockResolvedValue({ ...newest, id: "earlier-draft", draft: true });
  qc.setQueryData(qk.mailThread(threadId), detail);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
      <ThreadView threadId={threadId} onClose={() => undefined} onAction={() => undefined} markReadOnOpen={false} />
    </ConfirmProvider></TooltipProvider></QueryClientProvider>);
  });
  const editable = () => host!.querySelector<HTMLElement & { editor: Editor }>('.tiptap[contenteditable="true"]')!;
  const write = async (text: string) => {
    await act(async () => editable().focus());
    await act(async () => void editable().editor.commands.insertContentAt(0, `<p>${text}</p>`));
  };
  const footerReply = () => act(async () => host?.querySelector<HTMLButtonElement>("footer button[aria-label='Reply']")?.click());
  const replyUnder = () => act(async () => [...host!.querySelectorAll<HTMLButtonElement>("article button")].find((b) => b.textContent === "Reply")?.click());
  await act(async () => host?.querySelector<HTMLButtonElement>("button[aria-expanded='false'][aria-label*='Earlier']")?.click());

  await footerReply();
  await write("To the newest.");
  // Its save fails, and an answer to the earlier message is written meanwhile.
  await replyUnder();
  expect(saveDraft).toHaveBeenCalledTimes(1);
  saveDraft.mockResolvedValue({ ...newest, id: "earlier-draft", draft: true });
  await write("To the earlier one.");
  // Reply under the message being answered goes on with it.
  await replyUnder();
  expect(editable().textContent).toContain("To the earlier one.");
  expect(saveDraft).toHaveBeenCalledTimes(1);

  // Closed and answered again: each message has its own text, and a saved one goes on as the same draft.
  const reopen = async (open: () => Promise<void>) => {
    await act(async () => root?.unmount());
    root = createRoot(host!);
    await act(async () => {
      root?.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
        <ThreadView threadId={threadId} onClose={() => undefined} onAction={() => undefined} markReadOnOpen={false} />
      </ConfirmProvider></TooltipProvider></QueryClientProvider>);
    });
    await act(async () => host?.querySelector<HTMLButtonElement>("button[aria-expanded='false'][aria-label*='Earlier']")?.click());
    await open();
  };
  await reopen(footerReply);
  expect(editable().textContent).toContain("To the earlier one.");
  expect(editable().textContent).not.toContain("To the newest.");
  expect(saveDraft).toHaveBeenCalledTimes(2);
  expect(saveDraft.mock.calls[1][0]).toMatchObject({ message_id: "earlier" });
  await write("More.");
  await act(async () => root?.unmount());
  expect(updateDraft).toHaveBeenCalledTimes(1);
  expect(updateDraft.mock.calls[0][0]).toBe("earlier-draft");

  // The other answer is still there, once this one is discarded.
  root = createRoot(host);
  await reopen(replyUnder);
  await act(async () => host?.querySelector<HTMLButtonElement>("footer button[aria-label^='Discard']")?.click());
  const remove = vi.spyOn(api.collab.drafts, "remove").mockResolvedValue(undefined as never);
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button, [role=dialog] button")].find((b) => b.textContent?.startsWith("Discard"))?.click());
  expect(remove).toHaveBeenCalledTimes(1);
  await footerReply();
  expect(editable().textContent).toContain("To the newest.");
  expect(editable().textContent).not.toContain("To the earlier one.");
  for (const spy of [remove, updateDraft, saveDraft, loadThread]) spy.mockRestore();
});

it("opens a reply that was not sent or saved again in its conversation, ready to send", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  const threadId = "failed-reply-thread";
  const received = { ...detail.messages[0], thread_id: threadId, cc: [], attachments: [] };
  const ours = { ...received, id: "our-first", outgoing: true, from: { name: "Us", email: account.email }, to: [{ name: "Customer", email: "customer@example.com" }] };
  const newest = { ...received, id: "newest", from: { name: "Newest", email: "newest@example.com" }, body_text: "Again.", body_html: "<p>Again.</p>" };
  // They have written before: the reply is checked against that message.
  detail = { ...detail, thread: { ...detail.thread, id: threadId, last_sent_id: "our-first" }, messages: [ours, newest] };
  const offline = () => new ApiError({ status: 0, title: "Network error" });
  const spies = [
    vi.spyOn(api.collab.threads, "get").mockImplementation(async () => detail),
    vi.spyOn(api.collab.drafts, "create").mockRejectedValue(offline()),
  ];
  const send = vi.spyOn(api.collab, "send").mockRejectedValue(offline());
  const failed = vi.spyOn(toast, "failed").mockReturnValue("failed");
  qc.setQueryData(qk.mailThread(threadId), detail);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
      <ThreadView threadId={threadId} onClose={() => undefined} onAction={() => undefined} markReadOnOpen={false} />
    </ConfirmProvider></TooltipProvider></QueryClientProvider>);
  });
  const editable = () => host!.querySelector<HTMLElement & { editor: Editor }>('.tiptap[contenteditable="true"]')!;
  const button = (name: string) => [...host!.querySelectorAll<HTMLButtonElement>("footer button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name);
  await act(async () => button("Reply")?.click());
  await act(async () => editable().focus());
  await act(async () => void editable().editor.commands.insertContentAt(0, "<p>My answer.</p>"));
  await act(async () => button("Send")?.click());
  await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  expect(editable()).toBeNull();
  // Another reply is started meanwhile; both are kept.
  await act(async () => button("Reply")?.click());
  expect(editable().textContent).not.toContain("My answer.");
  await act(async () => failed.mock.calls[0][3].onClick());
  expect(editable().textContent).toContain("My answer.");
  expect(useCompose.getState().open).toBe(false);
  expect(button("Send")?.disabled).toBe(false);
  await act(async () => button("Send")?.click());
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1][0]).toMatchObject({ mode: "reply", message_id: "newest" });
  expect(send.mock.calls[1][1]).toMatchObject({ reply_after: "our-first" });
  for (const spy of [...spies, send, failed]) spy.mockRestore();
});

it("keeps AI feedback beside the pinned composer mode switch", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const received = detail.messages[0];
  detail = {
    ...detail,
    messages: [
      received,
      {
        ...received, id: "ai-draft-message", draft: true, draft_version: "v1", outgoing: true, in_reply_to_id: received.id,
        from: { name: "", email: account.email }, to: [{ name: "Sender", email: "sender@example.com" }], cc: [],
        drafted_by_ai: "aidevops", ai_draft: { id: "ai-1", client: "aidevops", outcome: null, has_feedback: false },
      },
    ],
  };
  qc.setQueryData(qk.mailThread(detail.thread.id), detail);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
      <ThreadView threadId={detail.thread.id} onClose={() => undefined} onAction={() => undefined} markReadOnOpen={false} />
    </ConfirmProvider></TooltipProvider></QueryClientProvider>);
  });
  const footerFeedback = () => [...host!.querySelectorAll<HTMLButtonElement>("footer button")].find((b) => b.textContent === "Give feedback");
  // Waiting: the draft's own row offers it, the bar does not.
  expect(footerFeedback()).toBeUndefined();
  const row = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("AI draft by aidevops"));
  await act(async () => row?.click());
  // The footer takes over feedback while the draft row is hidden.
  expect(host.textContent).not.toContain("AI draft by aidevops");
  expect(host.querySelector("footer [role='radiogroup']")?.parentElement?.parentElement?.contains(footerFeedback()!)).toBe(true);
  await act(async () => footerFeedback()?.click());
  expect(document.querySelector("[role=dialog]")?.textContent).toContain("Feedback on this AI draft");
});

it("keeps an unread conversation unread while its AI draft is reviewed and discarded, and asks for feedback at once", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const remove = vi.spyOn(api.collab.drafts, "remove").mockResolvedValue(undefined as never);
  const received = detail.messages[0];
  detail = {
    ...detail,
    thread: { ...detail.thread, unread: true },
    messages: [
      { ...received, unread: true },
      {
        ...received, id: "ai-draft-message", draft: true, draft_version: "v1", outgoing: true, unread: false, in_reply_to_id: received.id,
        from: { name: "", email: account.email }, to: [{ name: "Sender", email: "sender@example.com" }], cc: [],
        drafted_by_ai: "aidevops", ai_draft: { id: "ai-1", client: "aidevops", outcome: null, has_feedback: false },
      },
    ],
  };
  qc.setQueryData(qk.mailThread(detail.thread.id), detail);
  const onAction = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<QueryClientProvider client={qc}><TooltipProvider><ConfirmProvider>
      <ThreadView threadId={detail.thread.id} onClose={() => undefined} onAction={onAction} markReadOnOpen />
    </ConfirmProvider></TooltipProvider></QueryClientProvider>);
  });
  // Opened on the waiting draft: not read.
  expect(onAction).not.toHaveBeenCalled();
  const row = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("AI draft by aidevops"));
  await act(async () => row?.click());
  await act(async () => host?.querySelector<HTMLButtonElement>("button[aria-label='Discard']")?.click());
  const confirm = [...document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button, [role=dialog] button")].find((b) => b.textContent === "Discard");
  await act(async () => confirm?.click());
  expect(remove).toHaveBeenCalledWith("ai-draft-message", "v1");
  // Discarded: still unread, and the feedback form is open with "Should not have answered" chosen.
  expect(onAction).not.toHaveBeenCalled();
  const dialog = [...document.querySelectorAll("[role=dialog]")].find((d) => d.textContent?.includes("Feedback on this AI draft"));
  expect(dialog?.textContent).toContain("Should not have answered");
});

it("uses the account's Reply all default and keeps Reply after it", async () => {
  await api.collab.accounts.update(account.id, { reply_all: true });
  detail.account = (await api.collab.threads.get(detail.thread.id)).account;
  expect(replyButtons()).toEqual(["Reply all", "Reply"]);
});
it("uses the live account preference ahead of a stale conversation default", () => {
  qc.setQueryData(qk.mailAccounts, [{ ...account, reply_all: false }]);
  expect(replyButtons()).toEqual(["Reply", "Reply all"]);
  detail.account.reply_all = false;
  qc.setQueryData(qk.mailAccounts, [{ ...account, reply_all: true }]);
  expect(replyButtons()).toEqual(["Reply all", "Reply"]);
});
it("keeps Reply first for disabled preferences and older servers without the field", () => {
  detail.account.reply_all = false;
  expect(replyButtons()).toEqual(["Reply", "Reply all"]);
  delete detail.account.reply_all;
  expect(replyButtons()).toEqual(["Reply", "Reply all"]);
});
it("offers only Reply when Reply all adds no recipient", () => {
  detail.messages[0].cc = [];
  expect(replyButtons()).toEqual(["Reply"]);
});

it("names in the reply field who the reply goes to: the sender, or its recipient when the account wrote last", () => {
  const field = () => new DOMParser().parseFromString(renderMarkup(), "text/html").querySelector("footer button[aria-label='Reply']")?.textContent ?? "";
  const first = detail.messages[0];
  detail.messages = [{ ...first, cc: [], from: { name: "Nora Okafor", email: "nora@example.com" }, to: [{ name: "", email: account.email }], reply_to: [] }];
  expect(field()).toContain("Reply to Nora Okafor");
  detail.messages = [{ ...first, cc: [], from: { name: "Maya", email: account.email }, to: [{ name: "Nora Okafor", email: "nora@example.com" }], reply_to: [], outgoing: true }];
  expect(field()).toContain("Reply to Nora Okafor");
});
