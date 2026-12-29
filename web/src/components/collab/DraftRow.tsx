import { MessageSquareText, PencilLine } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MailMessage } from "@/lib/api/types";
import { fullDate, relLong } from "@/lib/format";
import { AIDraftFeedbackDialog } from "./AIDraftFeedback";

/** A conversation draft; an AI draft can be taken into an open composer, and given feedback before anyone sends it. */
export function DraftRow({ m, composing, onOpen }: { m: MailMessage; composing: boolean; onOpen: () => void }) {
  const { t } = useTranslation("collab");
  const [feedback, setFeedback] = useState(false);
  const to = [...m.to, ...m.cc].map((a) => a.name || a.email).join(", ");
  const row = (
    <button
      type="button"
      onClick={onOpen}
      className="group flex w-full items-center gap-3 rounded-lg border border-dashed border-line-strong bg-surface px-3.5 py-2.5 text-start outline-none transition-colors hover:bg-sunken focus-visible:shadow-[0_0_0_2px_var(--focus)]"
    >
      <span className="inline-block max-w-[42%] truncate rounded-sm bg-tone-red-soft px-1.5 text-[12px] font-medium leading-5 text-tone-red">
        {m.drafted_by_ai ? t("thread.aiDraftBy", { name: m.drafted_by_ai }) : m.sent_by ? t("thread.draftBy", { name: m.sent_by.name }) : t("composer.draft")}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] text-fg-2" dir="auto" data-ph-mask>
          {to ? t("thread.draftTo", { who: to }) : t("thread.draftNoRecipients")}
        </span>
        <span className="block truncate text-xs text-fg-4" dir="auto" data-ph-mask>
          {m.snippet || m.subject}
        </span>
      </span>
      {m.draft_saved_at && <time className="hidden shrink-0 text-[12px] text-fg-4 sm:inline" dateTime={m.draft_saved_at} title={fullDate(m.draft_saved_at)}>{relLong(m.draft_saved_at)}</time>}
      <span className="flex shrink-0 items-center gap-1 text-[12px] text-fg-3 group-hover:text-fg">
        <PencilLine className="size-3.5" />
        {m.drafted_by_ai && composing ? t("thread.useDraft") : t("composer.editDraft")}
      </span>
    </button>
  );
  const d = m.ai_draft;
  if (!d) return row;
  // Beside the row, not inside it: a button can't hold another button.
  return (
    <div className="flex flex-col gap-1">
      {row}
      <div className="flex items-center justify-end gap-1.5 text-[12px]">
        {/* A person saved over it, so the tag reads "Draft": still say which AI wrote it. */}
        {!m.drafted_by_ai && <span className="truncate text-fg-4">{t("aiFeedback.from", { name: d.client })}</span>}
        <button
          type="button"
          onClick={() => setFeedback(true)}
          className="inline-flex shrink-0 items-center gap-1 rounded-sm px-1 text-fg-3 outline-none hover:bg-hover hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--focus)]"
        >
          <MessageSquareText className="size-3" />
          {d.has_feedback ? t("aiFeedback.edit") : t("aiFeedback.give")}
        </button>
      </div>
      <AIDraftFeedbackDialog draft={d} threadId={m.thread_id} open={feedback} onOpenChange={setFeedback} />
    </div>
  );
}
