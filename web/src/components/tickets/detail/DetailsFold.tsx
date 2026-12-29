// The title of a section of a ticket's details column: a click folds and unfolds it, the
// member's choice on every device (lib/ticketDetails.ts). Folded, it keeps a short summary
// beside the title, so the column still reads at a glance.

import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export function FoldTitle({
  title,
  open,
  onToggle,
  summary,
  controls,
  className,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  /** Shown beside the title while the section is folded. */
  summary?: ReactNode;
  /** Buttons on the right (add, new), shown while the section is open. */
  controls?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 items-center justify-between gap-2", className)}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="group/fold -mx-1 -my-0.5 flex min-w-0 flex-1 items-center gap-1 rounded-sm px-1 py-0.5 text-start outline-none focus-visible:shadow-[0_0_0_2px_var(--focus)]"
      >
        <ChevronRight
          aria-hidden
          className={cn("size-3 shrink-0 text-fg-4 transition-transform duration-150 group-hover/fold:text-fg-3 motion-reduce:transition-none", open && "rotate-90")}
        />
        <h3 className="label-caps shrink-0">{title}</h3>
        {!open && summary != null && summary !== "" && <span className="ms-1 min-w-0 truncate text-[11.5px] text-fg-4">{summary}</span>}
      </button>
      {open && controls}
    </div>
  );
}
