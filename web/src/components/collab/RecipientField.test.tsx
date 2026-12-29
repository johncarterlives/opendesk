import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Direction } from "radix-ui";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RecipientField } from "./RecipientField";

const calls = vi.hoisted(() => ({
  recipients: vi.fn(),
  hideRecipient: vi.fn(),
  unhideRecipient: vi.fn(),
  contacts: vi.fn(),
}));

vi.mock("@/lib/api/endpoints", () => ({
  api: {
    collab: { recipients: calls.recipients, hideRecipient: calls.hideRecipient, unhideRecipient: calls.unhideRecipient },
    contacts: { search: calls.contacts },
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  calls.recipients.mockResolvedValue({ data: [] });
  calls.contacts.mockResolvedValue({ data: [], next_cursor: null });
  calls.hideRecipient.mockResolvedValue(undefined);
  calls.unhideRecipient.mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

async function show(values: string[]) {
  const onChange = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <RecipientField label="To" values={values} onChange={onChange} />
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
  return onChange;
}

/** The field as a composer holds it: what it changes comes back to it. */
async function live(start: string[], dir: "ltr" | "rtl" = "ltr") {
  let now = start;
  function Held() {
    const [values, setValues] = useState(start);
    now = values;
    return <RecipientField label="To" values={values} onChange={setValues} />;
  }
  await act(async () =>
    root.render(
      <Direction.Provider dir={dir}>
        <QueryClientProvider client={new QueryClient()}>
          <TooltipProvider>
            <Held />
          </TooltipProvider>
        </QueryClientProvider>
      </Direction.Provider>,
    ),
  );
  return () => now;
}

const field = () => container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const editor = () => container.querySelector<HTMLInputElement>('input[aria-label^="Edit "]');
const chip = (email: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="Edit ${email}"]`)!;

async function type(el: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function key(el: HTMLElement, k: string) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
}

describe("RecipientField", () => {
  it("turns a clicked chip back into text and puts the fixed address in its place", async () => {
    const onChange = await show(["a@x.test", "larry@domian.test", "c@x.test"]);
    await act(async () => chip("larry@domian.test").click());
    expect(editor()?.value).toBe("larry@domian.test");
    await type(editor()!, "larry@domain.test");
    await key(editor()!, "Enter");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(["a@x.test", "larry@domain.test", "c@x.test"]);
  });

  it("puts the original back on Escape", async () => {
    const onChange = await show(["larry@domian.test"]);
    await act(async () => chip("larry@domian.test").click());
    expect(document.activeElement).toBe(editor());
    // A valid address typed, then given up: moving focus back must not save it.
    await type(editor()!, "someone@else.test");
    await key(editor()!, "Escape");
    expect(editor()).toBeNull();
    expect(chip("larry@domian.test")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps an invalid edit open with the error", async () => {
    const onChange = await show(["larry@domian.test"]);
    await act(async () => chip("larry@domian.test").click());
    await type(editor()!, "larry at domain");
    await key(editor()!, "Enter");
    expect(editor()?.value).toBe("larry at domain");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("is not an email address");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("fixes the address it opened when another one is removed meanwhile", async () => {
    const values = await live(["a@x.test", "larry@domian.test", "c@x.test"]);
    await act(async () => chip("larry@domian.test").click());
    await type(editor()!, "larry at domain");
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Remove a@x.test"]')!.click());
    expect(editor()?.value).toBe("larry at domain");
    await type(editor()!, "larry@domain.test");
    await key(editor()!, "Enter");
    expect(values()).toEqual(["larry@domain.test", "c@x.test"]);
  });

  it("finishes one address before the next is opened", async () => {
    await live(["larry@domian.test", "c@x.test"]);
    await act(async () => chip("larry@domian.test").click());
    await type(editor()!, "larry at domain");
    await act(async () => chip("c@x.test").click());
    expect(editor()?.value).toBe("larry at domain");
  });

  it.each([["ltr", "ArrowLeft"], ["rtl", "ArrowRight"]] as const)("reaches the addresses before the field in %s with %s", async (dir, back) => {
    await live(["a@x.test", "c@x.test"], dir);
    await act(async () => field().focus());
    await key(field(), back);
    expect(document.activeElement).toBe(chip("c@x.test"));
    await key(chip("c@x.test"), back);
    expect(document.activeElement).toBe(chip("a@x.test"));
  });

  it("fixes the last address on Backspace in the empty field instead of dropping it", async () => {
    const onChange = await show(["a@x.test", "larry@domian.test"]);
    await key(field(), "Backspace");
    expect(editor()?.value).toBe("larry@domian.test");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("removes a suggestion from Sent from the person's suggestions", async () => {
    calls.recipients.mockResolvedValue({ data: [{ email: "larry@domian.test", name: "Larry", conversations: 1, last_at: "2026-12-01T00:00:00Z" }] });
    await show([]);
    await act(async () => field().focus());
    await type(field(), "lar");
    await act(async () => new Promise((r) => setTimeout(r, 300)));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(calls.recipients).toHaveBeenCalledWith({ q: "lar", limit: 6 });
    const hide = container.querySelector<HTMLButtonElement>('button[aria-label="Remove larry@domian.test from suggestions"]');
    expect(hide).toBeTruthy();
    await act(async () => {
      hide!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    });
    expect(calls.hideRecipient).toHaveBeenCalledWith("larry@domian.test");
    expect(container.querySelector('[role="option"]')).toBeNull();
  });
});
