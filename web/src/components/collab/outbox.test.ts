import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailMessage } from "@/lib/api/types";

const send = vi.fn();
vi.mock("@/lib/api/endpoints", () => ({
  api: { collab: { drafts: { send: (...a: unknown[]) => send(...a) } } },
}));
type Action = { label: string; onClick: () => void };
/** The notices shown, so a test can press their buttons. */
const notices = vi.hoisted(() => ({
  pending: [] as { msg: string; action?: Action }[],
  failed: [] as { msg: string; action: Action; cancel: Action }[],
}));
vi.mock("@/components/ui/toast", () => ({
  toast: {
    held: () => "toast", dismiss: () => {}, info: () => {}, success: () => {}, error: () => {},
    pending: (msg: string, action?: Action) => (notices.pending.push({ msg, action }), "pending"),
    failed: (msg: string, _detail: string, action: Action, cancel: Action) => (notices.failed.push({ msg, action, cancel }), "failed"),
  },
}));

const { flushSends, holdSend, queueSend, releaseSend, undoSend, undoSendSeconds, useHeldSends } = await import("./outbox");
const { setActiveAccount, setWorkspaceId } = await import("@/lib/api/client");
const { useSession } = await import("@/lib/session");

/** What a request sent with no account or workspace pinned carries. */
const plain = { keepalive: false, as: undefined, workspace: undefined };

const sent = { id: "m1", thread_id: "th1", from: { email: "me@x.test" }, sent_at: new Date().toISOString() } as unknown as MailMessage;
const held = (draftId: string, reopen = vi.fn()) => ({ draftId, from: "me@x.test", reopen });

