import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailMessage, MailThreadDetail, UserRef } from "@/lib/api/types";
import type { DraftAccount } from "./discardDrafts";

const calls: string[] = [];
const details = new Map<string, MailThreadDetail>();
const get = vi.fn(async (id: string) => {
  calls.push(`get ${id}`);
  const d = details.get(id);
  if (!d) throw new Error("not found");
  return d;
});
const remove = vi.fn(async (id: string) => void calls.push(`remove ${id}`));
let sent: (m: MailMessage) => void = () => undefined;
const send = vi.fn(() => new Promise<MailMessage>((resolve) => (sent = resolve)));
vi.mock("@/lib/api/endpoints", () => ({
  api: { collab: { threads: { get: (id: string) => get(id) }, drafts: { remove: (id: string) => remove(id), send: () => send() } } },
}));
vi.mock("@/components/ui/toast", () => ({ toast: { held: () => "toast", dismiss: () => {}, info: () => {}, success: () => {}, error: () => {} } }));
const stopComposers = vi.fn(async (ids: ReadonlySet<string>) => void calls.push(`stop ${[...ids].join(",")}`));
vi.mock("./MailComposer", () => ({ stopComposers: (ids: ReadonlySet<string>) => stopComposers(ids) }));

const { discardOwnDrafts, ownDrafts } = await import("./discardDrafts");
const { holdSend, markSending, releaseSend, useUndoneSends } = await import("./outbox");

const me = "u-me";
const mate: UserRef = { id: "u-mate", name: "Mate", email: "mate@x.test", avatar_url: null };
const myself: UserRef = { id: me, name: "Me", email: "me@x.test", avatar_url: null };
const msg = (id: string, over: Partial<MailMessage> = {}) => ({ id, thread_id: "th1", draft: true, draft_id: id, sent_by: null, drafted_by_ai: null, ...over }) as MailMessage;
const shared: DraftAccount = { visibility: "shared", owner: mate };
const privateMine: DraftAccount = { visibility: "private", owner: myself };
const detail = (id: string, account: string, messages: MailMessage[]) => ({ thread: { id, account_id: account }, messages }) as unknown as MailThreadDetail;

beforeEach(() => {
  calls.length = 0;
  details.clear();
  get.mockClear();
  remove.mockClear();
  stopComposers.mockClear();
  useUndoneSends.setState({}, true);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("ownDrafts", () => {
  it("on a shared account takes only the drafts the caller saved last", () => {
    const list = [
      msg("sent", { draft: false, sent_by: myself }),
      msg("mine", { sent_by: myself }),
      msg("teammate", { sent_by: mate }),
      msg("from-gmail"),
      msg("ai", { sent_by: myself, drafted_by_ai: "Triage bot" }),
    ];
    expect(ownDrafts(list, me, shared).map((m) => m.id)).toEqual(["mine"]);
  });

  it("on the caller's own private account also takes drafts written in the provider's app, as Gmail does", () => {
    const list = [msg("mine", { sent_by: myself }), msg("from-gmail"), msg("ai", { sent_by: myself, drafted_by_ai: "Triage bot" })];
    expect(ownDrafts(list, me, privateMine).map((m) => m.id)).toEqual(["mine", "from-gmail"]);
  });

  it("leaves a private account's provider drafts to its owner when the conversation is shared with someone else", () => {
    expect(ownDrafts([msg("from-gmail")], "u-other", privateMine)).toEqual([]);
    expect(ownDrafts([msg("from-gmail")], me, undefined)).toEqual([]);
  });

  it("keeps a person's draft taken over from an AI draft as theirs", () => {
    const taken = msg("taken", { sent_by: myself, drafted_by_ai: null, ai_draft: { id: "ad1" } as MailMessage["ai_draft"] });
    expect(ownDrafts([taken], me, shared).map((m) => m.id)).toEqual(["taken"]);
  });

  it("never takes a draft held in the undo window or being sent", async () => {
    vi.useFakeTimers();
    const list = [msg("held", { sent_by: myself }), msg("other", { sent_by: myself })];
    holdSend({ draftId: "held", from: "me@x.test", reopen: () => undefined }, 10);
    expect(ownDrafts(list, me, privateMine).map((m) => m.id)).toEqual(["other"]);
    // Its window over, the send is under way: still not discarded.
    const delivered = releaseSend("held");
    expect(send).toHaveBeenCalled();
    expect(ownDrafts(list, me, privateMine).map((m) => m.id)).toEqual(["other"]);
    sent({ id: "s1", thread_id: "th1", from: { email: "me@x.test" }, sent_at: new Date().toISOString() } as unknown as MailMessage);
    await delivered;
    expect(ownDrafts(list, me, privateMine).map((m) => m.id)).toEqual(["held", "other"]);
    // The composer's own Send marks it the same way.
    const unmark = markSending("other");
    expect(ownDrafts(list, me, privateMine).map((m) => m.id)).toEqual(["held"]);
    unmark();
  });
});

describe("discardOwnDrafts", () => {
  it("stops the composers on the conversations before reading or deleting anything, then deletes only the caller's drafts", async () => {
    details.set("th1", detail("th1", "acc-shared", [msg("m0", { draft: false }), msg("mine", { sent_by: myself }), msg("teammate", { sent_by: mate }), msg("ai", { sent_by: myself, drafted_by_ai: "Bot" })]));
    details.set("th2", detail("th2", "acc-private", [msg("gmail")]));
    const stopped = vi.fn(() => void calls.push("stopped"));
    const out = await discardOwnDrafts(["th1", "th2"], me, new Map<string, DraftAccount>([["acc-shared", shared], ["acc-private", privateMine]]), stopped);
    expect(calls).toEqual(["stop th1,th2", "stopped", "get th1", "remove mine", "get th2", "remove gmail"]);
    expect(out).toEqual({ discarded: 2, kept: 2, failed: null });
  });

  it("goes on past a conversation it cannot read and says so", async () => {
    details.set("th2", detail("th2", "acc-private", [msg("gmail")]));
    const out = await discardOwnDrafts(["gone", "th2"], me, new Map<string, DraftAccount>([["acc-private", privateMine]]));
    expect(remove).toHaveBeenCalledWith("gmail");
    expect(out.discarded).toBe(1);
    expect(out.failed).toBeInstanceOf(Error);
  });

  it("forgets a send taken back with Undo whose draft it discarded, so the conversation does not open it again", async () => {
    details.set("th1", detail("th1", "acc-private", [msg("mine", { sent_by: myself })]));
    useUndoneSends.setState({ th1: msg("mine", { sent_by: myself }), th9: msg("other", { thread_id: "th9" }) }, true);
    await discardOwnDrafts(["th1"], me, new Map<string, DraftAccount>([["acc-private", privateMine]]));
    expect(Object.keys(useUndoneSends.getState())).toEqual(["th9"]);
  });
});
