import { useTranslation } from "react-i18next";
import { useRealtime } from "@/lib/realtime/store";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";

const states = {
  idle: { tone: "bg-fg-4", pulse: false },
  connecting: { tone: "bg-fg-4", pulse: true },
  live: { tone: "bg-ok", pulse: false },
  reconnecting: { tone: "bg-warn", pulse: true },
  offline: { tone: "bg-danger", pulse: true },
} as const;

export function ConnectionIndicator({ className }: { className?: string }) {
  const status = useRealtime((s) => s.status);
  const { t } = useTranslation("shell");
  const label = t(`connection.${status}`);
  const c = states[status];
  return (
    <Tooltip content={label} side="bottom">
      <span
        role="status"
        aria-label={label}
        className={cn("inline-flex size-6 items-center justify-center rounded-md hover:bg-chrome-hover", className)}
      >
        <span className="relative flex size-1.5">
          {c.pulse && <span className={cn("absolute inset-0 animate-ping rounded-full opacity-60", c.tone)} />}
          <span className={cn("relative size-1.5 rounded-full", c.tone)} />
        </span>
      </span>
    </Tooltip>
  );
}
