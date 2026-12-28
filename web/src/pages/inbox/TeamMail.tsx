import { Link, useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useDocumentTitle } from "@/app/RootLayout";
import { AccountDot } from "@/components/collab/bits";
import { useTeamsCtx } from "@/components/tickets/teams";
import { EmptyState } from "@/components/ui/empty";
import { accountName } from "@/lib/collab/boxes";
import MailPage from "../mail/MailPage";
import { TeamMailTabs, useTeamMail } from "./TeamMailNav";

export default function TeamMail() {
  const { teamId } = useParams({ from: "/app/teams/$teamId/mail/{-$threadId}" });
  const { t } = useTranslation("collab");
  const { t: tr } = useTranslation("inbox");
  const ctx = useTeamsCtx();
  const name = teamId === "mine" ? tr("teams.myTeams") : ctx.team(teamId)?.name ?? tr("teams.team");
  const accounts = useTeamMail({ teamId, mine: ctx.myTeams });
  useDocumentTitle(accounts.length ? null : t("list.teamMailTitle", { team: name }));
  const unread = accounts.reduce((sum, account) => sum + account.unread, 0);
  const tabs = <TeamMailTabs teamId={teamId} unread={unread} mail />;
  if (!accounts.length) {
    return (
      <section className="flex h-full flex-col">
        <h1 className="px-5 pb-2 pt-4 text-lg font-semibold">{name}</h1>
        {tabs}
        <EmptyState art="inbox" title={t("list.noTeamMail")} description={t("list.noTeamMailHint")} />
      </section>
    );
  }
  return (
    <MailPage team={{ id: teamId, name, accounts, unread }}>
      <div className="flex flex-wrap items-center gap-y-1 pb-2">
        {tabs}
        <ul className="flex min-w-0 flex-1 gap-1 overflow-x-auto px-2" aria-label={t("list.teamMailTitle", { team: name })}>
          {accounts.map((account) => (
            <li key={account.id} className="shrink-0">
              <Link to="/mail/$box/{-$threadId}" params={{ box: "inbox", threadId: undefined }} search={{ account: account.id }} preload="intent"
                className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-fg-2 outline-none hover:bg-hover focus-visible:shadow-[0_0_0_2px_var(--focus)]">
                <AccountDot color={account.color} className="size-2" />
                <span data-ph-mask title={accountName(account)} className="max-w-56 truncate">{account.email}</span>
                {account.unread > 0 && <span className="mono text-[11px] text-fg-3">{t("list.unreadCount", { n: account.unread })}</span>}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </MailPage>
  );
}
