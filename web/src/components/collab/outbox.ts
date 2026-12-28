import { create } from "zustand";
import { errorMessage, getActiveAccount, getWorkspaceId, inWorkspace, isApiError } from "@/lib/api/client";
import { api } from "@/lib/api/endpoints";
import { sendQuery } from "@/lib/collab/sendQuery";
import type { MailMessage, MailThreadDetail, WorkspaceSettings } from "@/lib/api/types";
import { compose } from "@/lib/collab/compose";
import { qk } from "@/lib/queries";
import { queryClient as qc } from "@/lib/queryClient";
import { beforeSignOut, useSession } from "@/lib/session";
import { i18n } from "@/i18n";
import { toast } from "@/components/ui/toast";
import { UNDO_SEND_DEFAULT } from "@/components/tickets/detail/outbox";

// Undo send for mail (contracts/collab.md "Undo send"): Send hands the message here and its
// composer closes at once. The outbox saves the draft at the provider in the background, then
// holds it, in the app, for the workspace's undo window; nothing reaches anyone until it ends,
// and then the draft goes out as saved. Undo leaves it a draft and opens it again where it was
// written. It lives outside the composer, so closing the conversation keeps it going; leaving the
// page, switching account or workspace, or signing out sends held mail at once, as Tickets'
// outbox does (components/tickets/detail/outbox.ts). A send that fails stays on screen with
// Retry and Open draft until it is dealt with.

/** The seconds a send waits: the workspace's email undo window, the one Tickets use (5 by default). */
export function undoSendSeconds(settings: WorkspaceSettings | undefined): number {
  return settings?.undo_send_seconds ?? UNDO_SEND_DEFAULT;
}

type Origin = { account: string | null; workspace: string | null };
const currentOrigin = (): Origin => ({ account: getActiveAccount(), workspace: getWorkspaceId() });

export type HeldSend = {
  /** The saved draft it sends as saved (its id at /v1/collab/drafts). */
  draftId: string;
  draftVersion?: string;
  replyAfter?: string;
  /** The address it goes out from, for the "Sent" toast. */
  from: string;
  /** Applied only when the held send is released, never when the draft is saved. */
  snoozeUntil?: string;
  /** A follow-up this many hours after it goes out (contracts/collab.md "Follow-ups"); also only on release. */
  followUpHours?: number;
  /** Undo: opens the draft again where it was written (reopenDraft, or its conversation from the list). */
  reopen: () => void;
};

type Held = HeldSend & { origin: Origin; timer: ReturnType<typeof setTimeout>; toast: string | number };

const held = new Map<string, Held>();

/** Drafts on hold, by draft id: the conversation hides them while they wait. */
export const useHeldSends = create<Record<string, true>>(() => ({}));
/** Drafts taken back, by conversation, until that conversation's composer opens them again. */
export const useUndoneSends = create<Record<string, MailMessage>>(() => ({}));

/** Drafts whose send request is under way, by draft id. */
const sending = new Set<string>();

/** Marks a draft as being sent until the returned function runs: nothing discards it meanwhile. */
export function markSending(draftId: string): () => void {
  sending.add(draftId);
  return () => sending.delete(draftId);
}

/** The draft is held in the undo window or being sent: discarding it now would lose the send. */
export function sendPending(draftId: string): boolean {
  return held.has(draftId) || sending.has(draftId);
}

/** Sent mail shown at once in the workspace it was written in; collab.changed brings the rest. */
function shown(m: MailMessage, draftId: string | null, h: Pick<HeldSend, "snoozeUntil" | "followUpHours">, origin: Origin) {
  inWorkspace(origin.workspace, () => {
    qc.setQueryData<MailThreadDetail>(qk.mailThread(m.thread_id), (old) => {
      if (!old) return old;
      const messages = old.messages.filter((x) => !draftId || (x.id !== draftId && x.draft_id !== draftId));
      return messages.some((x) => x.id === m.id) ? { ...old, messages } : { ...old, messages: [...messages, m], thread: { ...old.thread, last_sent_id: m.id, message_count: messages.length + 1, last_message_at: m.sent_at } };
    });
    void qc.invalidateQueries({ queryKey: qk.mailThreadLists });
    void qc.invalidateQueries({ queryKey: qk.mailCounts });
    if (h.snoozeUntil || h.followUpHours) void qc.invalidateQueries({ queryKey: qk.mailThread(m.thread_id) });
    if (h.followUpHours) void qc.invalidateQueries({ queryKey: qk.mailFollowUps });
  });
}

