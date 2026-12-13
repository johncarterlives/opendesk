import { describe, expect, it } from "vitest";
import { BROWSER_LAYOUT_KEY, takeBrowserLayout } from "./inboxLayout";

function storage(value: string | null) {
  const m = new Map<string, string>(value === null ? [] : [[BROWSER_LAYOUT_KEY, value]]);
  return { getItem: (k: string) => m.get(k) ?? null, removeItem: (k: string) => void m.delete(k), has: () => m.has(BROWSER_LAYOUT_KEY) };
}

describe("a layout kept in the browser", () => {
  it("moves a list to an account still on the default, once", () => {
    const s = storage("list");
    expect(takeBrowserLayout(s, "split")).toBe("list");
    expect(s.has()).toBe(false);
    expect(takeBrowserLayout(s, "split")).toBeNull();
  });

  it("leaves an account's own choice alone and clears the browser's copy", () => {
    for (const [kept, account] of [["list", "list"], ["split", "split"], ["split", "list"], ["grid", "split"]] as const) {
      const s = storage(kept);
      expect(takeBrowserLayout(s, account)).toBeNull();
      expect(s.has()).toBe(false);
    }
  });

  it("is nothing when the browser kept none or storage is unavailable", () => {
    expect(takeBrowserLayout(storage(null), "split")).toBeNull();
    const broken = { getItem: () => { throw new Error("denied"); }, removeItem: () => {} };
    expect(takeBrowserLayout(broken, "split")).toBeNull();
  });
});
