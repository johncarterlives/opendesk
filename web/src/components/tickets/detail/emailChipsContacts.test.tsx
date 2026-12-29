import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import { api } from "@/lib/api/endpoints";
import type { Contact } from "@/lib/api/types";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EmailChips } from "./composerParts";

const contact = (name: string, email: string | null) => ({ id: email ?? name, name, email }) as Contact;

describe("EmailChips contact suggestions", () => {
  let host: HTMLDivElement;
  let root: Root;
  let search: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await i18n.changeLanguage("en");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    search = vi.spyOn(api.contacts, "search").mockResolvedValue({
      data: [contact("Jane Doe", "jane@acme.test"), contact("No Address", null), contact("Jan Taken", "jan@acme.test"), contact("Jo Bloggs", "jo@acme.test")],
      total: 4,
    } as never);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function chips(initial: string[], contacts?: boolean) {
    const onChange = vi.fn<(v: string[]) => void>();
    function Host() {
      const [values, setValues] = useState(initial);
      return (
        <EmailChips
          label="Cc"
          values={values}
          contacts={contacts}
          onChange={(v) => {
            onChange(v);
            setValues(v);
          }}
        />
      );
    }
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <TooltipProvider>
            <Host />
          </TooltipProvider>
        </QueryClientProvider>,
      ),
    );
    return onChange;
  }

  const input = () => host.querySelector<HTMLInputElement>('input[aria-label="Cc"]')!;
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  async function type(text: string, settle = true) {
    const el = input();
    await act(async () => {
      el.focus();
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    if (!settle) return;
    await act(async () => vi.advanceTimersByTimeAsync(250));
    await act(async () => vi.advanceTimersByTimeAsync(50));
  }
  async function key(k: string) {
    const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
    await act(async () => void input().dispatchEvent(e));
    return e;
  }

  it("offers matching contacts with an address not already in the field, and Enter adds the highlighted one", async () => {
    const onChange = await chips(["jan@acme.test"]);
    await type("ja");
    expect(search).toHaveBeenCalledWith({ q: "ja", limit: 8 });
    expect(options().map((o) => o.querySelector(".mono")?.textContent)).toEqual(["jane@acme.test", "jo@acme.test"]);
    expect(input().getAttribute("aria-expanded")).toBe("true");
    await key("ArrowDown");
    expect(options()[1].getAttribute("aria-selected")).toBe("true");
    await key("Enter");
    expect(onChange).toHaveBeenLastCalledWith(["jan@acme.test", "jo@acme.test"]);
    expect(input().value).toBe("");
  });

  it("waits for two characters, and Escape closes the list", async () => {
    await chips([]);
    await type("j");
    expect(search).not.toHaveBeenCalled();
    expect(options()).toHaveLength(0);
    await type("jane");
    expect(options()).toHaveLength(3);
    await key("Escape");
    expect(options()).toHaveLength(0);
  });

  it("keeps a whole address typed, and lets a name be searched with a space", async () => {
    const onChange = await chips([]);
    await type("Jane");
    expect((await key(" ")).defaultPrevented).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    await type("sam@acme.test");
    expect((await key(" ")).defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith(["sam@acme.test"]);
    await type("bo@acme.test");
    await key("Enter");
    expect(onChange).toHaveBeenLastCalledWith(["sam@acme.test", "bo@acme.test"]);
  });

  it("never adds someone found for earlier text when Enter follows quickly", async () => {
    const onChange = await chips([]);
    await type("ja");
    await type("jane", false);
    expect(options().map((o) => o.querySelector(".mono")?.textContent)).toEqual(["jane@acme.test"]);
    await type("jazz", false);
    expect(options()).toHaveLength(0);
    await key("Enter");
    expect(onChange).not.toHaveBeenCalled();
    expect(input().value).toBe("jazz");
  });

  it("does not search when contacts are off", async () => {
    await chips([], false);
    await type("jane");
    expect(search).not.toHaveBeenCalled();
    expect(input().getAttribute("role")).toBeNull();
  });
});
