import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, it } from "vitest";
import { i18n } from "@/i18n";
import { IconPicker } from "./IconPicker";
import { loadEmoji } from "./unicodeEmoji";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  // Radix popovers measure their trigger.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(async () => {
  await i18n.changeLanguage("en");
  document.body.innerHTML = "";
});

const picked: string[] = [];

function Harness() {
  const [open, setOpen] = useState(true);
  const [icon, setIcon] = useState("");
  return (
    <IconPicker
      value={icon}
      onChange={(e) => {
        picked.push(e);
        setIcon(e);
      }}
      open={open}
      onOpenChange={setOpen}
      trigger={<button type="button">Icon</button>}
    />
  );
}

async function render() {
  picked.length = 0;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<Harness />));
  // The full set's chunk lands, and the picker shows it.
  await act(async () => void (await loadEmoji()));
  const input = document.querySelector<HTMLInputElement>('input[placeholder="Search or paste an emoji"]')!;
  const cells = () => [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] button')];
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const enter = () => act(async () => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  return { cells, type, enter, unmount: () => act(async () => root.unmount()) };
}

it("browses the common emoji, then every group Unicode lists, with jumps to each", async () => {
  const { cells, unmount } = await render();
  const heads = [...document.querySelectorAll("[data-emoji-group]")].map((h) => h.textContent);
  expect(heads).toEqual(["Common", "Smileys", "People", "Nature", "Food", "Places", "Activities", "Objects", "Symbols", "Flags"]);
  const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('[role="tablist"][aria-label="Emoji groups"] [role="tab"]')];
  expect(tabs()).toHaveLength(10);
  // The tabs are line icons, never emoji, and the group in view is the selected one.
  expect(tabs().every((b) => b.querySelector("svg") && !b.textContent)).toBe(true);
  expect(tabs().filter((b) => b.getAttribute("aria-selected") === "true").map((b) => b.title)).toEqual(["Common"]);
  await act(async () => tabs()[3].click());
  expect(tabs().filter((b) => b.getAttribute("aria-selected") === "true").map((b) => b.title)).toEqual(["Nature"]);
  expect(cells().length).toBeGreaterThan(1900);
  expect(cells().find((b) => b.textContent === "🦩")!.getAttribute("aria-label")).toBe("flamingo");
  await unmount();
});

it("finds any emoji by its words, and Enter takes the first", async () => {
  const { cells, type, enter, unmount } = await render();
  await type("flamingo");
  expect(cells().map((b) => b.textContent)).toEqual(["🦩"]);
  await enter();
  expect(picked).toEqual(["🦩"]);
  await unmount();
});

it("offers an emoji pasted in the field first, and Enter takes it", async () => {
  const { cells, type, enter, unmount } = await render();
  await type(" 👋🏽 ");
  expect(cells().map((b) => b.textContent)).toEqual(["👋🏽"]);
  await enter();
  expect(picked).toEqual(["👋🏽"]);
  await unmount();
});

it("takes no text that isn't one emoji as an emoji", async () => {
  const { cells, type, unmount } = await render();
  await type("🔥🔥");
  expect(cells()).toHaveLength(0);
  expect(document.body.textContent).toContain("No emoji match.");
  await unmount();
});
