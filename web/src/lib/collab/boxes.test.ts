import { describe, expect, it } from "vitest";
import type { MailFolder } from "../api/types";
import { accountsForTeam, buildFolderTree, flattenTree, flattenWithout, mailListQuery, parseMailSearch } from "./boxes";
import { applyAction, inverseAction, leavesList } from "./actions";

const f = (id: string, path: string, role: MailFolder["role"] = null): MailFolder => ({
  id,
  account_id: "a1",
  name: path.split("/").pop()!,
  path,
  role,
  kind: "folder",
  unread: 0,
  total: 0,
  color: null,
  can_rename: !role,
});

describe("folder tree", () => {
  it("nests by path, sorts by name, skips special folders and fills missing parents", () => {
    const tree = buildFolderTree([f("i", "INBOX", "inbox"), f("2", "Clients/Acme"), f("3", "Archive 2024"), f("4", "Clients/Beta"), f("5", "Vendors/Old/Gone")]);
    const flat = flattenTree(tree).map(({ node, depth }) => `${depth}:${node.name}:${node.folder?.id ?? "-"}`);
    expect(flat).toEqual(["0:Archive 2024:3", "0:Clients:-", "1:Acme:2", "1:Beta:4", "0:Vendors:-", "1:Old:-", "2:Gone:5"]);
  });
});

describe("folders without the tabs", () => {
  it("unindents a folder whose parent is left out and names it by path", () => {
    const tree = buildFolderTree([f("c", "Clients"), f("a", "Clients/Acme"), f("x", "Clients/Acme/Old"), f("v", "Vendors")]);
    expect(flattenWithout(tree, () => false).map((x) => [x.label, x.depth])).toEqual([["Clients", 0], ["Acme", 1], ["Old", 2], ["Vendors", 0]]);
    expect(flattenWithout(tree, (x) => x.id === "c").map((x) => [x.label, x.depth])).toEqual([["Clients/Acme", 0], ["Old", 1], ["Vendors", 0]]);
  });
});

describe("list query", () => {
  it("a folder replaces the box", () => {
    expect(mailListQuery("folder", { folder: "f1", account: "a1", q: "x" })).toEqual({ folder_id: "f1", q: "x" });
    expect(mailListQuery("starred", { account: "a1" })).toEqual({ box: "starred", account_id: "a1" });
    expect(mailListQuery("nope", {})).toEqual({ box: "inbox" });
    expect(mailListQuery("inbox", { category: "updates" })).toEqual({ box: "inbox", category: "updates" });
    expect(mailListQuery("inbox", { category: "updates", q: "x" })).toEqual({ box: "all", q: "x" });
    expect(mailListQuery("starred", { category: "updates" })).toEqual({ box: "starred" });
    expect(mailListQuery("all", { with: "dana@client.test" })).toEqual({ box: "all", with: "dana@client.test" });
  });
  it("a search from Unread finds read mail too", () => {
    expect(mailListQuery("unread", { account: "a1" })).toEqual({ box: "unread", account_id: "a1" });
    expect(mailListQuery("unread", { account: "a1", q: "x" })).toEqual({ box: "all", account_id: "a1", q: "x" });
    expect(mailListQuery("starred", { q: "x" })).toEqual({ box: "starred", q: "x" });
  });
  it("a search from the inbox or its work queues covers All mail, archived and Gmail-snoozed mail included", () => {
    for (const box of ["inbox", "needs_action", "snoozed", "ai_review"]) {
      expect(mailListQuery(box, { account: "a1" })).toEqual({ box, account_id: "a1" });
      expect(mailListQuery(box, { account: "a1", q: "x", to: "sales@acme.test" })).toEqual({ box: "all", account_id: "a1", q: "x", to: "sales@acme.test" });
    }
    expect(mailListQuery("nope", { q: "x" })).toEqual({ box: "all", q: "x" });
  });
  it("Assigned to me lists open work unless all is asked for or searched, and a queue keeps its assignee (GH#890)", () => {
    expect(mailListQuery("assigned", {})).toEqual({ box: "assigned", open: true });
    expect(mailListQuery("assigned", { show: "all" })).toEqual({ box: "assigned" });
    expect(mailListQuery("needs_action", { assignee: "me" })).toEqual({ box: "needs_action", assignee: "me" });
    expect(parseMailSearch({ assignee: "none", show: "all" })).toMatchObject({ assignee: "none", show: "all" });
    expect(parseMailSearch({ show: "other" }).show).toBeUndefined();
  });
  it("a search from a place someone chose keeps it", () => {
    for (const box of ["starred", "sent", "drafts", "archive", "trash", "spam", "all", "shared", "assigned", "mentions"]) {
      expect(mailListQuery(box, { q: "x" })).toEqual({ box, q: "x" });
    }
  });
});

describe("actions", () => {
  const t = { id: "t", account_id: "a1", subject: "", snippet: "", participants: [], last_message_at: "", message_count: 1, unread: true, starred: false, has_attachments: false, needs_action: false, folder_ids: ["i"], shared: false, assignees: [], comment_count: 0 };
  it("applies state changes", () => {
    expect(applyAction(t, "read").unread).toBe(false);
    expect(applyAction(t, "star").starred).toBe(true);
    expect(applyAction(t, "label", "l1").folder_ids).toEqual(["i", "l1"]);
    expect(applyAction(t, "unlabel", "i").folder_ids).toEqual([]);
  });
  it("knows which lists a conversation leaves", () => {
    const inbox = { box: "inbox", folderId: null, folderRole: null };
    const all = { box: "all", folderId: null, folderRole: null };
    const folder = { box: null, folderId: "f1", folderRole: null };
    expect(leavesList("archive", inbox)).toBe(true);
    expect(leavesList("archive", all)).toBe(false);
    expect(leavesList("trash", all)).toBe(true);
    expect(leavesList("move", folder, "f1")).toBe(false);
    expect(leavesList("move", folder, "f2")).toBe(true);
    expect(leavesList("read", inbox)).toBe(false);
  });
  it("undoes archive, trash, spam and moves", () => {
    const inbox = { box: "inbox", folderId: null, folderRole: null };
    expect(inverseAction("archive", inbox)).toEqual({ action: "inbox" });
    expect(inverseAction("spam", inbox)).toEqual({ action: "not_spam" });
    expect(inverseAction("move", { box: null, folderId: "f1", folderRole: null })).toEqual({ action: "move", folderId: "f1" });
    expect(inverseAction("move", inbox)).toEqual({ action: "inbox" });
  });
});

describe("team mail", () => {
  it("keeps the team filter during search and when returning to the inbox", () => {
    expect(mailListQuery("inbox", { q: "hello" }, "mine")).toEqual({ box: "all", q: "hello", team_id: "mine" });
    expect(mailListQuery("inbox", {}, "admin")).toEqual({ box: "inbox", team_id: "admin" });
  });

  it("uses explicit team shares among visible accounts, once across My teams", () => {
    const shared = (id: string, ...team_ids: string[]) => ({ id, visibility: "shared" as const, shared_with: { team_ids, user_ids: [], everyone: !team_ids.length } });
    const accounts = [shared("admin", "a"), shared("both", "a", "b"), shared("clinical", "b"), shared("all"), { ...shared("personal", "a"), visibility: "private" as const }];
    const mine = new Set(["a", "b"]);
    expect(accountsForTeam(accounts, "a", mine).map((a) => a.id)).toEqual(["admin", "both"]);
    expect(accountsForTeam(accounts, "mine", mine).map((a) => a.id)).toEqual(["admin", "both", "clinical"]);
    expect(accountsForTeam([], "a", mine)).toEqual([]);
  });
});
