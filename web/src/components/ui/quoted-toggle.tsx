import { MoreHorizontal } from "lucide-react";

/**
 * Shows or hides the earlier mail quoted under a message. It says what it does beside the
 * dots, and is a full 24px target with an outline, so it reads as a button and not as part
 * of the message.
 */
export function QuotedToggle({ open, label, onToggle }: { open: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="mt-2 inline-flex h-6 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2 text-[12px] font-medium text-fg-3 outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--focus)] aria-expanded:bg-hover aria-expanded:text-fg-2"
    >
      <MoreHorizontal aria-hidden className="size-3.5 shrink-0" />
      {label}
    </button>
  );
}
