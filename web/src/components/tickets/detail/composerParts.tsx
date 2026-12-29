// Pieces of the reply composer that the new ticket page writes with too:
// addresses, files, the saved replies button.

import { i18n } from "@/i18n";
import { useQuery } from "@tanstack/react-query";
import { Loader2, MessageSquareText, Paperclip, Plus, X } from "lucide-react";
import { Popover as P } from "radix-ui";
import { useId, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import type { SavedReply } from "@/lib/api/types";
import { api } from "@/lib/api/endpoints";
import { bytes } from "@/lib/format";
import { cn } from "@/lib/cn";
import { isDesktop } from "@/lib/desktop";
import { viewType } from "@/lib/fileView";
import { qk } from "@/lib/queries";
import { tone } from "@/lib/tones";
import { useDebounced } from "@/components/contacts/hooks";
import { Avatar } from "@/components/ui/avatar";
import { floatingPanel } from "@/components/ui/popover";
import { Picker } from "@/components/ui/picker";
import { Tooltip } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/toast";
import type { Upload } from "./outbox";
import { EmailChip } from "./addressEdit";

/** Uploads files for a message (25 MB each), each shown as it goes. */
export function uploadFiles(files: FileList | File[], setUploads: Dispatch<SetStateAction<Upload[]>>) {
  for (const file of Array.from(files)) {
    if (file.size > 25 * 1024 * 1024) {
      toast.error(i18n.t("inbox:composer.tooLarge", { name: file.name }));
      continue;
    }
    const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`;
    const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
    setUploads((u) => [...u, { key, file, status: "uploading", preview }]);
    api.attachments
      .upload(file)
      .then((attachment) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, status: "done", attachment } : x))))
      .catch((e) => {
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, status: "error" } : x)));
        toast.error(e, i18n.t("inbox:composer.uploadFailed", { name: file.name }));
      });
  }
}

/**
 * Whether a file the composer holds opens from its name: not a type the browser would not
 * show, and not in the desktop app, whose windows open only web addresses.
 */
export function canOpenFile(file: File) {
  return !isDesktop && viewType(file.type) !== null;
}

/**
 * Opens a file the composer holds in a new tab, to check it before sending (a PDF or an
 * image shows in the browser; HTML, SVG and other active types show as their text).
 */
export function openFile(file: File) {
  const type = viewType(file.type);
  if (isDesktop || !type) return;
  const url = URL.createObjectURL(type === file.type ? file : new Blob([file], { type }));
  window.open(url, "_blank", "noopener,noreferrer");
  // The new tab has read it by then; the composer keeps the file itself.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function UploadChip({ u, onRemove }: { u: Upload; onRemove: () => void }) {
  const { t } = useTranslation("inbox");
  const label = (
    <>
      <span className="block truncate text-[11.5px] group-hover:underline">{u.file.name}</span>
      <span className="mono block text-[10px] text-fg-4">{u.status === "uploading" ? t("composer.uploading") : u.status === "error" ? t("composer.failed") : bytes(u.attachment?.size_bytes ?? u.file.size)}</span>
    </>
  );
  return (
    <span className={cn("flex h-8 max-w-[220px] items-center gap-2 rounded-md border bg-surface ps-1 pe-1 animate-pop-in motion-reduce:animate-none", u.status === "error" ? tone.red.line : "border-line")}>
      {u.preview ? <img src={u.preview} alt="" className="size-6 rounded-sm object-cover" /> : <span className="flex size-6 items-center justify-center rounded-sm bg-hover"><Paperclip className="size-3 text-fg-3" /></span>}
      {canOpenFile(u.file) ? (
        <button
          type="button"
          onClick={() => openFile(u.file)}
          aria-label={i18n.t("indicators:tickets.openFile", { name: u.file.name })}
          className="group min-w-0 rounded-sm text-start outline-none focus-visible:shadow-[0_0_0_2px_var(--focus)]"
        >
          {label}
        </button>
      ) : (
        <span className="min-w-0">{label}</span>
      )}
      {u.status === "uploading" ? (
        <Loader2 className="size-3.5 shrink-0 animate-spin text-fg-4" />
      ) : (
        <button type="button" aria-label={i18n.t("indicators:tickets.remove", { name: u.file.name })} onClick={onRemove} className="flex size-5 shrink-0 items-center justify-center rounded-sm text-fg-4 hover:bg-hover hover:text-fg">
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/** The files a message holds, each with its remove button. */
export function UploadChips({ uploads, onRemove }: { uploads: Upload[]; onRemove: (key: string) => void }) {
  if (!uploads.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5 px-3 pb-2.5">
      {uploads.map((u) => (
        <UploadChip key={u.key} u={u} onRemove={() => onRemove(u.key)} />
      ))}
    </div>
  );
}

/** A box that takes files dropped or pasted into it, with the drop hint over it while files are dragged in. */
export function FileDrop({ onFiles, className, children }: { onFiles: (files: FileList | File[]) => void; className?: string; children: ReactNode }) {
  const { t } = useTranslation("inbox");
  const [dragging, setDragging] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) onFiles(e.dataTransfer.files);
      }}
      onPaste={(e) => {
        const files = Array.from(e.clipboardData.files);
        if (files.length) {
          e.preventDefault();
          onFiles(files);
        }
      }}
      className={cn("relative", className)}
    >
      {children}
      {dragging && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-fg-3 bg-surface/90 text-[13px] font-medium text-fg-2 animate-fade-in">
          {t("composer.drop")}
        </div>
      )}
    </div>
  );
}

/** The toolbar's saved replies list, beside "/" in the text. */
export function SavedReplyButton({ replies, filling, onPick }: { replies: SavedReply[]; filling?: boolean; onPick: (r: SavedReply) => void }) {
  const { t } = useTranslation("inbox");
  return (
    <Picker
      side="top"
      align="end"
      width={300}
      placeholder={t("composer.searchReplies")}
      emptyText={t("composer.noReplies")}
      value={null}
      items={replies.map((r) => ({ value: r.id, label: r.title, hint: r.shortcut ? `/${r.shortcut.replace(/^\//, "")}` : undefined }))}
      onSelect={(id) => {
        const r = replies.find((x) => x.id === id);
        if (r) onPick(r);
      }}
      trigger={
        <Tooltip content={t("composer.savedReplies")}>
          <button type="button" aria-label={t("composer.savedReplies")} aria-busy={filling} className="flex size-7 items-center justify-center rounded-md text-fg-3 transition-colors hover:bg-hover hover:text-fg active:scale-95">
            {filling ? <Loader2 className="size-[15px] animate-spin motion-reduce:animate-none" /> : <MessageSquareText className="size-[15px]" />}
          </button>
        </Tooltip>
      }
    />
  );
}

/** The toolbar's paperclip, with its hidden file input. */
export function AttachButton({ onFiles }: { onFiles: (files: FileList) => void }) {
  const { t } = useTranslation("inbox");
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" multiple hidden onChange={(e) => e.target.files && onFiles(e.target.files)} />
      <Tooltip content={t("composer.attach")}>
        <button
          type="button"
          aria-label={t("composer.attach")}
          onClick={() => input.current?.click()}
          className="flex size-7 items-center justify-center rounded-md text-fg-3 transition-colors hover:bg-hover hover:text-fg active:scale-95"
        >
          <Paperclip className="size-[15px]" />
        </button>
      </Tooltip>
    </>
  );
}

const emailRe = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

type ContactOption = { name: string; email: string };

/**
 * Addresses as chips (Cc, Bcc, a side conversation's To): typed, pasted or split on commas; a
 * click on one edits it in place. From two characters typed, the workspace's contacts whose
 * name or address match are offered below, as a new ticket's To offers them.
 */
export function EmailChips({
  label,
  values,
  onChange,
  wide,
  suggestions,
  contacts = true,
}: {
  label: string;
  values: string[];
  onChange: (v: string[]) => void;
  wide?: boolean;
  /** Addresses offered one click away, until they are in the list. */
  suggestions?: string[];
  /** Offer matching contacts while typing (default on). */
  contacts?: boolean;
}) {
  const { t } = useTranslation("indicators");
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const term = useDebounced(text.trim(), 200);
  const found = useQuery({
    queryKey: qk.of("contacts", "email-chips", term),
    queryFn: () => api.contacts.search({ q: term, limit: 8 }),
    enabled: contacts && open && term.length > 1,
    staleTime: 30_000,
  });
  const options = useMemo(() => {
    if (!contacts || text.trim().length < 2) return [];
    // Until the search catches up with the typing, only the contacts what is typed still matches.
    const q = text.trim().toLowerCase();
    const late = term.toLowerCase() !== q;
    const taken = new Set(values.map((v) => v.toLowerCase()));
    const out: ContactOption[] = [];
    for (const c of found.data?.data ?? []) {
      const email = c.email?.toLowerCase();
      if (!email || taken.has(email) || (late && !email.includes(q) && !c.name.toLowerCase().includes(q))) continue;
      taken.add(email);
      out.push({ name: c.name, email: c.email! });
    }
    return out.slice(0, 6);
  }, [contacts, text, term, found.data, values]);
  const showList = open && options.length > 0;
  const active = Math.min(index, Math.max(options.length - 1, 0));

  const commit = () => {
    const parts = text.split(/[\s,;]+/).filter(Boolean);
    const ok = parts.filter((p) => emailRe.test(p) && !values.includes(p));
    if (ok.length) onChange([...values, ...ok]);
    setText(parts.filter((p) => !emailRe.test(p)).join(" "));
  };
  const pick = (o: ContactOption) => {
    onChange([...values, o.email]);
    setText("");
    setIndex(0);
    inputRef.current?.focus();
  };
  return (
    <div className="flex min-h-8 items-center gap-2 border-b border-line-soft px-3">
      <span className={cn("shrink-0 text-xs text-fg-3", wide ? "w-12" : "w-7")}>{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 py-1">
        {values.map((v) => (
          <EmailChip key={v} value={v} values={values} onChange={onChange} isEmail={(p) => emailRe.test(p)} />
        ))}
        <P.Root open={showList} onOpenChange={(o) => !o && setOpen(false)}>
          <P.Anchor asChild>
            <input
              ref={inputRef}
              value={text}
              role={contacts ? "combobox" : undefined}
              aria-expanded={contacts ? showList : undefined}
              aria-controls={contacts && showList ? listId : undefined}
              aria-autocomplete={contacts ? "list" : undefined}
              aria-activedescendant={showList ? `${listId}-${active}` : undefined}
              onChange={(e) => {
                setText(e.target.value);
                setOpen(true);
                setIndex(0);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => {
                setOpen(false);
                commit();
              }}
              onKeyDown={(e) => {
                if (showList && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                  e.preventDefault();
                  const step = e.key === "ArrowDown" ? 1 : -1;
                  setIndex((active + step + options.length) % options.length);
                  return;
                }
                if (showList && e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setOpen(false);
                  return;
                }
                // Enter picks the highlighted contact, unless what is typed is a whole address.
                if (showList && e.key === "Enter" && !e.metaKey && !e.ctrlKey && !emailRe.test(text.trim())) {
                  e.preventDefault();
                  pick(options[active]);
                  return;
                }
                // A space goes on searching a name; it commits once an address is typed.
                if (e.key === " " && !text.split(/[\s,;]+/).some((p) => emailRe.test(p))) return;
                if (e.key === "Enter" || e.key === "," || e.key === " " || e.key === "Tab") {
                  if (text.trim()) {
                    e.preventDefault();
                    commit();
                  }
                }
                if (e.key === "Backspace" && !text && values.length) onChange(values.slice(0, -1));
              }}
              aria-label={label}
              placeholder={values.length ? "" : "name@example.com"}
              className="h-6 min-w-[120px] flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-fg-4"
            />
          </P.Anchor>
          <P.Portal>
            <P.Content
              align="start"
              sideOffset={6}
              collisionPadding={8}
              // Typing stays in the field: the list never takes focus.
              onOpenAutoFocus={(e) => e.preventDefault()}
              onCloseAutoFocus={(e) => e.preventDefault()}
              onInteractOutside={(e) => e.target === inputRef.current && e.preventDefault()}
              className={cn(floatingPanel, "w-[300px] p-1")}
            >
              <div id={listId} role="listbox" aria-label={t("tickets.contactSuggestions")}>
                {options.map((o, i) => (
                  <button
                    key={o.email}
                    id={`${listId}-${i}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={i === active}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pick(o);
                    }}
                    onMouseEnter={() => setIndex(i)}
                    className={cn("flex h-8 w-full items-center gap-2 rounded-md px-2 text-start text-[12.5px]", i === active && "bg-hover")}
                    data-ph-mask
                  >
                    <Avatar name={o.name || o.email} size="xs" />
                    <span className="min-w-0 flex-1 truncate">{o.name || o.email}</span>
                    {o.name && <span className="mono shrink-0 truncate text-[11px] text-fg-4">{o.email}</span>}
                  </button>
                ))}
              </div>
            </P.Content>
          </P.Portal>
        </P.Root>
        {suggestions
          ?.filter((s) => !values.some((v) => v.toLowerCase() === s.toLowerCase()))
          .map((s) => (
            <button
              key={s}
              type="button"
              aria-label={t("tickets.addAddress", { address: s })}
              onClick={() => onChange([...values, s])}
              className="mono inline-flex h-5 items-center gap-1 rounded-sm border border-dashed border-line px-1.5 text-[11.5px] text-fg-3 transition-colors hover:border-line-strong hover:text-fg"
              data-ph-mask
            >
              <Plus className="size-3" />
              {s}
            </button>
          ))}
      </div>
    </div>
  );
}
