// The mail sidebar and Space rows share the Away badge and address indicator.

import { AtSign } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Tooltip } from "@/components/ui/tooltip";
import type { MailAccount, MailIdentity } from "@/lib/api/types";
import { aliasesOf } from "@/lib/collab/identities";
import { isAway } from "@/lib/collab/outOfOffice";

export function AwayPill() {
  const { t } = useTranslation("collab");
  return (
    <Tooltip content={t("nav.awayTip")}>
      <span className="ml-auto flex shrink-0">
        <Badge tone="amber" className="h-4 rounded-[4px] px-1 text-[10px]">
          {t("nav.away")}
        </Badge>
      </span>
    </Tooltip>
  );
}

function AliasIndicator({ aliases }: { aliases: MailIdentity[] }) {
  const { t } = useTranslation("collab");
  const label = t("address.pillTip", { count: aliases.length });
  return (
    <Tooltip
      content={
        <span className="flex flex-col gap-0.5">
          <span>{label}</span>
          {aliases.slice(0, 8).map((x) => (
            <span key={x.email} className="mono text-[11px] opacity-80">
              {x.email}
            </span>
          ))}
          {aliases.length > 8 && <span className="opacity-80">{t("address.more", { count: aliases.length - 8 })}</span>}
        </span>
      }
    >
      <span className="flex shrink-0 text-fg-3" role="img" aria-label={label}>
        <AtSign aria-hidden className="size-3.5" />
      </span>
    </Tooltip>
  );
}

export function AccountTags({ account }: { account: MailAccount }) {
  const away = isAway(account);
  const aliases = aliasesOf(account);
  if (!away && !aliases.length) return null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1">
      {away && <AwayPill />}
      {aliases.length > 0 && <AliasIndicator aliases={aliases} />}
    </span>
  );
}
