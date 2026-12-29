// An http ticket panel's icon (TicketPanel.icon): a button showing the panel's mark, which
// opens a popover with two tabs (an emoji, an icon of the list) and Default, the globe. The
// emoji grid and its search are the wiki's, as the view icon picker uses them.

import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Popover } from "@/components/ui/popover";
import { SearchInput } from "@/components/ui/input";
import { Segmented } from "@/components/ui/tabs";
import { PanelMark } from "@/components/tickets/detail/TicketPanels";
import { isOneEmoji } from "@/components/tickets/ViewIcon";
import { PANEL_ICON_PREFIX, searchPanelIcons } from "@/components/tickets/detail/panelIcons";
import { EMOJI, searchEmoji } from "@/components/wiki/emoji";
import { cn } from "@/lib/cn";

type Tab = "emoji" | "icon";

const cell =
  "flex size-8 items-center justify-center rounded-md text-fg-2 outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:bg-hover focus-visible:shadow-[0_0_0_2px_var(--focus)] [&_svg]:size-4";

export function PanelIconField({ value, onChange, name }: { value: string; onChange: (icon: string) => void; name: string }) {
  const { t } = useTranslation("settingsDev");
  const { t: tw } = useTranslation("wiki");
  const [open, setOpen] = useState(false);
  const kindOf = (v: string): Tab => (v && !v.startsWith(PANEL_ICON_PREFIX) ? "emoji" : "icon");
  const [tab, setTab] = useState<Tab>(kindOf(value));
  const [q, setQ] = useState("");
  const switchTab = (k: Tab) => {
    setTab(k);
    setQ("");
  };
  const pick = (icon: string) => {
    onChange(icon);
    setOpen(false);
  };

  const typed = q.trim();
  const found = tab === "emoji" && typed ? searchEmoji(typed) : null;
  // Free input: an emoji that is not in the grid is offered as typed.
  const extra = tab === "emoji" && typed && isOneEmoji(typed) && !found?.includes(typed) ? typed : null;
  const icons = searchPanelIcons(tab === "icon" ? q : "");
  const emojiCell = (e: string) => (
    <button key={e} type="button" aria-label={e} aria-pressed={value === e} onClick={() => pick(e)} className={cn(cell, "text-[18px] leading-none", value === e && "bg-active")}>
      {e}
    </button>
  );

  return (
    <div className="flex flex-col gap-1.5">
      <span id="panel-icon-label" className="text-[12.5px] font-medium text-fg-2">
        {t("panels.icon.label")}
      </span>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (o) switchTab(kindOf(value));
        }}
        className="w-[324px] p-0"
        trigger={
          <button
            type="button"
            aria-labelledby="panel-icon-label panel-icon-current"
            className="flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-line bg-surface pl-2 pr-2 text-left outline-none transition-colors hover:bg-hover focus-visible:shadow-[0_0_0_2px_var(--focus)]"
          >
            <span id="panel-icon-current" className="flex min-w-0 flex-1 items-center gap-2 text-[12.5px] text-fg-2">
              <PanelMark panel={{ kind: "http", name, icon: value }} />
              <span className="truncate">{name.trim() || t("panels.namePlaceholder")}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1 text-[12px] text-fg-3">
              {t("panels.icon.change")}
              <ChevronDown className="size-3.5" />
            </span>
          </button>
        }
      >
        <div className="flex items-center justify-between gap-2 px-2 pt-2">
          <Segmented
            size="xs"
            value={tab}
            onChange={switchTab}
            options={[
              { value: "emoji", label: t("panels.icon.tabs.emoji") },
              { value: "icon", label: t("panels.icon.tabs.icon") },
            ]}
          />
          <Button variant="ghost" size="xs" aria-pressed={!value} onClick={() => pick("")} disabled={!value}>
            {t("panels.icon.default")}
          </Button>
        </div>
        <div className="p-2">
          <SearchInput
            key={tab}
            autoFocus
            value={q}
            onChange={setQ}
            placeholder={tab === "emoji" ? t("panels.icon.searchEmoji") : t("panels.icon.searchIcon")}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const first = tab === "emoji" ? (extra ?? found?.[0]) : icons[0] && PANEL_ICON_PREFIX + icons[0].name;
              if (first) {
                e.preventDefault();
                pick(first);
              }
            }}
          />
          <div className="mt-2 max-h-[220px] overflow-y-auto" role="listbox" aria-label={t(`panels.icon.tabs.${tab}`)}>
            {tab === "emoji" ? (
              found || extra ? (
                found?.length || extra ? (
                  <div className="grid grid-cols-8 gap-0.5">
                    {extra && emojiCell(extra)}
                    {found?.map(emojiCell)}
                  </div>
                ) : (
                  <p className="px-2 py-6 text-center text-[12.5px] text-fg-3">{t("panels.icon.noMatch")}</p>
                )
              ) : (
                EMOJI.map((g) => (
                  <div key={g.id} className="mb-2 last:mb-0">
                    <div className="label-caps px-1 pb-1 pt-0.5">{tw(`icon.groups.${g.id}`)}</div>
                    <div className="grid grid-cols-8 gap-0.5">{g.emoji.map(([e]) => emojiCell(e))}</div>
                  </div>
                ))
              )
            ) : icons.length ? (
              <div className="grid grid-cols-8 gap-0.5">
                {icons.map((d) => {
                  const on = value === PANEL_ICON_PREFIX + d.name;
                  return (
                    <button
                      key={d.name}
                      type="button"
                      aria-label={d.name.replace(/-\d+$/, "").replace(/-/g, " ")}
                      data-icon={d.name}
                      aria-pressed={on}
                      onClick={() => pick(PANEL_ICON_PREFIX + d.name)}
                      className={cn(cell, on && "bg-active text-fg")}
                    >
                      <d.icon aria-hidden />
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="px-2 py-6 text-center text-[12.5px] text-fg-3">{t("panels.icon.noMatch")}</p>
            )}
          </div>
        </div>
      </Popover>
      <p className="text-[12px] text-fg-3">{t("panels.icon.hint")}</p>
    </div>
  );
}
