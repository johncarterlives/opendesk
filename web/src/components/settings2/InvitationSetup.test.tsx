import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, expect, it } from "vitest";
import { loadAgentCatalogs } from "@/i18n";
import type { Member, Role, Team } from "@/lib/api/types";
import { InvitationSetupField, reviewedSetup, type SetupChoice } from "./InvitationSetup";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
Element.prototype.scrollIntoView ??= () => {};

const members = [{ user: { id: "amy", name: "Amy", email: "amy@example.test" }, role: "admin", max_open_tickets: 12, message_delete: "all" }] as Member[];
const team = (name: string, role: string, secret = false) => ({ id: name, name, private: secret, color: "blue", members: [{ user_id: "amy", role }] }) as Team;
const teams = [team("Sales", "lead"), team("Support", "observer"), team("Finance", "member", true)];

beforeAll(() => loadAgentCatalogs("en"));

it("only applies the reviewed choices, even if team membership changes while inviting", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let result: ReturnType<typeof reviewedSetup>;
  function Field({ role, current }: { role: Role; current: Team[] }) {
    const [value, setValue] = useState<SetupChoice>();
    result = reviewedSetup(value, members, current, role);
    return <InvitationSetupField members={members} teams={current} role={role} value={value} onChange={setValue} />;
  }
  const render = (role: Role, current = teams) => act(async () => root.render(<Field role={role} current={current} />));
  const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
  try {
    await render("agent");
    expect(result).toBeUndefined();
    await click(host.querySelector("button"));
    await click([...document.querySelectorAll("[cmdk-item]")].find((item) => item.textContent?.includes("Amy")));
    expect(host.textContent).not.toContain("Finance");
    expect(result).toEqual({ from_user_id: "amy", teams: [{ id: "Sales", role: "member" }, { id: "Support", role: "observer" }], max_open_tickets: 12, sidebar: true });
    await click(host.querySelector('[aria-label="Support"]'));
    await render("viewer", [...teams, team("New team", "member")]);
    expect(result).toEqual({ from_user_id: "amy", teams: [{ id: "Sales", role: "observer" }], sidebar: true });
    await render("agent", [team("Sales", "member", true)]);
    expect(result?.teams).toEqual([]);
    await click(host.querySelector('[role="checkbox"]'));
    expect(result?.sidebar).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
