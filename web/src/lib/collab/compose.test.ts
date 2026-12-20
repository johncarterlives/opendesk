import { beforeEach, describe, expect, it } from "vitest";
import type { MailMessage } from "../api/types";
import { compose, useCompose } from "./compose";

describe("compose.open", () => {
  beforeEach(() => {
    useCompose.setState({ open: false, minimized: false, draft: {}, key: 0, scopeAccountId: undefined });
  });

  it("sends new mail from the account whose inbox is open", () => {
    compose.scope("justin");
    compose.open();
    expect(useCompose.getState().draft.accountId).toBe("justin");
  });

  it("leaves the account to the composer when no single inbox is open", () => {
    compose.open();
    expect(useCompose.getState().draft.accountId).toBeUndefined();
  });

  it("keeps an account asked for over the open inbox's", () => {
    compose.scope("justin");
    compose.open({ accountId: "danielle", to: ["a@b.com"] });
    expect(useCompose.getState().draft.accountId).toBe("danielle");
  });

  it("opens a stored draft in its own account", () => {
    compose.scope("justin");
    compose.open({ fromDraft: { id: "d1", account_id: "danielle" } as MailMessage });
    expect(useCompose.getState().draft.accountId).toBeUndefined();
  });

  it("brings back a composer already open instead of starting again", () => {
    compose.scope("justin");
    compose.open({ to: ["a@b.com"] });
    const key = useCompose.getState().key;
    compose.minimize(true);
    compose.open();
    expect(useCompose.getState()).toMatchObject({ key, minimized: false, draft: { to: ["a@b.com"], accountId: "justin" } });
  });

  it("forgets the inbox when the mail page goes", () => {
    compose.scope("justin");
    compose.scope(undefined);
    compose.open();
    expect(useCompose.getState().draft.accountId).toBeUndefined();
  });
});
