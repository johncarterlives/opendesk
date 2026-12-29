// A To / Cc / Bcc row: validated address chips, paste a whole list, and suggestions
// from the conversation's people, the people your accounts have sent mail to and the
// workspace's contacts. A chip turns back into text to fix it (click, Enter or F2, or
// Backspace in the empty field for the last one), and a suggestion from Sent can be removed
// from your suggestions. The suggestion list closes on Escape and when the field loses focus.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Direction } from "radix-ui";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api/endpoints";
import type { MailAddress } from "@/lib/api/types";
import { normEmail, parseAddressList } from "@/lib/collab/recipients";
import { cn } from "@/lib/cn";
import { useDebounced } from "@/components/contacts/hooks";
import { Avatar } from "@/components/ui/avatar";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { qk } from "@/lib/queries";

/** A suggestion; `sent`: from the accounts' Sent, so it can be removed from suggestions. */
type Option = MailAddress & { sent?: boolean };

export function RecipientField({
  label,
  values,
  onChange,
  suggestions = [],
  autoFocus,
  end,
  onSubmit,
  onInvalid,
}: {
  label: string;
  values: string[];
  onChange: (v: string[]) => void;
  /** People to offer first (the conversation's participants). */
  suggestions?: MailAddress[];
  autoFocus?: boolean;
  end?: ReactNode;
  onSubmit?: () => void;
  /** Told what stands in the field that is not an address, and null once nothing does: Send waits for it. */
  onInvalid?: (value: string | null) => void;
}) {
  const { t } = useTranslation("collab");
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  // What was typed that is not an address.
  const [wrong, setWrong] = useState<string | null>(null);
  // The chip being fixed (by its address, as others can go meanwhile), back to text in its place.
  const [edit, setEdit] = useState<{ email: string; text: string; wrong?: string } | null>(null);
  // Removed from suggestions here, before the list refetches without them.
  const [hiddenNow, setHiddenNow] = useState<ReadonlySet<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  const editRef = useRef<HTMLInputElement>(null);
  // Set when Escape or Enter already settled the edit, so the blur that moving focus causes does not save it again.
  const settled = useRef(false);
  const chipsRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const term = useDebounced(text.trim(), 200);
  // People the accounts you see have written to, contact or not (contracts/collab.md "Recipient suggestions").
  const sentTo = useQuery({
    queryKey: qk.of("collab", "recipient-suggest", term),
    queryFn: () => api.collab.recipients({ q: term, limit: 6 }),
    enabled: open && term.length > 1,
    staleTime: 30_000,
  });
  const contacts = useQuery({
    queryKey: qk.of("collab", "contact-suggest", term),
    queryFn: () => api.contacts.search({ q: term, limit: 6 }),
    enabled: open && term.length > 1,
    staleTime: 30_000,
  });

  const editing = edit ? values.indexOf(edit.email) : -1;
  const edited = editing < 0 ? null : edit;
  const editedEmail = edited?.email;
  useEffect(() => {
    if (!editedEmail) return;
    editRef.current?.focus();
    editRef.current?.select();
  }, [editedEmail]);

  const invalid = edited?.wrong ?? wrong;
  const error = invalid ? t("composer.invalid", { value: invalid }) : null;
  const callbacks = useRef({ onSubmit, onInvalid });
  callbacks.current = { onSubmit, onInvalid };
  useLayoutEffect(() => callbacks.current.onInvalid?.(invalid), [invalid]);
  useLayoutEffect(() => () => callbacks.current.onInvalid?.(null), []);
  // Send from the keyboard: the address just finished is in the mail before it goes.
  const finishAndSubmit = (finish: () => void) => {
    flushSync(finish);
    callbacks.current.onSubmit?.();
  };
  // Left and right follow the reading direction.
  const rtl = Direction.useDirection() === "rtl";
  const back = rtl ? "ArrowRight" : "ArrowLeft";
  const forward = rtl ? "ArrowLeft" : "ArrowRight";

  const taken = useMemo(() => new Set(values.map(normEmail)), [values]);
  const options = useMemo(() => {
    const q = text.trim().toLowerCase();
    const seen = new Set<string>();
    const out: Option[] = [];
    const add = (a: Option) => {
      const k = normEmail(a.email);
      if (!k || seen.has(k) || taken.has(k)) return;
      if (q && !a.email.toLowerCase().includes(q) && !a.name.toLowerCase().includes(q)) return;
      seen.add(k);
      out.push(a);
    };
    suggestions.forEach((a) => add(a));
    for (const r of sentTo.data?.data ?? []) if (!hiddenNow.has(normEmail(r.email))) add({ name: r.name, email: r.email, sent: true });
    for (const c of contacts.data?.data ?? []) if (c.email) add({ name: c.name, email: c.email });
    return q || suggestions.length ? out.slice(0, 8) : [];
  }, [text, suggestions, sentTo.data, contacts.data, taken, hiddenNow]);

  const commit = (raw = text) => {
    const { valid, invalid } = parseAddressList(raw);
    const fresh = valid.filter((e) => !taken.has(normEmail(e)));
    if (fresh.length) onChange([...values, ...fresh]);
    setText(invalid.join(" "));
    setWrong(invalid[0] ?? null);
  };
  const pick = (a: MailAddress) => {
    onChange([...values, a.email]);
    setText("");
    setWrong(null);
    setIndex(0);
    inputRef.current?.focus();
  };

  // Fixing a chip: its text replaces it in place; emptied, it goes; invalid, it stays open.
  const startEdit = (email: string) => {
    // One at a time: an address still being fixed is finished first.
    if (edited) return editRef.current?.focus();
    settled.current = false;
    setEdit({ email, text: email });
    setOpen(false);
  };
  const commitEdit = () => {
    if (!edited) return true;
    const raw = edited.text.trim();
    if (raw !== edited.email) {
      const { valid, invalid } = parseAddressList(raw);
      if (invalid.length) {
        setEdit({ ...edited, wrong: invalid[0] });
        return false;
      }
      const rest = values.filter((v) => v !== edited.email);
      const others = new Set(rest.map(normEmail));
      const fresh = valid.filter((e) => !others.has(normEmail(e)));
      onChange([...rest.slice(0, editing), ...fresh, ...rest.slice(editing)]);
    }
    settled.current = true;
    setEdit(null);
    return true;
  };
  const cancelEdit = () => {
    settled.current = true;
    setEdit(null);
    inputRef.current?.focus();
  };

  // Chips are reached with the arrow keys from the field, not with Tab.
  const focusChip = (i: number) => {
    const list = Array.from(chipsRef.current?.querySelectorAll<HTMLButtonElement>("[data-chip]") ?? []);
    if (!list.length || i >= list.length) inputRef.current?.focus();
    else list[Math.max(0, i)].focus();
  };
  const chipKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      startEdit(values[i]);
    } else if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      onChange(values.filter((_, j) => j !== i));
      requestAnimationFrame(() => focusChip(e.key === "Backspace" ? i - 1 : i));
    } else if (e.key === back) {
      e.preventDefault();
      focusChip(i - 1);
    } else if (e.key === forward) {
      e.preventDefault();
      focusChip(i + 1);
    }
  };

  // Removing a suggestion from Sent is the person's own: nothing changes in the mail.
  const hide = (a: Option) => {
    const k = normEmail(a.email);
    const unmark = () =>
      setHiddenNow((s) => {
        const next = new Set(s);
        next.delete(k);
        return next;
      });
    const refresh = () => void qc.invalidateQueries({ queryKey: qk.of("collab", "recipient-suggest") });
    setHiddenNow((s) => new Set(s).add(k));
    setIndex((i) => Math.max(0, Math.min(i, options.length - 2)));
    api.collab.hideRecipient(a.email).then(
      () => {
        refresh();
        toast.undo(
          t("composer.suggestionHidden", { email: a.email }),
          () =>
            void api.collab.unhideRecipient(a.email).then(() => {
              unmark();
              refresh();
            }, toast.error),
          t("composer.undo"),
        );
      },
      (err: unknown) => {
        unmark();
        toast.error(err);
      },
    );
  };
  const showList = open && options.length > 0;

  return (
    <div className="relative border-b border-line-soft">
      <div
        className="flex min-h-8 items-center gap-2 px-3"
        // A click on the row's empty space types into it; its buttons (a chip, remove, Cc, Bcc) and a chip being fixed do their own thing.
        onClick={(e) => !(e.target as HTMLElement).closest("button, input") && inputRef.current?.focus()}
      >
        <span className="w-9 shrink-0 text-xs text-fg-3">{label}</span>
        <div ref={chipsRef} className="flex min-w-0 flex-1 flex-wrap items-center gap-1 py-1">
          {values.map((v, i) =>
            i === editing && edited ? (
              <input
                key={`edit-${v}`}
                ref={editRef}
                value={edited.text}
                aria-label={t("composer.editRecipient", { email: v })}
                aria-invalid={!!edited.wrong}
                onChange={(e) => {
                  setEdit({ email: v, text: e.target.value });
                }}
                onBlur={() => {
                  if (!settled.current) void commitEdit();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    cancelEdit();
                    return;
                  }
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    finishAndSubmit(() => void commitEdit());
                    return;
                  }
                  if (e.key === "Enter" || e.key === "Tab" || e.key === "," || e.key === ";") {
                    e.preventDefault();
                    if (commitEdit()) inputRef.current?.focus();
                  }
                }}
                // The text's width plus the padding, so the start of a long address is not cut off.
                style={{ width: `calc(${Math.max(edited.text.length, 12) + 1}ch + 0.75rem)` }}
                className="mono h-5 max-w-full rounded-sm bg-surface px-1.5 text-[11.5px] outline-none ring-1 ring-line-strong focus-visible:shadow-none"
                data-ph-mask
              />
            ) : (
              <span key={v} className="mono inline-flex h-5 items-center gap-1 rounded-sm bg-hover ps-1.5 pe-0.5 text-[11.5px] animate-pop-in motion-reduce:animate-none" data-ph-mask>
                <button
                  type="button"
                  data-chip
                  tabIndex={-1}
                  aria-label={t("composer.editRecipient", { email: v })}
                  onClick={(e) => {
                    e.stopPropagation();
                    startEdit(v);
                  }}
                  onKeyDown={(e) => chipKey(e, i)}
                  className="cursor-text rounded-xs"
                >
                  {v}
                </button>
                <button
                  type="button"
                  aria-label={t("composer.removeRecipient", { email: v })}
                  onClick={(e) => {
                    e.stopPropagation();
                    onChange(values.filter((x) => x !== v));
                  }}
                  className="flex size-4 items-center justify-center rounded-xs text-fg-4 hover:text-fg"
                >
                  <X className="size-3" />
                </button>
              </span>
            ),
          )}
          <input
            ref={inputRef}
            value={text}
            autoFocus={autoFocus}
            role="combobox"
            aria-expanded={showList}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-label={label}
            aria-invalid={!!wrong}
            onChange={(e) => {
              setText(e.target.value);
              setOpen(true);
              setIndex(0);
              setWrong(null);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => {
              setOpen(false);
              if (text.trim()) commit();
            }}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text");
              if (/[,;\n]/.test(pasted) || parseAddressList(pasted).valid.length > 1) {
                e.preventDefault();
                commit(`${text} ${pasted}`);
              }
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                finishAndSubmit(() => text.trim() && commit());
                return;
              }
              if (showList && e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => (i + 1) % options.length);
                return;
              }
              if (showList && e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => (i - 1 + options.length) % options.length);
                return;
              }
              if (showList && e.shiftKey && e.key === "Delete" && options[index]?.sent) {
                e.preventDefault();
                hide(options[index]);
                return;
              }
              if (e.key === "Escape" && showList) {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
                return;
              }
              if (e.key === back && values.length && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
                e.preventDefault();
                focusChip(values.length - 1);
                return;
              }
              if (e.key === "Enter" || e.key === "," || e.key === ";" || e.key === "Tab") {
                if (showList && (e.key === "Enter" || e.key === "Tab") && options[index] && !parseAddressList(text).valid.length) {
                  e.preventDefault();
                  pick(options[index]);
                  return;
                }
                if (text.trim()) {
                  e.preventDefault();
                  commit();
                }
              }
              // Backspace in the empty field fixes the last address rather than dropping it whole.
              if (e.key === "Backspace" && !text && values.length) {
                e.preventDefault();
                startEdit(values[values.length - 1]);
              }
            }}
            placeholder={values.length ? "" : "name@example.com"}
            className="h-6 min-w-[140px] flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-fg-4 focus-visible:shadow-none"
          />
        </div>
        {end}
      </div>
      {error && <p role="alert" className="px-3 pb-1.5 ps-[56px] text-[11.5px] text-danger-fg">{error}</p>}
      {showList && (
        <div
          id={listId}
          role="listbox"
          aria-label={t("composer.suggestions")}
          className="absolute start-[52px] top-full z-30 mt-1 w-[300px] overflow-hidden rounded-lg border border-line bg-raised p-1 shadow-pop animate-pop-in motion-reduce:animate-none"
        >
          {options.map((a, i) => (
            <div
              key={a.email}
              role="option"
              aria-selected={i === index}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(a);
              }}
              onMouseEnter={() => setIndex(i)}
              className={cn("group flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-start text-[12.5px]", i === index && "bg-hover")}
            >
              <Avatar name={a.name || a.email} size="xs" />
              <span className="min-w-0 flex-1 truncate">{a.name || a.email}</span>
              {a.name && <span className="mono shrink-0 truncate text-[11px] text-fg-4">{a.email}</span>}
              {a.sent && (
                <Tooltip content={t("composer.hideSuggestionTip")}>
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t("composer.hideSuggestion", { email: a.email })}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      hide(a);
                    }}
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-xs text-fg-4 opacity-0 hover:text-fg group-hover:opacity-100 motion-reduce:transition-none",
                      i === index && "opacity-100",
                    )}
                  >
                    <X className="size-3" />
                  </button>
                </Tooltip>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
