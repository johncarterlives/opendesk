import { useTranslation } from "react-i18next";
import { Avatar } from "@/components/ui/avatar";
import { Checkbox } from "@/components/ui/checkbox";
import type { InvitationSetup, Member, Role, Team } from "@/lib/api/types";
import { SinglePick } from "./pickers";
import { TeamDot } from "./teams";

export type SetupChoice = {
  source: string;
  teams: string[];
  sidebar: boolean;
  limit: boolean;
};

function availableTeams(source: string, teams: Team[], role: Role) {
  return teams.flatMap((team) => {
    const membership = !team.private && team.members.find((m) => m.user_id === source);
    if (!membership) return [];
    const as = role === "viewer" || membership.role === "observer" ? "observer" : "member";
    return [{ team, role: as } as const];
  });
}

/** Choose once, then keep the request in sync with what the admin can still see. */
export function reviewedSetup(choice: SetupChoice | undefined, members: Member[], teams: Team[], role: Role): InvitationSetup | undefined {
  const member = members.find((m) => m.user.id === choice?.source);
  if (!member || !choice) return;
  const selected = availableTeams(choice.source, teams, role)
    .filter(({ team }) => choice.teams.includes(team.id))
    .map(({ team, role }) => ({ id: team.id, role }));
  const limit = role !== "viewer" && choice.limit && member.max_open_tickets;
  return { from_user_id: choice.source, teams: selected, sidebar: choice.sidebar, ...(limit ? { max_open_tickets: limit } : {}) };
}

export function InvitationSetupField({
  members, teams, role, value, onChange,
}: {
  members: Member[];
  teams: Team[];
  role: Role;
  value?: SetupChoice;
  onChange: (choice?: SetupChoice) => void;
}) {
  const { t } = useTranslation("settings", { keyPrefix: "members.inviteDialog" });
  const { t: tr } = useTranslation("settingsTeams");
  const source = members.find((m) => m.user.id === value?.source);
  const items = members.map(({ user }) => ({
    value: user.id,
    label: user.name || user.email,
    icon: <Avatar name={user.name || user.email} src={user.avatar_url} size="xs" />,
    hint: user.email,
    keywords: [user.email],
  }));
  const choose = (id: string) => {
    if (id === "default") return onChange(undefined);
    onChange({ source: id, teams: availableTeams(id, teams, role).map(({ team }) => team.id), sidebar: true, limit: true });
  };
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1.5 text-[12.5px] font-medium">{t("setup")}</legend>
      <SinglePick
        items={[{ value: "default", label: t("defaultSetup"), strict: true }, ...items]}
        value={source?.user.id ?? "default"}
        onChange={choose}
        placeholder={t("defaultSetup")}
        searchPlaceholder={t("findTeammate")}
        size="md"
        width={320}
        className="w-full"
      />
      {value && source && (
        <>
          <div className="max-h-52 overflow-y-auto rounded-md border border-line px-3 py-1 text-[12.5px]">
            <label className="flex min-h-8 items-center gap-2">
              <Checkbox checked={value.sidebar} onCheckedChange={(sidebar) => onChange({ ...value, sidebar })} />
              {t("sidebar")}
            </label>
            {role !== "viewer" && !!source.max_open_tickets && (
              <label className="flex min-h-8 items-center gap-2">
                <Checkbox checked={value.limit} onCheckedChange={(limit) => onChange({ ...value, limit })} />
                {t("limit", { limit: source.max_open_tickets })}
              </label>
            )}
            {availableTeams(value.source, teams, role).map(({ team, role }) => (
              <label key={team.id} className="flex min-h-8 items-center gap-2">
                <Checkbox
                  aria-label={team.name}
                  checked={value.teams.includes(team.id)}
                  onCheckedChange={(on) => onChange({ ...value, teams: on ? [...value.teams, team.id] : value.teams.filter((id) => id !== team.id) })}
                />
                <TeamDot team={team} />
                <span className="min-w-0 flex-1 truncate">{team.name}</span>
                <span className="text-xs text-fg-3">{tr(`roles.${role}`)}</span>
              </label>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-fg-3">{t("setupHint")}</p>
        </>
      )}
    </fieldset>
  );
}
