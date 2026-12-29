// The composer's send control: Send, a menu that sends and sets a status, sends later or saves
// the reply as the ticket's shared draft for the team (SharedDraft.tsx), and, where the
// workspace asks for it (settings.send_and_finish_button), sending and finishing on a segment
// of its own before Send ("Send and solve", "Send and close"). To keep that segment in view on
// a narrow reply box the formatting buttons give way first (editor/FormattingBar.tsx); only where
// even one of them has no room beside it does it go back into the menu.

import { Check, ChevronDown, Loader2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { DropdownMenu as M } from "radix-ui";
import { BUTTON } from "@/components/editor/FormattingBar";
import { Morph } from "@/components/motion";
import { Button, buttonVariants } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { floatingPanel } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import type { TicketStatus } from "@/lib/api/types";
import { cn } from "@/lib/cn";
import { StatusIcon } from "../bits";
import { useDisplay } from "../fields";
import { SideIncludeItems, useIncludeSummary, type SideInclude } from "./SideIncludes";

type Phase = "idle" | "sending" | "sent";

/**
 * What the send control offers besides Send: the statuses its menu sends with, and the
 * finishing one on a segment of its own when the workspace wants it there and it fits. A side
 * conversation only puts the ticket on hold; nothing offers the status the ticket is in.
 */
export function sendChoices(o: {
  side: boolean;
  current: TicketStatus;
  finish: ReturnType<typeof useDisplay>["finish"];
  hidden: (s: TicketStatus) => boolean;
  button: boolean;
  fits: boolean;
}): { button: TicketStatus | null; menu: TicketStatus[] } {
  const statuses: TicketStatus[] = o.side ? ["on_hold"] : ["pending", "on_hold", o.finish];
  const options = statuses.filter((s) => s !== o.current && !o.hidden(s));
  const own = o.button && o.fits && options.includes(o.finish) ? o.finish : null;
  return { button: own, menu: options.filter((s) => s !== own) };
}

/**
 * Whether the finish segment, `button` wide, has a place on the toolbar. `room` is what the row
 * leaves the formatting buttons now, with the segment on it or not (`shown`); one button's
 * width stays theirs, for the one that holds the rest.
 */
export function finishFits(room: number, button: number, shown: boolean): boolean {
  return room - (shown ? 0 : button) >= BUTTON;
}

export function SendButton({
  note,
  sideTo,
  include,
  disabled,
  busy,
  onSend,
  onSchedule,
  onShare,
  current,
  phase,
  sentWith,
}: {
  note: boolean;
  /** A side conversation's recipients: it goes to them only, and only "on hold" (waiting on a third party) rides along. */
  sideTo?: string[];
  /** Starting a side conversation: what of the customer's conversation can go along. */
  include?: SideInclude;
  disabled: boolean;
  busy: boolean;
  onSend: (s?: TicketStatus) => void;
  onSchedule?: () => void;
  /** Saves the reply as the ticket's shared draft, for a teammate to edit and send; absent when it can't be saved. */
  onShare?: () => void;
  current: TicketStatus;
  phase: Phase;
  /** The status the last send set, so its own segment shows the spinner and the check. */
  sentWith?: TicketStatus;
}) {
  const { t } = useTranslation("inbox");
  useTranslation("indicators");
  const side = !!sideTo;
  const label = note ? t("composer.addNote") : t("composer.send");
  const display = useDisplay();
  const finish = display.finish;
  const root = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLSpanElement>(null);
  const choose = (fits: boolean) => sendChoices({ side, current, finish, hidden: display.hidden, button: display.finishButton, fits });
  const wanted = choose(true).button !== null;
  const { button: own, menu: options } = choose(useFinishFits(root, ghost, wanted));
  const includes = !!include && (include.quoted > 0 || include.files.length > 0);
  const menu = options.length > 0 || includes || !!onSchedule || !!onShare;
  const along = useIncludeSummary(include);
  const status = (s: TicketStatus) => display.status(s).toLowerCase();
  // The header's words for finishing: "Send and solve", "Send and close", "Send and mark as Done".
  const words = display.finishWords;
  const finishText = note ? t(`composer.noteAndFinish.${words.verb}`, { status: display.status(finish) }) : words.sendTip();
  const ownPhase: Phase = own && sentWith === own ? phase : "idle";
  const hint = busy
    ? t("composer.waitUploads")
    : note
      ? t("composer.addNote")
      : side
        ? sideTo.length
          ? t("composer.sendTo", { to: sideTo.join(", ") }) + (along ? ` ${along}` : "")
          : t("composer.addRecipient")
        : t("composer.sendReply");
  return (
    <div ref={root} className="relative flex items-center">
      {own && (
        <Tooltip content={busy ? t("composer.waitUploads") : finishText} shortcut="mod shift enter">
          <Button
            data-send-finish=""
            variant="secondary"
            size="sm"
            disabled={disabled && phase === "idle"}
            onClick={() => onSend(own)}
            className="rounded-e-none border-e-0 shadow-none active:scale-[0.97]"
          >
            <PhaseLabel label={finishText} phase={ownPhase} />
          </Button>
        </Tooltip>
      )}
      {/* Measures the segment while it is in the menu, so it comes back once there is room. */}
      {wanted && (
        <span ref={ghost} aria-hidden className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "pointer-events-none invisible absolute end-0 top-0 rounded-e-none border-e-0")}>
          {finishText}
        </span>
      )}
      <Tooltip content={<span data-ph-mask>{hint}</span>} shortcut="mod enter">
        <Button
          variant="primary"
          size="sm"
          disabled={disabled && phase === "idle"}
          onClick={() => onSend()}
          className={cn(own && "rounded-s-none", menu && "rounded-e-none", "active:scale-[0.97]")}
        >
          <PhaseLabel label={label} phase={ownPhase === "idle" ? phase : "idle"} />
        </Button>
      </Tooltip>
      {menu && (
        <M.Root>
          {/* Choosing what goes along works before the draft can be sent. */}
          <Tooltip content={includes ? t("side.optionsHint") : undefined}>
            <M.Trigger asChild disabled={disabled && !includes && !onShare}>
              <Button
                variant="primary"
                size="sm"
                square
                aria-label={includes ? t("side.options") : t("composer.andStatus", { label })}
                className="rounded-s-none border-s border-white/15 dark:border-black/15"
                icon={<ChevronDown className="size-3.5" />}
              />
            </M.Trigger>
          </Tooltip>
          <M.Portal>
            <M.Content side="top" align="end" sideOffset={6} className={cn(floatingPanel, includes ? "w-[300px]" : "min-w-[230px]", "p-1")}>
              {onSchedule && <M.Item disabled={disabled} onSelect={onSchedule} className="flex h-8 cursor-default items-center rounded-md px-2 text-[12.5px] outline-none data-[highlighted]:bg-hover">{t("composer.sendLater")}</M.Item>}
              {onShare && <M.Item onSelect={onShare} className="flex h-8 cursor-default items-center rounded-md px-2 text-[12.5px] outline-none data-[highlighted]:bg-hover">{t("composer.saveShared")}</M.Item>}
              {includes && <SideIncludeItems inc={include} />}
              {includes && options.length > 0 && <M.Separator className="-mx-1 my-1 h-px bg-line" />}
              {options.length > 0 && <div className="label-caps px-2 pb-1 pt-1.5">{t("composer.andStatus", { label })}</div>}
              {options.map((s) => (
                <M.Item key={s} disabled={disabled} onSelect={() => onSend(s)} className="flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-[12.5px] outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-hover">
                  <StatusIcon status={s} />
                  <span className="flex-1 whitespace-nowrap">{t("composer.andMark", { label, status: status(s) })}</span>
                  {s === finish && <Kbd className="ms-3 shrink-0">mod shift enter</Kbd>}
                </M.Item>
              ))}
            </M.Content>
          </M.Portal>
        </M.Root>
      )}
    </div>
  );
}

