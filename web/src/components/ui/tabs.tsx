import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { Tabs as T } from "radix-ui";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { cn } from "@/lib/cn";

const spring = { type: "spring", stiffness: 520, damping: 42, mass: 0.7 } as const;
const TabsCtx = createContext<{ value?: string; id: string }>({ id: "" });

/** Radix tabs that know the active value, so the indicator can slide between triggers. */
export function Tabs({ value, defaultValue, onValueChange, ...rest }: ComponentProps<typeof T.Root>) {
  const id = useId();
  const [inner, setInner] = useState(defaultValue);
  const current = value ?? inner;
  return (
    <TabsCtx.Provider value={{ value: current, id }}>
      <LayoutGroup id={id}>
        <T.Root
          value={current}
          onValueChange={(v) => {
            setInner(v);
            onValueChange?.(v);
          }}
          {...rest}
        />
      </LayoutGroup>
    </TabsCtx.Provider>
  );
}
export const TabsContent = T.Content;

export function TabsList({ children, className }: { children: ReactNode; className?: string }) {
  return <T.List className={cn("flex shrink-0 items-center gap-1 border-b border-line px-3", className)}>{children}</T.List>;
}

export function TabsTrigger({ value, children, icon, count }: { value: string; children: ReactNode; icon?: ReactNode; count?: number }) {
  const ctx = useContext(TabsCtx);
  const reduce = useReducedMotion();
  const active = ctx.value === value;
  return (
    <T.Trigger
      value={value}
      className="group relative inline-flex h-10 items-center gap-1.5 px-2 text-[12.5px] text-fg-3 outline-none transition-colors hover:text-fg data-[state=active]:font-medium data-[state=active]:text-fg [&_svg]:size-3.5"
    >
      {icon}
      {children}
      {count !== undefined && <span className="mono text-[11px] text-fg-4">{count}</span>}
      {active && (
        <motion.span
          layoutId={reduce ? undefined : "tab-indicator"}
          transition={spring}
          className="absolute inset-x-1.5 -bottom-px h-[1.5px] rounded-full bg-fg"
        />
      )}
    </T.Trigger>
  );
}

/** How far in a side of a Segmented track fades while more choices are past it, in pixels. */
const FADE = 36;

/** Compact segmented toggle (Reply / Note, ranges). */
export function Segmented<V extends string>({
  value,
  onChange,
  options,
  className,
  size = "sm",
  "aria-label": ariaLabel,
}: {
  value: V;
  onChange: (v: V) => void;
  options: { value: V; label: ReactNode; icon?: ReactNode }[];
  className?: string;
  size?: "xs" | "sm";
  "aria-label"?: string;
}) {
  const id = useId();
  const reduce = useReducedMotion();
  // When the choices run wider than the room (New ticket on a phone), the track scrolls sideways.
  // The hidden side fades and shows a chevron, so it's plain there's more to scroll to.
  const track = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  // Only then does it scroll, which clips: choices that fit keep their whole focus ring.
  const scrolls = more.left || more.right;
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const measure = () => {
      const hidden = el.scrollWidth - el.clientWidth;
      // Right to left, scrollLeft counts down from 0 at the right edge.
      const at = getComputedStyle(el).direction === "rtl" ? hidden + el.scrollLeft : el.scrollLeft;
      const left = at > 1;
      const right = at < hidden - 1;
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    for (const box of [el, ...el.children]) ro?.observe(box);
    return () => {
      el.removeEventListener("scroll", measure);
      ro?.disconnect();
    };
  }, [options.length]);
  // The chosen one is always in sight. Only the track moves, never the page around it.
  useLayoutEffect(() => {
    const el = track.current;
    const on = el?.querySelector('[aria-checked="true"]');
    if (!el || !on) return;
    const box = el.getBoundingClientRect();
    const chosen = on.getBoundingClientRect();
    if (chosen.left < box.left) el.scrollLeft += chosen.left - box.left - FADE;
    else if (chosen.right > box.right) el.scrollLeft += chosen.right - box.right + FADE;
  }, [value, scrolls]);
  const fade = scrolls
    ? `linear-gradient(to right, ${more.left ? `transparent, #000 ${FADE}px` : "#000"}, ${more.right ? `#000 calc(100% - ${FADE}px), transparent` : "#000"})`
    : undefined;
  const nudge = (dir: 1 | -1) => track.current?.scrollBy({ left: dir * track.current.clientWidth * 0.7, behavior: reduce ? "auto" : "smooth" });
  const chevron = "absolute top-1/2 z-10 flex size-6 -translate-y-1/2 items-center justify-center rounded-full border border-line bg-surface text-fg-3 shadow-xs [&_svg]:size-3.5";
  return (
    <div className={cn("relative inline-flex max-w-full", className)}>
      {/* Dark mode tints the track with white so it shows on any surface: dialogs and popovers sit on
          --raised, which is the same grey as --hover. */}
      <div
        ref={track}
        role="radiogroup"
        aria-label={ariaLabel}
        style={fade ? { maskImage: fade, WebkitMaskImage: fade } : undefined}
        className={cn(
          "flex min-w-0 grow items-center rounded-md bg-hover p-0.5 [scrollbar-width:none] dark:bg-white/[0.07] dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/0.05)] [&::-webkit-scrollbar]:hidden",
          scrolls && "overflow-x-auto",
        )}
      >
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              "relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md font-medium text-fg-3 transition-colors duration-100 hover:text-fg [&_svg]:size-3.5",
              size === "xs" ? "h-6 px-2 text-xs" : "h-[26px] px-2.5 text-[12.5px]",
              value === o.value && "text-fg",
            )}
          >
            {value === o.value && (
              <motion.span
                layoutId={reduce ? undefined : `seg-${id}`}
                transition={spring}
                className="absolute inset-0 rounded-md bg-surface shadow-[0_0_0_1px_var(--line),0_1px_2px_rgb(0_0_0/0.06)] dark:bg-white/[0.11] dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_1px_2px_rgb(0_0_0/0.3)]"
              />
            )}
            <span className="relative inline-flex items-center gap-1.5">
              {o.icon}
              {o.label}
            </span>
          </button>
        ))}
      </div>
      {more.left && (
        <button type="button" tabIndex={-1} aria-hidden onClick={() => nudge(-1)} className={cn(chevron, "left-0.5")}>
          <ChevronLeft />
        </button>
      )}
      {more.right && (
        <button type="button" tabIndex={-1} aria-hidden onClick={() => nudge(1)} className={cn(chevron, "right-0.5")}>
          <ChevronRight />
        </button>
      )}
    </div>
  );
}
