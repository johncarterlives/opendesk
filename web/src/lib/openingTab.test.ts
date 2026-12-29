import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api/endpoints";
import type { TicketCounts } from "./api/types";
import { COUNTS_WAIT_MS, openingTab } from "./openingTab";
import { qk } from "./queries";

const counts = (unassigned: number, open: number) => ({ teams: { t1: { unassigned, open } }, my_teams: { unassigned, open } }) as unknown as TicketCounts;
let qc: QueryClient;

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  qc.clear();
});

describe("openingTab", () => {
  it.each([
    [0, 3, "open"],
    [2, 5, "unassigned"],
    [0, 0, "unassigned"],
  ])("with %i unassigned and %i open, a team and My teams open on %s", async (unassigned, open, tab) => {
    vi.spyOn(api.tickets, "counts").mockResolvedValue(counts(unassigned, open));
    expect(await openingTab(qc, "t1")).toBe(tab);
    expect(await openingTab(qc, "mine")).toBe(tab);
  });

  it("opens on Unassigned for a team without counts, or when they fail", async () => {
    vi.spyOn(api.tickets, "counts").mockResolvedValue(counts(0, 3));
    expect(await openingTab(qc, "other")).toBe("unassigned");
    qc.clear();
    vi.spyOn(api.tickets, "counts").mockRejectedValue(new Error("down"));
    expect(await openingTab(qc, "t1")).toBe("unassigned");
  });

  it("does not hold the page up for slow counts, and still keeps them when they come", async () => {
    vi.useFakeTimers();
    let answer: (c: TicketCounts) => void = () => undefined;
    vi.spyOn(api.tickets, "counts").mockReturnValue(new Promise((r) => (answer = r)));
    const tab = openingTab(qc, "t1");
    await vi.advanceTimersByTimeAsync(COUNTS_WAIT_MS);
    expect(await tab).toBe("unassigned");
    answer(counts(0, 3));
    await vi.advanceTimersByTimeAsync(0);
    expect(qc.getQueryData(qk.counts)).toBeTruthy();
    expect(await openingTab(qc, "t1")).toBe("open");
  });
});
