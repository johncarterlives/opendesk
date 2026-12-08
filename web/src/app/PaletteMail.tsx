import type { NavigateOptions } from "@tanstack/react-router";
import { Command } from "cmdk";
import { List } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AccountDot } from "@/components/collab/bits";
import type { MailAccount, MailThread } from "@/lib/api/types";
import { accountName } from "@/lib/collab/boxes";
import { ownEmails } from "@/lib/collab/identities";
import { normEmail } from "@/lib/collab/recipients";
import { relShort } from "@/lib/format";
import { groupCls, Item } from "./paletteItems";

/** The start of a found conversation's value: the menu ranks these as a group (CommandPalette's score). */
export const MAIL_HIT = "mail hit ";
/** See all mail: scored 0, like See all tickets, so it stays under the conversations it lists. */
export const SEE_ALL_MAIL = "see all mail";

type Link = (to: NavigateOptions) => { href: string; onSelect: () => void };

/**
 * The conversations a command menu search finds in every account the caller sees (GH#735), and
 * See all mail, which opens All mail searched for the same words. The mail list's own search
 * narrows the mail in view; this one finds mail from anywhere in the app.
 */
export function MailResults({ threads, query, accounts, link }: { threads: MailThread[]; query: string; accounts: MailAccount[]; link: Link }) {
  const { t } = useTranslation("collab");
  const own = useMemo(() => new Set(accounts.flatMap((a) => ownEmails(a))), [accounts]);
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  return (
    <Command.Group heading={t("palette.group")} forceMount className={groupCls}>
      {threads.map((th) => {
        const account = byId.get(th.account_id);
        // Who wrote: the first person on it who is not one of our own addresses.
        const sender = th.participants.find((p) => !own.has(normEmail(p.email))) ?? th.participants[0];
        return (
          <Item
            forceMount
            key={th.id}
            value={`${MAIL_HIT}${th.id}`}
            // Found by the server, in the body too: the query keeps it ranked with the rest.
            keywords={[query]}
            icon={<span className="flex size-4 shrink-0 items-center justify-center"><AccountDot color={account?.color ?? "gray"} title={account ? accountName(account) : undefined} /></span>}
            hint={<span className="mono inline-block text-right sm:min-w-[12ch]">{relShort(th.last_message_at)}</span>}
            {...link({ to: "/mail/$box/{-$threadId}", params: { box: "all", threadId: th.id }, search: {} })}
          >
            <span className="max-w-[40%] shrink-0 truncate" data-ph-mask>
              {sender?.name || sender?.email || t("list.me")}
            </span>
            <span className="truncate text-fg-2" data-ph-mask>
              {th.subject || t("list.noSubject")}
            </span>
          </Item>
        );
      })}
      {/* Every conversation the search finds, in All mail, where the list pages and selects. */}
      <Item forceMount value={SEE_ALL_MAIL} icon={<List />} {...link({ to: "/mail/$box/{-$threadId}", params: { box: "all", threadId: undefined }, search: { q: query } })}>
        <span className="truncate text-fg-2">{t("palette.seeAll", { query })}</span>
      </Item>
    </Command.Group>
  );
}
