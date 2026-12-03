// Follow-ups (contracts/collab.md "Follow-ups"): the composer's "Follow up if no reply" choice,
// and the conversation's line saying when its follow-up goes, with Cancel. The texts are the
// member's own (Settings → Mail follow-ups); a send copies them, and any later message in the
// conversation stops the follow-up.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { Repeat, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api/endpoints";
import type { MailThreadFollowUp } from "@/lib/api/types";
import { cn } from "@/lib/cn";
import { weekdayClock, fullDate } from "@/lib/format";
import { q, qk } from "@/lib/queries";
import { Menu, MenuChoice, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";

/** The delays the composer offers, in hours. */
export const FOLLOW_UP_CHOICES = [24, 48, 72, 168] as const;

/** "1 day", "3 days", "1 week": a delay in hours, as the menu says it. */
export function followUpDelayLabel(hours: number, t: TFunction<"collab">): string {
  if (hours % 168 === 0) return t("followUps.weeks", { count: hours / 168 });
  if (hours % 24 === 0) return t("followUps.days", { count: hours / 24 });
  return t("followUps.hours", { count: hours });
}

/** The composer's follow-up choice: off (0) or hours after it goes out. */
export function FollowUpMenu({ hours, onChange, disabled }: { hours: number; onChange: (hours: number) => void; disabled?: boolean }) {
  const { t } = useTranslation("collab");
  const navigate = useNavigate();
  const { data: settings, isLoading } = useQuery(q.mailFollowUpSettings());
  const configured = !!settings?.configured;
  const on = hours > 0 && configured;
  const label = on ? t("followUps.composerOn", { delay: followUpDelayLabel(hours, t) }) : t("followUps.composer");
  const openSettings = () => void navigate({ to: "/settings/mail-follow-ups" });
  return (
    <Menu>
      <Tooltip content={label}>
        <MenuTrigger asChild>
          <button
            type="button"
            aria-label={label}
            disabled={disabled}
            className={cn(
              "flex h-7 items-center gap-1 rounded-md px-1.5 text-[11.5px] outline-none transition-colors focus-visible:shadow-[0_0_0_2px_var(--focus)] disabled:opacity-40 data-[state=open]:bg-hover",
              on ? "bg-tone-blue-soft text-tone-blue hover:brightness-95" : "text-fg-3 hover:bg-hover hover:text-fg",
            )}
          >
            <Repeat className="size-3.5" />
            {on && <span className="whitespace-nowrap font-medium">{followUpDelayLabel(hours, t)}</span>}
          </button>
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="start" className="w-[264px]">
        <MenuLabel>{t("followUps.composer")}</MenuLabel>
        {isLoading ? null : !configured ? (
          <>
            <p className="px-2 pb-2 text-[12px] leading-snug text-fg-2">{t("followUps.notSetUp")}</p>
            <MenuItem icon={<Repeat />} onSelect={openSettings}>
              {t("followUps.setUp")}
            </MenuItem>
          </>
        ) : (
          <>
            <MenuChoice checked={hours === 0} onSelect={() => onChange(0)}>
              {t("followUps.off")}
            </MenuChoice>
            {FOLLOW_UP_CHOICES.map((h) => (
              <MenuChoice key={h} checked={hours === h} onSelect={() => onChange(h)}>
                {t("followUps.after", { delay: followUpDelayLabel(h, t) })}
              </MenuChoice>
            ))}
            <p className="px-2 pb-1.5 pt-1 text-[11.5px] leading-snug text-fg-3">
              {settings?.second_html ? t("followUps.howTwo", { delay: followUpDelayLabel(settings.second_after_hours, t) }) : t("followUps.how")}
            </p>
            <MenuSeparator />
            <MenuItem icon={<Repeat />} onSelect={openSettings}>
              {t("followUps.editTexts")}
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

/** The conversation's next follow-up: when it goes and who set it, with Cancel for who may act. */
export function FollowUpNotice({ threadId, followUp, canAct }: { threadId: string; followUp: MailThreadFollowUp; canAct: boolean }) {
  const { t } = useTranslation("collab");
  const qc = useQueryClient();
  const cancel = useMutation({
    mutationFn: () => api.collab.followUps.cancel(followUp.id),
    onSuccess: () => toast.success(t("followUps.cancelled")),
    onError: (e) => toast.error(e, t("followUps.cancelFailed")),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.mailThread(threadId) });
      void qc.invalidateQueries({ queryKey: qk.mailFollowUps });
    },
  });
  const when = weekdayClock(followUp.due_at);
  const line = followUp.mine || !followUp.by
    ? t(followUp.step > 1 ? "followUps.noticeSecond" : "followUps.notice", { when })
    : t(followUp.step > 1 ? "followUps.noticeSecondBy" : "followUps.noticeBy", { when, name: followUp.by.name });
  return (
    <p className="flex min-h-7 min-w-0 items-center gap-1.5 px-1 text-[11.5px] text-tone-blue" data-testid="follow-up-notice">
      <Repeat className="size-3 shrink-0" aria-hidden />
      <Tooltip content={fullDate(followUp.due_at)}>
        <span className="min-w-0 truncate">{line}</span>
      </Tooltip>
      {canAct && (
        <button
          type="button"
          onClick={() => cancel.mutate()}
          disabled={cancel.isPending}
          className="ml-1 inline-flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-fg-3 outline-none hover:bg-hover hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--focus)] disabled:opacity-50"
        >
          <X className="size-3" />
          {t("followUps.cancel")}
        </button>
      )}
    </p>
  );
}
