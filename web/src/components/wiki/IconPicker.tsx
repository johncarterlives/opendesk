// The emoji a wiki page, or a sidebar row or section, wears beside its name. A popover
// with search: the common emoji at once, then every emoji Unicode lists once its chunk is
// here. Typing narrows the grid, an emoji pasted or typed in the field is offered first,
// Enter takes the first match, Escape or a click away closes it.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Flag, Hand, Lightbulb, PawPrint, Plane, Shapes, Smile, Star, Trophy, Utensils, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Popover } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { isOneEmoji } from "@/components/tickets/ViewIcon";
import { cn } from "@/lib/cn";
import { EMOJI, searchEmoji, type Searchable } from "./emoji";
import { loadEmoji, loadedEmoji, type UnicodeGroup } from "./unicodeEmoji";

const COMMON = { id: "common", emoji: EMOJI.flatMap((g) => g.emoji) };
// A group's tab wears a gray line icon, so the row reads as navigation, never as more emoji.
const MARK: Record<string, LucideIcon> = { common: Star, smileys: Smile, people: Hand, nature: PawPrint, food: Utensils, travel: Plane, activities: Trophy, objects: Lightbulb, symbols: Shapes, flags: Flag };
const coarse = () => !!window.matchMedia?.("(pointer: coarse)").matches;
const bare = (e: string) => e.replace(/\uFE0F/g, "");

/** Unicode's emoji while the picker is open: null until they are here, or if they can't be. */
function useUnicodeEmoji(open: boolean) {
  const [all, setAll] = useState(loadedEmoji);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || all) return;
    let live = true;
    setFailed(false);
    loadEmoji().then(
      (g) => live && setAll(g),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [open, all]);
  return { all, loading: open && !all && !failed };
}

export function IconPicker({ value, onChange, trigger, open, onOpenChange }: { value: string; onChange: (icon: string) => void; trigger: ReactNode; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t } = useTranslation("wiki");
  const [q, setQ] = useState("");
  const { all, loading } = useUnicodeEmoji(open);
  const groups: (Searchable[number] & { id: string })[] = useMemo(() => [COMMON, ...(all ?? [])], [all]);
  const names = useMemo(() => new Map((all ?? []).flatMap((g: UnicodeGroup) => g.emoji.map(([e, , name]) => [e.replace(/️/g, ""), name] as const))), [all]);
  const scroller = useRef<HTMLDivElement>(null);
  // The group in view, underlined in the tab row as the list scrolls.
  const [current, setCurrent] = useState("common");
  const groupName = (id: string) => (id === "common" ? t("icon.common") : t(`icon.groups.${id as UnicodeGroup["id"]}`));

  const typed = q.trim();
  // An emoji pasted or typed in the field, offered ahead of what its words find.
  const pasted = typed && isOneEmoji(typed) ? typed : null;
  const found = typed ? [...(pasted ? [pasted] : []), ...searchEmoji(typed, groups).filter((e) => !pasted || bare(e) !== bare(pasted))] : null;

  const pick = (e: string) => {
    onChange(e);
    onOpenChange(false);
    setQ("");
  };
  const cell = (e: string) => {
    const name = names.get(e.replace(/️/g, ""));
    return (
      <button
        key={e}
        type="button"
        onClick={() => pick(e)}
        aria-label={name ?? e}
        title={name}
        aria-pressed={e === value}
        className={cn(
          "flex aspect-square w-full items-center justify-center rounded-md text-[18px] leading-none transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none [@media(pointer:coarse)]:text-[24px]",
          e === value && "bg-active",
        )}
      >
        {e}
      </button>
    );
  };
  const grid = "grid grid-cols-8 gap-0.5 [@media(pointer:coarse)]:grid-cols-7";
  const jump = (id: string) => {
    // The list is the heading's offset parent (relative), so its offset is the scroll.
    const head = scroller.current?.querySelector<HTMLElement>(`[data-emoji-group="${id}"]`);
    if (head) scroller.current!.scrollTop = head.offsetTop;
    setCurrent(id);
  };
  const track = () => {
    const el = scroller.current;
    if (!el) return;
    let id = "common";
    for (const head of el.querySelectorAll<HTMLElement>("[data-emoji-group]")) {
      if (head.offsetTop <= el.scrollTop + 8) id = head.dataset.emojiGroup!;
    }
    setCurrent(id);
  };

  return (
    <Popover open={open} onOpenChange={(o) => (onOpenChange(o), o || setQ(""))} trigger={trigger} className="flex w-[320px] max-w-[calc(100vw-16px)] flex-col p-0 [@media(pointer:coarse)]:w-[360px]">
      <div className="flex items-center gap-1.5 border-b border-line p-2">
        <SearchInput
          autoFocus={!coarse()}
          value={q}
          onChange={setQ}
          placeholder={t("icon.search")}
          className="flex-1"
          onKeyDown={(e) => {
            if (e.key === "Enter" && found?.[0]) {
              e.preventDefault();
              pick(found[0]);
            }
          }}
        />
        {value && (
          <Button variant="ghost" size="sm" onClick={() => pick("")}>
            {t("icon.remove")}
          </Button>
        )}
      </div>
      {!found && all && (
        <div className="flex overflow-x-auto border-b border-line px-1" role="tablist" aria-label={t("icon.jump")}>
          {groups.map((g) => {
            const Icon = MARK[g.id] ?? Shapes;
            const on = g.id === current;
            return (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => jump(g.id)}
                aria-label={groupName(g.id)}
                title={groupName(g.id)}
                className={cn(
                  "-mb-px flex h-8 min-w-7 flex-1 shrink-0 items-center justify-center border-b-2 border-transparent text-fg-3 transition-colors hover:text-fg focus-visible:text-fg focus-visible:outline-none [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-9",
                  on && "border-fg text-fg",
                )}
              >
                <Icon className="size-4 [@media(pointer:coarse)]:size-5" strokeWidth={1.75} aria-hidden />
              </button>
            );
          })}
        </div>
      )}
      <div ref={scroller} onScroll={found ? undefined : track} className="relative max-h-[min(300px,45dvh)] overflow-y-auto overscroll-contain p-2" role="listbox" aria-label={t("icon.label")}>
        {found ? (
          found.length ? (
            <div className={grid}>{found.map(cell)}</div>
          ) : (
            <p className="px-2 py-6 text-center text-[12.5px] text-fg-3">{loading ? t("icon.loading") : t("icon.none")}</p>
          )
        ) : (
          groups.map((g) => (
            <div key={g.id} className="mb-2 last:mb-0">
              <div data-emoji-group={g.id} className="label-caps px-1 pb-1 pt-0.5">
                {groupName(g.id)}
              </div>
              <div className={grid}>{g.emoji.map(([e]) => cell(e))}</div>
            </div>
          ))
        )}
        {loading && !found && (
          <p aria-live="polite" className="px-1 pt-2 text-[12px] text-fg-3">
            {t("icon.loading")}
          </p>
        )}
      </div>
    </Popover>
  );
}
