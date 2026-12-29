import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useShortcutKeys } from "@/lib/shortcuts";
import { Menu, MenuContent, MenuItem, MenuSub, MenuTrigger } from "./menu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const move = vi.fn();
const print = vi.fn();
const markdown = vi.fn();

beforeEach(async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <Menu open>
        <MenuTrigger asChild><button type="button">Options</button></MenuTrigger>
        <MenuContent>
          <MenuItem shortcut="page.move" onSelect={move}>Move to</MenuItem>
          <MenuItem shortcut="page.print" onSelect={print} disabled>Print</MenuItem>
          <MenuSub label="Export">
            <MenuItem onSelect={markdown}>Markdown</MenuItem>
          </MenuSub>
        </MenuContent>
      </Menu>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useShortcutKeys.setState({ bindings: {} });
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const item = (text: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((x) => x.textContent?.startsWith(text))!;
const press = (el: HTMLElement, key: string, init: KeyboardEventInit = {}) =>
  act(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })));

describe("a key a menu item shows", () => {
  it("runs the item while the menu is open", async () => {
    await press(item("Export"), "m");
    expect(move).toHaveBeenCalledTimes(1);
  });

  it("follows the person's own keys", async () => {
    await act(async () => useShortcutKeys.setState({ bindings: { "page.move": "z" } }));
    await press(item("Export"), "m");
    expect(move).not.toHaveBeenCalled();
    await press(item("Export"), "z");
    expect(move).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a disabled item, or while composing", async () => {
    await press(item("Export"), "p", { metaKey: true });
    expect(print).not.toHaveBeenCalled();
    await press(item("Export"), "m", { isComposing: true });
    expect(move).not.toHaveBeenCalled();
  });

  it("leaves a key pressed in a submenu to the submenu", async () => {
    await press(item("Export"), "ArrowRight");
    expect(item("Markdown")).toBeTruthy();
    await press(item("Markdown"), "m");
    expect(move).not.toHaveBeenCalled();
  });
});