/** The draft was changed or removed elsewhere (contracts/collab.md `draft_version`): it is not sent. */
function stale(e: unknown): boolean {
  return isApiError(e, "draft_changed") || isApiError(e, "not_found");
}

/** A send that failed stays on screen until it is dealt with: Retry, or open it to fix it. */
function failed(e: unknown, retry: () => void, open: () => void, id?: string | number) {
  const t = i18n.getFixedT(null, "collab");
  toast.failed(t("composer.sendFailed"), errorMessage(e, ""), { label: i18n.getFixedT(null, "common")("actions.retry"), onClick: retry }, { label: t("composer.openDraft"), onClick: open }, id);
}

/** Sends a saved draft now, as the account and in the workspace it was written in. */
async function deliver(h: HeldSend, origin: Origin, opts: { keepalive?: boolean } = {}): Promise<boolean> {
  const t = i18n.getFixedT(null, "collab");
  const unmark = markSending(h.draftId);
  try {
    // No body: the draft is sent as saved, so a send that outlives the page stays small.
    const query = sendQuery(h.snoozeUntil, h.followUpHours, h.draftVersion, h.replyAfter);
    const m = await api.collab.drafts.send(h.draftId, undefined, {
      keepalive: !!opts.keepalive, as: origin.account ?? undefined, workspace: origin.workspace ?? undefined,
      ...(query && { query }),
    });
    shown(m, h.draftId, h, origin);
    if (!opts.keepalive) toast.success(t("toast.sent", { email: m.from.email || h.from }));
    return true;
  } catch (e) {
    // Not sent: it stays a draft in its conversation, and on screen until it is sent or opened.
    inWorkspace(origin.workspace, () => void qc.invalidateQueries({ queryKey: qk.of("collab", "thread") }));
    if (!opts.keepalive) failed(e, () => void deliver(h, origin), h.reopen);
    return false;
  } finally {
    unmark();
  }
}

/** Holds a saved draft for `seconds`, then sends it; 0 sends now. `toastId` turns a notice already shown into the countdown. */
export function holdSend(h: HeldSend, seconds: number, opts: { origin?: Origin; toastId?: string | number } = {}): Promise<boolean> | void {
  const origin = opts.origin ?? currentOrigin();
  if (seconds <= 0) {
    if (opts.toastId !== undefined) toast.dismiss(opts.toastId);
    return deliver(h, origin);
  }
  const t = i18n.getFixedT(null, "collab");
  const ms = seconds * 1000;
  const id = toast.held(t("composer.sendingHeld"), ms, { label: t("composer.undo"), onClick: () => undoSend(h.draftId) }, { label: t("composer.sendNow"), onClick: () => void releaseSend(h.draftId) }, opts.toastId);
  held.set(h.draftId, { ...h, origin, timer: setTimeout(() => void releaseSend(h.draftId), ms), toast: id });
  useHeldSends.setState({ [h.draftId]: true });
}

/**
 * A send its composer handed off (contracts/collab.md "Undo send"): the composer closes at once,
 * and the outbox saves the draft, holds it for the undo window and sends it.
 */
export type QueuedSend = {
  /** The address it goes out from, for the "Sent" notice. */
  from: string;
  snoozeUntil?: string;
  followUpHours?: number;
  /** The conversation's `last_sent_id` when writing began, or `none` (contracts/collab.md `reply_after`). */
  replyAfter?: string;
  /** The stored draft it already is, if any: its conversation hides it while it is saved. */
  draftId?: string | null;
  /** Saves what was written as the draft (unless it already is) and resolves to it. */
  save: () => Promise<MailMessage>;
  /** Sends what was written straight away: with no window, or plain Send whose save failed. */
  sendNow: () => Promise<MailMessage>;
  /** Opens it again where it was written: the saved draft, or what was written when nothing was saved. */
  reopen: (saved: MailMessage | null) => void;
};

/** Sends handed off whose draft is still being saved or sent straight away: leaving the page asks first. */
const queued = new Set<Promise<void>>();

function track(p: Promise<void>) {
  queued.add(p);
  void p.finally(() => queued.delete(p));
}

/** Hides a stored draft from its conversation while it is on its way, as a held one is. */
function onItsWay(draftId: string | null | undefined): () => void {
  if (!draftId) return () => undefined;
  const unmark = markSending(draftId);
  useHeldSends.setState({ [draftId]: true });
  return () => {
    unmark();
    if (!held.has(draftId)) useHeldSends.setState((s) => Object.fromEntries(Object.entries(s).filter(([k]) => k !== draftId)), true);
  };
}