/** A button's label; it keeps the width while the spinner and check swap in. */
function PhaseLabel({ label, phase }: { label: string; phase: Phase }) {
  const { t } = useTranslation("inbox");
  return (
    <span className="relative inline-grid place-items-center">
      <span className={cn("col-start-1 row-start-1 transition-opacity", phase !== "idle" && "opacity-0")}>{label}</span>
      <span className="col-start-1 row-start-1 flex">
        <Morph k={phase}>
          {phase === "sending" ? (
            <Loader2 className="size-3.5 animate-spin" aria-label={t("composer.sending")} />
          ) : phase === "sent" ? (
            <Check className="size-3.5" strokeWidth={2.5} aria-label={t("composer.sent")} />
          ) : null}
        </Morph>
      </span>
    </span>
  );
}

/**
 * Whether the finish segment fits on the editor's toolbar row (finishFits). The room is the row
 * without everything on it but the formatting buttons; the segment's width comes from its
 * invisible copy.
 */
function useFinishFits(root: React.RefObject<HTMLDivElement | null>, ghost: React.RefObject<HTMLSpanElement | null>, wanted: boolean): boolean {
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const el = root.current;
    const end = el?.parentElement;
    const row = end?.parentElement;
    if (!wanted || !el || !end || !row || typeof ResizeObserver === "undefined") return;
    const px = (v: string) => parseFloat(v) || 0;
    const measure = () => {
      const button = ghost.current?.getBoundingClientRect().width;
      if (!button || !row.clientWidth) return;
      const rs = getComputedStyle(row);
      let room = row.clientWidth - px(rs.paddingLeft) - px(rs.paddingRight) - px(rs.columnGap) * (row.children.length - 1);
      for (const c of row.children) {
        if (c.hasAttribute("data-formatting")) continue;
        const cs = getComputedStyle(c);
        // The end slot's auto margin is room too: only what it holds is taken.
        room -= c.getBoundingClientRect().width + (c === end ? 0 : px(cs.marginLeft) + px(cs.marginRight));
      }
      setFits(finishFits(room, button, !!el.querySelector("[data-send-finish]")));
    };
    measure();
    const ro = new ResizeObserver(() => flushSync(measure));
    for (const n of [row, end, el, ghost.current]) if (n) ro.observe(n);
    return () => ro.disconnect();
  }, [root, ghost, wanted]);
  return fits;
}
