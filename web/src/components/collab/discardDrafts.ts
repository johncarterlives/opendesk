// Discard drafts from the Drafts list (contracts/collab.md "Actions"): trashing keeps a
// conversation's drafts, so there the list's Trash discards the caller's own drafts instead, as
// Gmail's Discard drafts does. Only their own: a teammate's draft on a shared account, an AI draft
// waiting for review and a draft on its way out (held in the undo window or being sent) stay.

import { api } from "@/lib/api/endpoints";
import type { MailAccount, MailMessage } from "@/lib/api/types";
import { stopComposers } from "./MailComposer";
import { sendPending, useUndoneSends } from "./outbox";

/** The account a conversation is in, as far as whose drafts are whose goes. */
export type DraftAccount = Pick<MailAccount, "visibility" | "owner">;

/**
 * The drafts among a conversation's messages that are `me`'s to discard: those they saved last
 * (`sent_by`), and on their own private account also those written in the provider's app. Never
 * an AI draft no person has saved since (`drafted_by_ai`, "Ready for review"), nor a draft held to
 * send or being sent.
 */
export function ownDrafts(messages: MailMessage[], me: string, account: DraftAccount | undefined): MailMessage[] {
  const myAccount = account?.visibility === "private" && account.owner?.id === me;
  return messages.filter((m) => {
    if (!m.draft || m.drafted_by_ai) return false;
    if (sendPending(m.draft_id ?? m.id) || sendPending(m.id)) return false;
    return m.sent_by ? m.sent_by.id === me : myAccount;
  });
}

export type DiscardOutcome = {
  /** Drafts deleted. */
  discarded: number;
  /** Drafts left in the conversations: someone else's, an AI's, or on their way out. */
  kept: number;
  /** The last error, when a conversation could not be read or a draft not deleted. */
  failed: unknown;
};

/**
 * Discards `me`'s drafts in the conversations. Composers open on them stop first (a save under
 * way settles, nothing more is saved), so no draft is made again after it is deleted; `stopped`
 * runs then, to close the open conversation.
 */
export async function discardOwnDrafts(
  threadIds: string[],
  me: string,
  accounts: ReadonlyMap<string, DraftAccount>,
  stopped?: () => void,
): Promise<DiscardOutcome> {
  await stopComposers(new Set(threadIds));
  stopped?.();
  const out: DiscardOutcome = { discarded: 0, kept: 0, failed: null };
  const gone = new Set<string>();
  for (const id of threadIds) {
    try {
      const detail = await api.collab.threads.get(id);
      const drafts = detail.messages.filter((m) => m.draft);
      const mine = ownDrafts(drafts, me, accounts.get(detail.thread.account_id));
      out.kept += drafts.length - mine.length;
      for (const m of mine) {
        await api.collab.drafts.remove(m.draft_id ?? m.id, m.draft_version);
        gone.add(m.id);
        out.discarded++;
      }
    } catch (e) {
      out.failed = e;
    }
  }
  // A send taken back with Undo opens its draft again with the conversation: not one just discarded.
  useUndoneSends.setState((s) => Object.fromEntries(Object.entries(s).filter(([, m]) => !gone.has(m.id) && !gone.has(m.draft_id ?? ""))), true);
  return out;
}
