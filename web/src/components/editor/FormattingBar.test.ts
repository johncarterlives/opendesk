import { describe, expect, it } from "vitest";
import { fitting } from "./FormattingBar";

describe("fitting", () => {
  const seven = Array.from({ length: 7 }, () => ({}));

  it("shows every button when they fit exactly", () => {
    expect(fitting(seven, 7 * 28 + 6 * 2)).toBe(7);
  });

  it("gives up only the buttons without room, and leaves space for the one holding them", () => {
    // One pixel short: six slots, the last of them the button for the rest.
    expect(fitting(seven, 7 * 28 + 6 * 2 - 1)).toBe(5);
    expect(fitting(seven, 58)).toBe(1);
    expect(fitting(seven, 28)).toBe(0);
  });

  it("counts the divider before a group", () => {
    expect(fitting([{}, { group: true }], 69)).toBe(2);
    expect(fitting([{}, { group: true }], 68)).toBe(1);
  });
});
