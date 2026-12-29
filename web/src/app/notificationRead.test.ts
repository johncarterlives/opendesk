import type { Query } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { Membership, Notification } from "@/lib/api/types";
import { scopeKey } from "@/lib/queries";
import { bellItems, needsResync, unreadCount, unreadForTicket, withRead } from "./notificationRead";

const n = (id: string, ticket: string | null, read_at: string | null = null): Notification => ({
  id,
  type: "assigned",
  ticket: ticket ? { id: ticket, number: 1, subject: "x" } : null,
  data: {},
  read_at,
  created_at: "2026-10-13T09:00:00Z",
});

describe("unreadForTicket", () => {
  it("lists only the ticket's unread notifications", () => {
    const list = [n("1", "t1"), n("2", "t1", "2026-10-13T09:10:00Z"), n("3", "t2"), n("4", null), n("5", "t1")];
    expect(unreadForTicket(list, "t1")).toEqual(["1", "5"]);
    expect(unreadForTicket(list, "")).toEqual([]);
    expect(unreadForTicket(undefined, "t1")).toEqual([]);
  });
});

describe("withRead", () => {
  it("marks the named ones and keeps earlier read times", () => {
    const list = [n("1", "t1"), n("2", "t1", "2026-10-13T09:10:00Z"), n("3", "t2")];
    const out = withRead(list, { ids: ["1", "2"] }, "2026-10-13T09:42:00Z");
    expect(out.map((x) => x.read_at)).toEqual(["2026-10-13T09:42:00Z", "2026-10-13T09:10:00Z", null]);
    expect(out[2]).toBe(list[2]);
  });
  it("marks everything with all", () => {
    expect(withRead([n("1", null), n("2", "t1")], { all: true }, "now").every((x) => x.read_at)).toBe(true);
  });
});

describe("bellItems", () => {
  const ws = (id: string, tickets: boolean) => ({ workspace: { id, settings: { tickets_enabled: tickets } }, role: "agent" }) as unknown as Membership;
  const at = (id: string, ticket: string | null, created_at: string, read_at: string | null = null): Notification => ({ ...n(id, ticket, read_at), created_at });

  it("counts only what the bell lists: no ticket notifications of a workspace with Tickets off", () => {
    const items = bellItems(
      [
        { workspaceId: "w1", rows: [at("a", "t1", "2026-12-16T09:00:00Z"), at("b", null, "2026-12-16T08:00:00Z", "2026-12-16T08:30:00Z")] },
        { workspaceId: "w2", rows: [at("c", "t2", "2026-12-16T10:00:00Z"), at("d", null, "2026-12-16T07:00:00Z")] },
      ],
      [ws("w1", true), ws("w2", false)],
    );
    expect(items.map((x) => x.row.id)).toEqual(["a", "b", "d"]);
    expect(unreadCount(items)).toBe(2);
  });
});

describe("needsResync", () => {
  const now = Date.parse("2026-12-16T10:00:00Z");
  const query = (wid: string, body: string[], updatedAgo: number) =>
    ({ queryKey: [scopeKey(wid), ...body], state: { dataUpdatedAt: now - updatedAgo } }) as unknown as Query;

  it("refetches the bell's lists that are more than a few seconds old", () => {
    expect(needsResync(query("w1", ["notifications"], 60_000), ["w1"], now)).toBe(true);
    expect(needsResync(query("w1", ["notifications"], 2_000), ["w1"], now)).toBe(false);
  });

  it("leaves other lists and other workspaces alone", () => {
    expect(needsResync(query("w2", ["notifications"], 60_000), ["w1"], now)).toBe(false);
    expect(needsResync(query("w1", ["tickets"], 60_000), ["w1"], now)).toBe(false);
    expect(needsResync(query("w1", ["notifications", "x"], 60_000), ["w1"], now)).toBe(false);
  });
});
