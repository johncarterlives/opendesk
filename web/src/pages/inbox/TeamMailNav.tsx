import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Inbox, Mail } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { accountUnread } from "@/lib/collab/badges";
import { accountsForTeam } from "@/lib/collab/boxes";
import { useCollab } from "@/lib/collab/hooks";
import { cn } from "@/lib/cn";
import { q } from "@/lib/queries";

type TeamScope = { teamId: string; mine: ReadonlySet<string> };

export function useTeamMail({ teamId, mine }: TeamScope) {
  const { enabled } = useCollab();
  const accounts = useQuery({ ...q.mailAccounts(), enabled });
  const counts = useQuery({ ...q.mailCounts(), enabled });
  return useMemo(() => accountsForTeam(enabled ? accounts.data ?? [] : [], teamId, mine).map((account) => ({
    ...account,
    unread: accountUnread(account, counts.data),
  })), [enabled, accounts.data, counts.data, teamId, mine]);
}

export function TeamMailNav({ teamId, mine }: TeamScope) {
  const accounts = useTeamMail({ teamId, mine });
  if (!accounts.length) return null;
  return <TeamMailTabs teamId={teamId} unread={accounts.reduce((sum, a) => sum + a.unread, 0)} />;
}

export function TeamMailTabs({ teamId, unread, mail = false }: { teamId: string; unread: number; mail?: boolean }) {
  const { t } = useTranslation("navigation");
  const tab = (active: boolean) => cn(
    "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium outline-none transition-colors focus-visible:shadow-[0_0_0_2px_var(--focus)]",
    active ? "bg-surface text-fg shadow-sm" : "text-fg-3 hover:text-fg",
  );
  return (
    <nav aria-label={t("titles.team")} className="mx-4 my-1 inline-flex w-fit gap-0.5 self-start rounded-lg bg-sunken p-0.5">
      <Link to="/teams/$teamId/{-$ticketId}" params={{ teamId, ticketId: undefined }} search={{}} className={tab(!mail)} aria-current={!mail ? "page" : undefined} preload="intent">
        <Inbox className="size-3.5" />{t("titles.tickets")}
      </Link>
      <Link to="/teams/$teamId/mail/{-$threadId}" params={{ teamId, threadId: undefined }} search={{}} className={tab(mail)} aria-current={mail ? "page" : undefined} preload="intent">
        <Mail className="size-3.5" />{t("titles.mail")}
        {unread > 0 && <span className="mono text-[11px] text-fg-3">{unread}</span>}
      </Link>
    </nav>
  );
}