describe("collab outbox", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    send.mockReset();
    send.mockImplementation(() => Promise.resolve(sent));
    setActiveAccount(null);
    setWorkspaceId(null);
  });
  afterEach(async () => {
    await flushSends();
    vi.useRealTimers();
  });

  it("sends the saved draft once, when its window ends", () => {
    holdSend(held("d1"), 10);
    expect(useHeldSends.getState().d1).toBe(true);
    vi.advanceTimersByTime(9_000);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    // No body: the draft goes out as saved.
    expect(send).toHaveBeenCalledWith("d1", undefined, plain);
    vi.advanceTimersByTime(30_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(useHeldSends.getState().d1).toBeUndefined();
  });

  it("sends nothing after Undo, even with a snooze time, and opens the draft again", () => {
    const reopen = vi.fn();
    holdSend({ ...held("d2", reopen), snoozeUntil: "2030-01-02T15:00:00Z" }, 10);
    undoSend("d2");
    vi.advanceTimersByTime(20_000);
    expect(send).not.toHaveBeenCalled();
    expect(reopen).toHaveBeenCalledTimes(1);
    expect(useHeldSends.getState().d2).toBeUndefined();
  });

  it("sends once with Send now, not again when the window ends", () => {
    holdSend(held("d3"), 10);
    void releaseSend("d3");
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20_000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends at once with no window", () => {
    holdSend(held("d4"), 0);
    expect(send).toHaveBeenCalledWith("d4", undefined, plain);
  });

  it("sends every held draft by its id, with keepalive, when the page closes", async () => {
    const snoozeUntil = "2030-01-02T15:00:00Z";
    holdSend(held("d5"), 30);
    holdSend({ ...held("d6"), snoozeUntil }, 30);
    await flushSends({ keepalive: true });
    expect(send).toHaveBeenCalledWith("d5", undefined, { ...plain, keepalive: true });
    expect(send).toHaveBeenCalledWith("d6", undefined, { ...plain, keepalive: true, query: { snooze_until: snoozeUntil } });
    vi.advanceTimersByTime(30_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("sends a held draft at once, as the account it was written in, when the account changes", () => {
    setActiveAccount("u1");
    setWorkspaceId("w1");
    useSession.setState({ workspaceId: "w1" });
    holdSend(held("d7"), 30);
    expect(send).not.toHaveBeenCalled();
    setActiveAccount("u2");
    useSession.setState({ workspaceId: "w1" });
    expect(send).toHaveBeenCalledWith("d7", undefined, { keepalive: false, as: "u1", workspace: "w1" });
    expect(useHeldSends.getState().d7).toBeUndefined();
  });

  it("waits the workspace's email undo window, five seconds by default", () => {
    expect(undoSendSeconds(undefined)).toBe(5);
    expect(undoSendSeconds({ undo_send_seconds: 0 })).toBe(0);
    expect(undoSendSeconds({ undo_send_seconds: 20 })).toBe(20);
  });

  it("keeps a failed send on screen with Retry, which sends it again, and Open draft", async () => {
    notices.failed.length = 0;
    send.mockImplementationOnce(() => Promise.reject(new Error("provider down")));
    const reopen = vi.fn();
    holdSend(held("d8", reopen), 0);
    await vi.waitFor(() => expect(notices.failed).toHaveLength(1));
    notices.failed[0].action.onClick();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    notices.failed[0].cancel.onClick();
    expect(reopen).toHaveBeenCalledTimes(1);
  });
});

describe("collab outbox: a send handed off by its composer", () => {
  const saved = { id: "d20", thread_id: "th1", from: { email: "me@x.test" } } as unknown as MailMessage;
  /** A save that settles when the test says. */
  function slowSave() {
    let done: (ok: boolean) => void = () => undefined;
    const save = vi.fn(() => new Promise<MailMessage>((resolve, reject) => (done = (ok) => (ok ? resolve(saved) : reject(new Error("not saved"))))));
    return { save, finish: (ok = true) => done(ok) };
  }
  const queued = (over: Partial<Parameters<typeof queueSend>[0]> = {}) => ({ from: "me@x.test", save: vi.fn(() => Promise.resolve(saved)), sendNow: vi.fn(() => Promise.resolve(sent)), reopen: vi.fn(), ...over });

  beforeEach(() => {
    vi.useFakeTimers();
    send.mockReset();
    send.mockImplementation(() => Promise.resolve(sent));
    notices.pending.length = 0;
    notices.failed.length = 0;
  });
  afterEach(async () => {
    await flushSends();
    vi.useRealTimers();
  });

  it("saves in the background, then holds the draft for the window and sends it as saved", async () => {
    const { save, finish } = slowSave();
    const q = queued({ save, draftId: "d20" });
    queueSend(q, 10);
    // Saving: shown with Undo, the draft hidden from its conversation, nothing sent.
    expect(notices.pending[0].action?.label).toBeTruthy();
    expect(useHeldSends.getState().d20).toBe(true);
    finish();
    await vi.waitFor(() => expect(useHeldSends.getState().d20).toBe(true));
    vi.advanceTimersByTime(10_000);
    expect(send).toHaveBeenCalledWith("d20", undefined, plain);
    expect(q.sendNow).not.toHaveBeenCalled();
  });

  it("Undo while it saves sends nothing and opens the saved draft once the save settles", async () => {
    const { save, finish } = slowSave();
    const q = queued({ save });
    queueSend(q, 10);
    notices.pending[0].action!.onClick();
    expect(q.reopen).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(q.reopen).toHaveBeenCalledWith(saved));
    vi.advanceTimersByTime(30_000);
    expect(send).not.toHaveBeenCalled();
    expect(useHeldSends.getState().d20).toBeUndefined();
  });

  it("sends straight away with no window, without saving first", async () => {
    const q = queued();
    queueSend(q, 0);
    await vi.waitFor(() => expect(q.sendNow).toHaveBeenCalledTimes(1));
    expect(q.save).not.toHaveBeenCalled();
  });

  it("sends plain Send straight away when the save fails, as without a window", async () => {
    const q = queued({ save: vi.fn(() => Promise.reject(new Error("not saved"))) });
    queueSend(q, 10);
    await vi.waitFor(() => expect(q.sendNow).toHaveBeenCalledTimes(1));
    expect(notices.failed).toHaveLength(0);
  });

  it("never skips the window for Send and snooze: a failed save stays on screen to retry or open", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("not saved")).mockResolvedValue(saved);
    const q = queued({ save, snoozeUntil: "2030-01-02T15:00:00Z" });
    queueSend(q, 10);
    await vi.waitFor(() => expect(notices.failed).toHaveLength(1));
    expect(q.sendNow).not.toHaveBeenCalled();
    notices.failed[0].cancel.onClick();
    expect(q.reopen).toHaveBeenCalledWith(null);
    // Retry saves again and holds it.
    notices.failed[0].action.onClick();
    await vi.waitFor(() => expect(useHeldSends.getState().d20).toBe(true));
    expect(save).toHaveBeenCalledTimes(2);
  });
});
