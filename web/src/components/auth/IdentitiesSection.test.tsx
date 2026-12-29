import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { i18n } from "@/i18n";
import { ConfirmProvider } from "@/components/ui/confirm";
import { TooltipProvider } from "@/components/ui/tooltip";
import { http } from "@/lib/api/client";
import type { Identity } from "@/lib/api/types";
import { IdentitiesSection, isRelayAddress } from "./IdentitiesSection";
import { appleButton, providerName, withAppleFirst } from "./parts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let qc: QueryClient;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const identities: Identity[] = [
  { id: "i1", provider: "apple", email: "k7wq2m9x4d@privaterelay.appleid.com", created_at: "2026-09-02T09:14:00Z" },
  { id: "i2", provider: "google", email: "maya@margin.app", created_at: "2026-06-18T16:40:00Z" },
];

async function show() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <ConfirmProvider>
            <IdentitiesSection />
          </ConfirmProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  );
  await act(async () => new Promise((r) => setTimeout(r, 0)));
}

describe("Sign in with Apple", () => {
  it("puts Apple first among the providers and names it", () => {
    const ids = withAppleFirst([{ id: "google" }, { id: "github" }, { id: "apple" }]).map((p) => p.id);
    expect(ids).toEqual(["apple", "google", "github"]);
    expect(providerName("apple")).toBe("Apple");
  });

  it("styles the Apple button black on light pages and white on dark ones", () => {
    expect(appleButton).toContain("bg-black");
    expect(appleButton).toContain("text-white");
    expect(appleButton).toContain("dark:bg-white");
    expect(appleButton).toContain("dark:text-black");
  });

  it("tells Hide My Email addresses apart", () => {
    expect(isRelayAddress("abc@PrivateRelay.AppleID.com")).toBe(true);
    expect(isRelayAddress("maya@margin.app")).toBe(false);
  });
});

describe("Linked sign-ins", () => {
  it("lists each linked provider and unlinks one after a confirmation", async () => {
    const get = vi.spyOn(http, "get").mockResolvedValue(identities as never);
    const del = vi.spyOn(http, "del").mockResolvedValue(undefined as never);
    await show();
    expect(get).toHaveBeenCalledWith("/v1/me/identities", { workspace: false });
    expect(container.textContent).toContain("Linked sign-ins");
    expect(container.textContent).toContain("Apple");
    expect(container.textContent).toContain("k7wq2m9x4d@privaterelay.appleid.com (Hide My Email)");
    expect(container.textContent).toContain("maya@margin.app");

    const unlink = container.querySelector<HTMLButtonElement>('button[aria-label="Unlink Apple"]');
    expect(unlink).toBeTruthy();
    await act(async () => unlink!.click());
    expect(document.body.textContent).toContain("Unlink Apple?");
    expect(del).not.toHaveBeenCalled();
    const confirm = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Unlink" && !b.getAttribute("aria-label"));
    await act(async () => confirm!.click());
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(del).toHaveBeenCalledWith("/v1/me/identities/i1", undefined, { workspace: false });
  });

  it("shows an empty state without linked sign-ins", async () => {
    vi.spyOn(http, "get").mockResolvedValue([] as never);
    await show();
    expect(container.textContent).toContain("No linked sign-ins");
  });
});