/** Sends what was written straight away (no window), with a notice until it has gone. */
function sendStraight(q: QueuedSend, origin: Origin, toastId?: string | number) {
  const t = i18n.getFixedT(null, "collab");
  const id = toast.pending(t("composer.sendingHeld"), undefined, toastId);
  const done = onItsWay(q.draftId);
  track(
    q.sendNow().then(
      (m) => {
        done();
        shown(m, q.draftId ?? null, q, origin);
        toast.success(t("toast.sent", { email: m.from.email || q.from }), { id });
      },
      (e) => {
        done();
        failed(e, () => sendStraight(q, origin), () => q.reopen(null), id);
      },
    ),
  );
}

/** Takes a send from its composer: saved in the background, then held for `seconds` and sent (0: sent straight away). */
export function queueSend(q: QueuedSend, seconds: number): void {
  const origin = currentOrigin();
  if (seconds <= 0) return sendStraight(q, origin);
  const t = i18n.getFixedT(null, "collab");
  let undone: string | number | null = null;
  const id = toast.pending(t("composer.savingToSend"), {
    label: t("composer.undo"),
    // Undo while it saves: it opens again once the save settles, so the draft opened is the one saved.
    onClick: () => void (undone = toast.pending(t("composer.openWhenSaved"))),
  });
  const done = onItsWay(q.draftId);
  track(
    q.save().then(
      (saved) => {
        done();
        if (undone !== null) {
          toast.dismiss(undone);
          q.reopen(saved);
          toast.info(t("composer.unsent"));
          return;
        }
        holdSend({ draftId: saved.id, draftVersion: saved.draft_version, replyAfter: q.replyAfter, from: q.from, snoozeUntil: q.snoozeUntil, followUpHours: q.followUpHours, reopen: () => q.reopen(saved) }, seconds, { origin, toastId: id });
      },
      (e) => {
        done();
        if (undone !== null) {
          toast.dismiss(undone);
          q.reopen(null);
          return;
        }
        // Not saved: plain Send goes straight away, as without a window; Send and snooze never skips
        // the window, and a draft changed or removed elsewhere never goes at all.
        if (!q.snoozeUntil && !stale(e)) return sendStraight(q, origin, id);
        failed(e, () => {
          toast.dismiss(id);
          queueSend(q, seconds);
        }, () => q.reopen(null), id);
      },
    ),
  );
}

function take(draftId: string): Held | undefined {
  const h = held.get(draftId);
  if (!h) return undefined;
  held.delete(draftId);
  clearTimeout(h.timer);
  toast.dismiss(h.toast);
  useHeldSends.setState((s) => Object.fromEntries(Object.entries(s).filter(([k]) => k !== draftId)), true);
  return h;
}

/** Sends a held draft now. */
export function releaseSend(draftId: string, opts: { keepalive?: boolean } = {}): Promise<boolean> {
  const h = take(draftId);
  return h ? deliver(h, h.origin, opts) : Promise.resolve(false);
}

/** Sends every held draft now (leaving the page, switching away, signing out). */
export function flushSends(opts: { keepalive?: boolean } = {}): Promise<boolean[]> {
  return Promise.all([...held.keys()].map((id) => releaseSend(id, opts)));
}

/** Takes a held draft back: nothing is sent, and it opens again where it was written. */
export function undoSend(draftId: string) {
  const h = take(draftId);
  if (!h) return;
  h.reopen();
  toast.info(i18n.getFixedT(null, "collab")("composer.unsent"));
}

/** Opens a saved draft again: under its conversation when written there, else in the floating composer. */
export function reopenDraft(draft: MailMessage, inline: boolean) {
  if (inline && draft.thread_id) useUndoneSends.setState({ [draft.thread_id]: draft });
  else compose.open({ fromDraft: draft });
}

if (typeof window !== "undefined") {
  // Leaving with mail on hold asks first; leaving anyway sends it, as the member meant. Mail
  // still being saved cannot go with the page, so leaving then asks too.
  window.addEventListener("beforeunload", (e) => {
    if (held.size || queued.size) e.preventDefault();
  });
  window.addEventListener("pagehide", () => void flushSends({ keepalive: true }));
  useSession.subscribe(() => {
    const now = currentOrigin();
    for (const [id, h] of [...held]) if (h.origin.account !== now.account || h.origin.workspace !== now.workspace) void releaseSend(id);
  });
  // Signing out lets saves under way settle first, so what they hold goes out with the rest.
  beforeSignOut(async () => {
    await Promise.allSettled([...queued]);
    return flushSends();
  });
}
