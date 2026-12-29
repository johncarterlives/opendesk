import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import { ArrangeSections, type SectionLabel } from "./ArrangeSections";

const rows = vi.hoisted(() => ({ seen: [] as unknown[] }));
vi.mock("@/components/settings2/Sortable", async (load) => {
  const real = await load<typeof import("@/components/settings2/Sortable")>();
  return {
    ...real,
    SortableList: (p: Parameters<typeof real.SortableList>[0]) => {
      rows.seen.push(p.items);
      return real.SortableList(p);
    },
  };
});

let root: Root;
let el: HTMLDivElement;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  rows.seen = [];
  el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
});
afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
  vi.unstubAllGlobals();
});

// Every render of the ticket hands new objects over, as TicketProperties does.
const render = (ids: string[], hidden: string[] = []) => {
  const labels: Record<string, SectionLabel> = { properties: { name: "Properties" }, links: { name: "Linked" }, wiki: { name: "Wiki" }, ollie: { name: "Ollie", gone: true } };
  const sections = { sections: [...ids], hidden, arranged: false, move: vi.fn(), setHidden: vi.fn(), reset: vi.fn() };
  return act(async () => root.render(<TooltipProvider><ArrangeSections sections={sections} labels={labels} /></TooltipProvider>));
};
const button = () => [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Arrange sections"))!;

it("keeps the rows of a drag through a live update of the ticket, and takes a new order", async () => {
  await render(["properties", "ollie", "links", "wiki"]);
  await act(async () => button().click());
  expect([...document.querySelectorAll("[data-section]")].map((r) => r.getAttribute("data-section"))).toEqual(["properties", "links", "wiki"]);
  const first = rows.seen.at(-1);
  await render(["properties", "ollie", "links", "wiki"], ["wiki"]);
  expect(rows.seen.at(-1)).toBe(first);
  await render(["wiki", "properties", "ollie", "links"]);
  expect([...document.querySelectorAll("[data-section]")].map((r) => r.getAttribute("data-section"))).toEqual(["wiki", "properties", "links"]);
});

it("says how many of the listed sections are hidden", async () => {
  await render(["properties", "ollie", "links", "wiki"], ["wiki", "links", "ollie", "panel:off"]);
  expect(button().textContent).toContain("2 hidden");
  await render(["properties", "links", "wiki"]);
  expect(button().textContent).toBe("Arrange sections");
});
