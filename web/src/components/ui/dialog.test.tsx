import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Dialog } from "./dialog";

let host: HTMLDivElement;
let root: Root;
const pointer = (coarse: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches: coarse && q === "(pointer: coarse)", addEventListener() {}, removeEventListener() {} }));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const open = (field: boolean) =>
  act(async () =>
    root.render(
      <Dialog open onOpenChange={() => {}} title="New ticket" actions={<button type="button">Open full page</button>}>
        {field && <input aria-label="Name" autoFocus />}
      </Dialog>,
    ),
  );

it("gives a touch screen's focus to the panel, so no button's tooltip opens with it", async () => {
  pointer(true);
  await open(false);
  expect(document.activeElement?.getAttribute("role")).toBe("dialog");
});

it("keeps the first button focused with a mouse and keyboard", async () => {
  pointer(false);
  await open(false);
  expect(document.activeElement?.textContent).toBe("Open full page");
});

it("leaves the focus on a field that asks for it, on a touch screen too", async () => {
  pointer(true);
  await open(true);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Name");
});
