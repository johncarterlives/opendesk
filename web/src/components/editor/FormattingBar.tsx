// The editor toolbar's formatting buttons on one line: as many as the row has room for, the
// rest behind one button at the end, so nothing is squeezed or pushed out and a button only
// goes away when there is no room for it. The button lights up when something behind it is on.

import { Ellipsis, Type } from "lucide-react";
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { Popover } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";

/** One button's width (size-7) and the space between two (gap-0.5). */
export const BUTTON = 28;
const GAP = 2;
/** A divider with its margins. */
const DIVIDER = 9;

export type FormattingItem = {
  id: string;
  /** On where the cursor is. */
  active?: boolean;
  /** Starts a group: a divider goes before it, unless it is first. */
  group?: boolean;
  button: ReactNode;
};

/** How many of the items fit in `room` pixels, leaving space for the button holding the others. */
export function fitting(items: readonly Pick<FormattingItem, "group">[], room: number): number {
  let used = 0;
  let withMore = 0;
  for (const [i, item] of items.entries()) {
    used += (i ? GAP : 0) + (i && item.group ? DIVIDER + GAP : 0) + BUTTON;
    if (used + GAP + BUTTON <= room) withMore = i + 1;
  }
  return used <= room ? items.length : withMore;
}

const divider = <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-line" />;

function Row({ items }: { items: FormattingItem[] }) {
  return items.map((item, i) => (
    <Fragment key={item.id}>
      {i > 0 && item.group && divider}
      {item.button}
    </Fragment>
  ));
}

export function FormattingBar({ items }: { items: FormattingItem[] }) {
  const { t } = useTranslation("ui");
  const slot = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(items.length);
  const latest = useRef(items);
  latest.current = items;
  const measure = useRef(() => {
    const room = slot.current?.clientWidth;
    return room ? fitting(latest.current, room) : latest.current.length;
  });
  useLayoutEffect(() => setShown(measure.current()), [items.length]);
  useLayoutEffect(() => {
    if (!slot.current || typeof ResizeObserver === "undefined") return;
    // Applied before the browser paints, so a resize never shows a row that does not fit.
    const ro = new ResizeObserver(() => flushSync(() => setShown(measure.current())));
    ro.observe(slot.current);
    return () => ro.disconnect();
  }, []);
  const rest = items.slice(shown);
  const on = rest.some((i) => i.active);
  return (
    <div ref={slot} data-formatting="" className="flex min-w-7 flex-1 items-center gap-0.5">
      <Row items={items.slice(0, shown)} />
      {rest.length > 0 && (
        <Popover
          side="top"
          className="p-1"
          trigger={
            <Tooltip content={t("formatting")}>
              <button
                type="button"
                aria-label={t("formatting")}
                onMouseDown={(e) => e.preventDefault()}
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-md text-fg-3 transition-colors hover:bg-hover hover:text-fg data-[state=open]:bg-hover data-[state=open]:text-fg [&_svg]:size-[15px]",
                  on && "bg-hover text-fg",
                )}
              >
                {shown ? <Ellipsis /> : <Type />}
              </button>
            </Tooltip>
          }
        >
          <div className="flex items-center gap-0.5">
            <Row items={rest} />
          </div>
        </Popover>
      )}
    </div>
  );
}
