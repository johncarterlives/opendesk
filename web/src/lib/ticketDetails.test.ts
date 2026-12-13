import { describe, expect, it } from "vitest";
import { defaultSidebarPrefs, normalizePrefs } from "./collab/sidebarPrefs";
import { foldedOf, legacyFolded, MAX_FOLDED, withFold } from "./ticketDetails";

const storage = (items: Record<string, string>) => ({ getItem: (k: string) => items[k] ?? null });

describe("legacyFolded", () => {
  it("reads the panels this browser closed and a hidden Ollie", () => {
    expect(legacyFolded(storage({ "od-ticket-panels-closed": '["a","b"]', "od-ollie-panel": "0" }))).toEqual(["panel:a", "panel:b", "ollie"]);
  });
  it("is empty with nothing kept, an open Ollie, or unreadable storage", () => {
    expect(legacyFolded(storage({}))).toEqual([]);
    expect(legacyFolded(storage({ "od-ollie-panel": "1", "od-ticket-panels-closed": "{" }))).toEqual([]);
    expect(legacyFolded(null)).toEqual([]);
  });
});

describe("folds", () => {
  const legacy = () => ["panel:shop"];

  it("start from this browser's until the member saves their own", () => {
    const p = defaultSidebarPrefs();
    expect(foldedOf(p, legacy)).toEqual(["panel:shop"]);
    const saved = withFold(p, "links", true, legacy);
    expect(saved.ticket_details).toEqual({ folded: ["panel:shop", "links"] });
    // Once saved, the browser's no longer counts: unfolding the panel keeps it open.
    const opened = withFold(saved, "panel:shop", false, legacy);
    expect(foldedOf(opened, legacy)).toEqual(["links"]);
  });

  it("fold once and keep the newest past the limit", () => {
    let p = withFold(defaultSidebarPrefs(), "fields", true, () => []);
    p = withFold(p, "fields", true, () => []);
    expect(p.ticket_details?.folded).toEqual(["fields"]);
    for (let i = 0; i < MAX_FOLDED + 5; i++) p = withFold(p, `panel:${i}`, true, () => []);
    expect(p.ticket_details?.folded).toHaveLength(MAX_FOLDED);
    expect(p.ticket_details?.folded.at(-1)).toBe(`panel:${MAX_FOLDED + 4}`);
  });

  it("survive normalizing, and an older answer reads as none saved", () => {
    expect(normalizePrefs({ ...defaultSidebarPrefs(), ticket_details: { folded: ["sla", 3 as unknown as string] } }).ticket_details).toEqual({ folded: ["sla"] });
    expect(normalizePrefs({ order: [] }).ticket_details).toBeNull();
  });
});
