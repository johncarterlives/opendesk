import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Tooltip } from "@/components/ui/tooltip";
import type { Ticket } from "@/lib/api/types";
import { recordedReason, type TeamsCtx } from "../teams";

/**
 * On a phone or API ticket, says when a reply stays in the ticket and is not emailed: the
 * contact has no address, or the brand has no mailbox that can send. Otherwise the reply goes
 * by email, from the address it names (contracts/teams.md "Reply address").
 */
export function RecordedOnly({ ticket, ctx }: { ticket: Ticket; ctx: TeamsCtx }) {
  const { t } = useTranslation("inbox");
  const reason = recordedReason(ctx, ticket);
  if (!reason) return null;
  const text = t(reason === "no_contact_email" ? "composer.recordedNoAddress" : "composer.recordedNoMailbox");
  return (
    <Tooltip content={text}>
      <span role="status" aria-label={text} tabIndex={0} className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-xs text-fg-3 outline-none focus-visible:shadow-[0_0_0_2px_var(--focus)]">
        <TriangleAlert className="size-3.5 shrink-0 text-tone-amber" aria-hidden />
        <span className="min-w-0 truncate">{text}</span>
      </span>
    </Tooltip>
  );
}
