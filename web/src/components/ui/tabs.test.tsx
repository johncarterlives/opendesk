import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Segmented } from "./tabs";

// jsdom lays nothing out: five choices of 100px in a 200px track, moved by the track's scrollLeft.
const WIDTH = 200;
const CHOICE = 100;
const values = ["a", "b", "c", "d", "e"];
let host: HTMLDivElement;
let root: Root;
const intoView = vi.fn();
const rect = (left: number, width: number) => ({ left, right: left + width, width, top: 0, bottom: 26, height: 26 }) as DOMRect;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  Element.prototype.scrollIntoView = intoView;
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function (this: Element) {
    return this.getAttribute("role") === "radiogroup" ? this.children.length * CHOICE : 0;
  });
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
    return this.getAttribute("role") === "radiogroup" ? WIDTH : 0;
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const track = this.closest("[role='radiogroup']");
    if (!track || this === track) return rect(0, WIDTH);
    const i = [...track.children].indexOf(this);
    const rtl = getComputedStyle(track).direction === "rtl";
    return rect((rtl ? WIDTH - (i + 1) * CHOICE : i * CHOICE) - track.scrollLeft, CHOICE);
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  intoView.mockReset();
  vi.restoreAllMocks();
});

const show = (value: string, dir = "ltr", options = values) => {
  host.style.direction = dir;
  act(() => root.render(<Segmented value={value} onChange={() => {}} options={options.map((v) => ({ value: v, label: v }))} />));
  const track = host.querySelector<HTMLElement>("[role='radiogroup']")!;
  act(() => void track.dispatchEvent(new Event("scroll")));
  return { track, left: !!host.querySelector(".lucide-chevron-left"), right: !!host.querySelector(".lucide-chevron-right") };
};

it("brings the chosen one into sight by moving the track, never the page", () => {
  expect(show("d").track.scrollLeft).toBeGreaterThanOrEqual(200);
  expect(show("a").track.scrollLeft).toBeLessThanOrEqual(0);
  expect(intoView).not.toHaveBeenCalled();
});

it("points only to the sides that have more, in both writing directions", () => {
  expect(show("a")).toMatchObject({ left: false, right: true });
  expect(show("c")).toMatchObject({ left: true, right: true });
  act(() => root.render(null));
  expect(show("a", "rtl")).toMatchObject({ left: true, right: false });
  expect(show("c", "rtl")).toMatchObject({ left: true, right: true });
});

it("shows no chevrons and no fade when every choice fits", () => {
  const { track, left, right } = show("b", "ltr", ["a", "b"]);
  expect([left, right, track.style.maskImage, track.scrollLeft]).toEqual([false, false, "", 0]);
});
