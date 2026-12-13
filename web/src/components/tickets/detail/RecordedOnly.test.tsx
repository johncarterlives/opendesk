import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import type { Mailbox, Ticket } from "@/lib/api/types";
import { emailedReplies, recordedReason, type TeamsCtx } from "../teams";
import { RecordedOnly } from "./RecordedOnly";

const mailbox = (over: Partial<Mailbox> = {}): Mailbox =>
  ({ id: "mb-1", brand_id: "brand-1", team_id: null, private: false, status: "active", created_at: "2026-01-01T00:00:00Z", ...over }) as Mailbox;

const ticket = (over: Partial<Ticket> = {}): Ticket =>
  ({
    id: "t-1",
    channel: "phone",
    brand_id: "brand-1",
    team_id: null,
    mailbox_id: null,
    contact: { id: "c-1", email: "vera@example.com", name: "Vera", avatar_url: null },
    ...over,
  }) as Ticket;

const noEmail = { id: "c-1", email: null, name: "Vera", avatar_url: null };

function ctx(mailboxes: Mailbox[]): TeamsCtx {
  const byId = <R extends { id: string }>(rows: R[]) => (id: string | null | undefined) => rows.find((r) => r.id === id);
  return { mailboxes, widgets: [], mailbox: byId(mailboxes), widget: () => undefined } as unknown as TeamsCtx;
}

describe("emailedReplies", () => {
  it("is true for a phone or API ticket whose contact has an email address", () => {
    expect(emailedReplies(ticket())).toBe(true);
    expect(emailedReplies(ticket({ channel: "api" }))).toBe(true);
  });

  it("is false without an address, and for the channels that have their own way", () => {
    expect(emailedReplies(ticket({ contact: noEmail }))).toBe(false);
    expect(emailedReplies(ticket({ contact: null }))).toBe(false);
    expect(emailedReplies(ticket({ channel: "email" }))).toBe(false);
    expect(emailedReplies(ticket({ channel: "chat" }))).toBe(false);
  });
});

describe("recordedReason", () => {
  it("names why a phone or API reply stays in the ticket", () => {
    expect(recordedReason(ctx([mailbox()]), ticket({ contact: noEmail }))).toBe("no_contact_email");
    expect(recordedReason(ctx([]), ticket())).toBe("no_mailbox");
    expect(recordedReason(ctx([mailbox({ status: "disabled" })]), ticket({ channel: "api" }))).toBe("no_mailbox");
  });

  it("is null while an address can send, and for other channels", () => {
    expect(recordedReason(ctx([mailbox()]), ticket())).toBeNull();
    expect(recordedReason(ctx([]), ticket({ channel: "email" }))).toBeNull();
    expect(recordedReason(ctx([]), ticket({ channel: "chat" }))).toBeNull();
  });
});

describe("RecordedOnly", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await i18n.changeLanguage("en");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const render = (t: Ticket, c: TeamsCtx) => act(async () =>
      root.render(
        <TooltipProvider>
          <RecordedOnly ticket={t} ctx={c} />
        </TooltipProvider>,
      ),
    );
  const line = () => host.querySelector('[role="status"]')?.textContent ?? "";

  it("says a reply is recorded and not emailed when the contact has no address", async () => {
    await render(ticket({ contact: noEmail }), ctx([mailbox()]));
    expect(line()).toBe("Saved here, not emailed: the contact has no email address.");
  });

  it("says so when the brand has no mailbox that can send", async () => {
    await render(ticket(), ctx([]));
    expect(line()).toBe("Saved here, not emailed: this brand has no mailbox that can send.");
  });

  it("stays quiet when the reply is emailed", async () => {
    await render(ticket(), ctx([mailbox()]));
    expect(line()).toBe("");
  });
});
