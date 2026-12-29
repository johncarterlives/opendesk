// Writing mail from an account: reply, reply all and forward in the footer of a
// conversation, and new mail in the floating composer. Recipients are chips, the
// account's signature is put in, files go up through POST /v1/attachments, and
// mod+enter sends. What is written is kept as a draft at the provider (POST/PUT
// /v1/collab/drafts) a couple of seconds after typing stops and when the composer closes;
// Send hands it to the outbox (./outbox.ts) and closes at once, and the outbox saves, holds
// and sends that draft in the background. Discard deletes it. A draft made anywhere
// (Gmail, Outlook) opens here too.
// From picks the address it goes out from (the account's own or an alias, lib/collab/identities),
// and the signature follows it.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AlarmClock, Loader2, Paperclip, Send, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { api, type CollabDraftBody, type CollabSendBody } from "@/lib/api/endpoints";
import { compose } from "@/lib/collab/compose";
import { sendQuery } from "@/lib/collab/sendQuery";
import { isApiError } from "@/lib/api/client";
import type { Attachment, MailAccount, MailAddress, MailAttachment, MailIdentity, MailMessage, MailThreadDetail } from "@/lib/api/types";
import { defaultIdentity, findIdentity, fromLabel, identitySignature, sendableIdentities } from "@/lib/collab/identities";
import { escapeHtml, isBlankHtml } from "@/lib/collab/html";
import { sanitizeHtml } from "@/lib/sanitize";
import { quotedMessageHeader, replyRecipients, replySubject, type ComposeMode } from "@/lib/collab/recipients";
import { bytes, fullDate } from "@/lib/format";
import { cn } from "@/lib/cn";
import { q, qk } from "@/lib/queries";
import { RichEditor, type RichEditorHandle } from "@/components/editor/RichEditor";
import { replaceSignature, SignatureBlock, signatureBlockHtml, withoutSignature } from "@/components/editor/signature";
import { SuggestionPopup } from "@/components/tickets/detail/suggestions";
import { SnoozeMenu } from "@/components/tickets/detail/SnoozeMenu";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { AccountDot } from "./bits";
import { FollowUpMenu } from "./FollowUps";
import { MailSavedReplyButton, useMailSavedReplies } from "./MailSavedReplies";
import { markSending, pinned, queueSend, reopenDraft, reopenUnsaved, sendOnce, undoSendSeconds } from "./outbox";
import { RecipientField } from "./RecipientField";
import { ReplyQuote, splitReplyQuote } from "./ReplyQuote";
import { gmailLines, gmailLinesOut, MailParagraph } from "./gmailLines";

type Upload = { key: string; file: File; status: "uploading" | "done" | "error"; attachment?: Attachment; preview?: string };

export type ComposerDraft = {
  /** Which kept draft it is (useDrafts), given when its composer first opens. */
  key?: string;
  mode: ComposeMode;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  showCc: boolean;
  showBcc: boolean;
  /** The original, captured when writing starts so new incoming mail cannot change the reply target. */
  messageId?: string;
  /** The draft it is saved as (the /v1/collab/drafts id), once saved. */
  draftId?: string | null;
  draftVersion?: string;
  replyAfter?: string;
  /** The conversation of the stored draft it opened, if any. */
  threadId?: string;
  /** The draft's own files (not inline images), kept on it while listed. */
  kept?: MailAttachment[];
  /** The account's address it goes out from; the account's default when not set. */
  from?: string;
  /** Follow up this many hours after it goes out when nobody has written since; 0 or unset: no follow-up. */
  followUpHours?: number;
  /** Opened again after a send that could not be saved: the files its draft does not hold yet, and saved as soon as it opens. */
  unsaved?: { uploads: Upload[]; forwardFiles: boolean };
};

// Inline drafts survive moving between conversations (memory only). A conversation keeps one for each
// message answered, the last one written in at the end, so an answer to one message never replaces another's.
const useDrafts = create<Record<string, ComposerDraft[]>>(() => ({}));

const sameDraft = (a: ComposerDraft, b: ComposerDraft) => a.key === b.key || (!!a.draftId && a.draftId === b.draftId);

/** Puts what was never saved back with the conversation's unsent answers, last: the next one opened. */
export function keepUnsent(threadId: string, d: ComposerDraft) {
  keepDraft(threadId, d);
}

/** Keeps what is written: writing in it puts it last, saving it (saved) only notes the stored draft it is now. */
function keepDraft(threadId: string, d: ComposerDraft, saved?: Partial<ComposerDraft>) {
  useDrafts.setState((s) => {
    const kept = s[threadId] ?? [];
    if (saved && kept.some((x) => sameDraft(x, d))) return { [threadId]: kept.map((x) => (sameDraft(x, d) ? { ...x, ...saved } : x)) };
    return { [threadId]: [...kept.filter((x) => !sameDraft(x, d)), { ...d, ...saved }] };
  });
}

/** Sent or discarded: it is not kept any more. */
function dropDraft(threadId: string, d: ComposerDraft) {
  useDrafts.setState((s) => ({ [threadId]: (s[threadId] ?? []).filter((x) => !sameDraft(x, d)) }));
}

/** A composer on screen, as stopComposers reaches it. */
type LiveComposer = { thread: () => string | null; stop: () => Promise<void> };
const live = new Set<LiveComposer>();

/**
 * Stops writing in these conversations before their drafts are discarded elsewhere (the Drafts
 * list): their composers save nothing more and close (once a save under way has settled, so the
 * draft it saved is the one discarded), and their unsent text kept in memory goes, so nothing
 * makes the draft again.
 */
export async function stopComposers(threadIds: ReadonlySet<string>): Promise<void> {
  useDrafts.setState((s) => Object.fromEntries(Object.entries(s).filter(([id]) => !threadIds.has(id))), true);
  await Promise.all([...live].filter((c) => threadIds.has(c.thread() ?? "")).map((c) => c.stop()));
}

/** What the account adds under what you write: its signature, as one block sent as stored. */
function withSignature(signature: string | undefined) {
  return signature && !isBlankHtml(signature) ? `<p></p><p></p>${signatureBlockHtml(signature)}` : "<p></p>";
}

/** A fresh draft with its recipients, subject, signature and editable quote. */
export function startDraft(
  mode: ComposeMode,
  opts: { message?: MailMessage; ownEmail: string | readonly string[]; signature?: string; subject?: string; quote?: string; from?: string },
): ComposerDraft {
  const r = opts.message ? replyRecipients(opts.message, opts.ownEmail, mode) : { to: [], cc: [] };
  const subject = opts.message ? replySubject(opts.message.subject, mode) : (opts.subject ?? "");
  const html = withSignature(opts.signature) + (mode === "new" ? "" : (opts.quote ?? ""));
  return { mode, to: r.to, cc: r.cc, bcc: [], subject, html, showCc: r.cc.length > 0, showBcc: false, from: opts.from, messageId: opts.message?.id };
}

/** The message that the last reply or forward left unsent in this conversation answers, of this kind. */
export function unsentAnswers(threadId: string, mode: ComposeMode): string | undefined {
  return useDrafts.getState()[threadId]?.findLast((d) => d.mode === mode)?.messageId;
}

/** A stored draft, as the composer opens it: a reply when it answers a message, else new mail. */
export function draftFromMessage(m: MailMessage): ComposerDraft {
  const emails = (list: MailAddress[]) => list.map((a) => a.email).filter(Boolean);
  return {
    mode: m.in_reply_to_id ? "reply" : "new",
    to: emails(m.to),
    cc: emails(m.cc),
    bcc: emails(m.bcc),
    subject: m.subject,
    // A draft written in Gmail opens line for line as Gmail shows it.
    html: m.body_html ? gmailLines(m.body_html) : m.body_text ? `<p>${escapeHtml(m.body_text)}</p>` : "<p></p>",
    showCc: m.cc.length > 0,
    showBcc: m.bcc.length > 0,
    draftId: m.draft_id ?? m.id,
    draftVersion: m.draft_version,
    messageId: m.in_reply_to_id ?? undefined,
    threadId: m.thread_id,
    kept: m.attachments.filter((a) => !a.inline),
    from: m.from.email || undefined,
  };
}

/** Saving a draft: how the composer says it, quietly. */
type SaveState = "idle" | "saving" | "saved" | "error";

/** Typing stops this long before the draft is saved. */
const SAVE_AFTER_MS = 2000;

/** A saved draft's content as Send compares it: what is written, where from, and the files it keeps. */
function savedForm(
  accountId: string,
  c: { to: string[]; cc?: string[]; bcc?: string[]; subject: string; body_html: string; from_email?: string },
  keep: string[],
): string {
  return JSON.stringify([accountId, c.to, c.cc ?? [], c.bcc ?? [], c.subject, c.body_html, c.from_email ?? "", keep]);
}

/** An account the composer sends from, with its addresses. */
export type ComposerAccount = Pick<MailAccount, "id" | "email" | "name" | "color" | "signature_html" | "display_name"> &
  Partial<Pick<MailAccount, "visibility" | "handling_enabled">> & { identities?: MailIdentity[]; default_from?: string };

export type MailComposerHandle = { focus: () => void };

export type MailComposerProps = {
  ref?: Ref<MailComposerHandle>;
  variant: "inline" | "floating";
  /** The conversation replied in (inline); its id keys the kept draft. */
  threadId?: string;
  lastSentId?: string | null;
  accounts: ComposerAccount[];
  /** The account it sends from; floating lets you change it. */
  accountId: string;
  onAccountChange?: (id: string) => void;
  message?: MailMessage;
  initial: ComposerDraft;
  /** People to suggest first: the conversation's participants. */
  suggestions?: MailAddress[];
  autoFocus?: boolean;
  /** Handed to the outbox, which saves, holds and sends it in the background: the composer closes. */
  onSent?: () => void;
  /** removed settles true once the stored draft is deleted, false when that failed. */
  onDiscard?: (removed: Promise<boolean>) => void;
  /** The draft it is saved as, each time that changes (the conversation hides it while it is open here). */
  onDraftId?: (id: string | null) => void;
};

export function MailComposer({ ref, variant, threadId, lastSentId, accounts, accountId, onAccountChange, message, initial, suggestions, autoFocus, onSent, onDiscard, onDraftId }: MailComposerProps) {
  const { t } = useTranslation("collab");
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [start] = useState<ComposerDraft>(() => {
    // What was left unsent comes back for the message it answers, never for another one.
    const kept = threadId && !initial.draftId ? useDrafts.getState()[threadId] : undefined;
    const unsent = kept?.findLast((d) => d.mode === initial.mode && d.messageId === initial.messageId);
    if (unsent) return unsent;
    const fresh = { ...initial, key: Math.random().toString(36).slice(2) };
    if (threadId && (initial.mode === "reply" || initial.mode === "reply_all")) return { ...fresh, replyAfter: lastSentId ?? "none" };
    return fresh;
  });
  const [draft, setDraftState] = useState<ComposerDraft>(() => ({ ...start, unsaved: undefined }));
  const replyChanged = !!draft.replyAfter && draft.replyAfter !== (lastSentId ?? "none");
  const [conflict, setConflict] = useState(false);
  const conflicted = useRef(false);
  const version = useRef(draft.draftVersion);
  const lastTyped = useRef(0);
  const replyThread = draft.replyAfter ? threadId : undefined;
  useEffect(() => () => {
    if (replyThread && lastTyped.current) void api.collab.threads.typing(replyThread, false).catch(() => undefined);
    lastTyped.current = 0;
  }, [replyThread]);
  const [uploads, setUploads] = useState<Upload[]>(() => (start.unsaved?.uploads ?? []).map((u) => ({ ...u, preview: u.file.type.startsWith("image/") ? URL.createObjectURL(u.file) : undefined })));
  const [forwardFiles, setForwardFiles] = useState(start.unsaved?.forwardFiles ?? true);
  const [keptFiles, setKeptFiles] = useState<MailAttachment[]>(() => draft.kept ?? []);
  const [saveState, setSaveState] = useState<SaveState>(draft.draftId ? "saved" : "idle");
  const editor = useRef<RichEditorHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const account = accounts.find((a) => a.id === accountId);
  const navigate = useNavigate();
  const accountIdRef = useRef(accountId);
  accountIdRef.current = accountId;
  // The address it goes out from, and the signature that comes with it.
  const identity = account ? (findIdentity(account, draft.from) ?? defaultIdentity(account)) : undefined;
  const fromEmail = identity?.email;
  // Filled for you: a shared address's signature carries the name and details of whoever writes.
  const signature = identity ? identitySignature(identity) : (account?.signature_html ?? "");

  const setDraft = (patch: Partial<ComposerDraft>) =>
    setDraftState((d) => {
      const next = { ...d, ...patch };
      if (threadId) keepDraft(threadId, next);
      return next;
    });

  // ── The draft at the provider ───────────────────────────────────────────
  // Saves run one at a time from refs (a save can finish after the composer closed);
  // a change made while one runs saves again after it.
  const draftIdRef = useRef<string | null>(draft.draftId ?? null);
  const touched = useRef(false);
  const gone = useRef(false); // sent or discarded: nothing more is saved
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  // The draft as last saved: what a held send sends, and what Undo opens again.
  const lastSaved = useRef<MailMessage | null>(null);
  // What that save holds (savedAs), so Send does not save the same draft, files and all, again.
  const savedAs = useRef<string | null>(null);
  // What the save under way was asked to hold (its files as kept ids and upload keys), to tell
  // whether it already saves what Send hands off.
  const savingAs = useRef<string | null>(null);
  // The files that save works with, to tell afterwards which of them the draft holds.
  const savingFiles = useRef<{ kept: MailAttachment[]; uploads: Upload[] }>({ kept: [], uploads: [] });
  // Sent off to the outbox: no more saves, but one under way still records the draft it made.
  const handedOff = useRef(false);
  const latest = useRef({ draft, uploads, keptFiles, forwardFiles, accountId, message, fromEmail });
  latest.current = { draft, uploads, keptFiles, forwardFiles, accountId, message, fromEmail };
  const onDraftIdRef = useRef(onDraftId);
  onDraftIdRef.current = onDraftId;
  // Its conversation: the one replied in, or the stored draft's (a new message's, once saved).
  const thread = useRef<string | null>(threadId ?? initial.threadId ?? null);

  const markConflict = useCallback(() => {
    conflicted.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setConflict(true);
    setSaveState("error");
  }, []);

  // Inline replies share the conversation's live query. A floating draft keeps it
  // active when the conversation is closed. No polling or content in typing events.
  const watchedId = draft.draftVersion ? draft.draftId : undefined;
  const watchedThread = threadId ?? draft.threadId;
  const { data: liveVersion } = useQuery({
    ...q.mailThread(watchedThread ?? ""),
    enabled: variant === "floating" && !!watchedId && !!watchedThread,
    select: (detail) => detail.messages.find((m) => m.draft && m.id === watchedId)?.draft_version ?? null,
  });
  const seen = useRef(initial.draftVersion ? initial.draftId : undefined);
  useEffect(() => {
    if (!watchedId || liveVersion === undefined || gone.current) return;
    // A brand new draft can be missing from the list until its first refresh.
    if (liveVersion === null && seen.current !== watchedId) return;
    seen.current = watchedId;
    if (liveVersion === version.current) return;
    // Our own change can be delivered before the save response.
    let cancelled = false;
    const check = () => {
      if (!cancelled && !gone.current && draftIdRef.current === watchedId && liveVersion !== version.current) markConflict();
    };
    if (inflight.current) void inflight.current.then(check);
    else check();
    return () => { cancelled = true; };
  }, [liveVersion, watchedId, markConflict]);

  const contentOf = (s: typeof latest.current) => {
    const html = editor.current?.editor?.getHTML() ?? s.draft.html;
    return {
      to: s.draft.to,
      cc: s.draft.cc.length ? s.draft.cc : undefined,
      bcc: s.draft.bcc.length ? s.draft.bcc : undefined,
      subject: s.draft.subject.trim() || (s.message && s.draft.mode !== "new" ? replySubject(s.message.subject, s.draft.mode) : ""),
      body_html: isBlankHtml(html) ? "<p></p>" : gmailLinesOut(html),
      attachment_ids: s.uploads.filter((u) => u.attachment).map((u) => u.attachment!.id),
      from_email: s.fromEmail,
    };
  };

  /**
   * The draft at the provider already holds what the composer shows: saved here, nothing saving,
   * no file added since and nothing changed. Send then sends it as saved, so a large file is not
   * uploaded to the provider a second time.
   */
  const savedAsShown = (): boolean => {
    const s = latest.current;
    const saved = lastSaved.current;
    if (!saved || !savedAs.current || draftIdRef.current !== saved.id || inflight.current || timer.current) return false;
    if (s.uploads.some((u) => u.attachment || u.status === "uploading")) return false;
    return savedForm(s.accountId, contentOf(s), s.keptFiles.map((a) => a.id)) === savedAs.current;
  };

  const saveNow = useCallback((): Promise<void> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (gone.current || conflicted.current) return Promise.resolve();
    if (inflight.current) {
      again.current = true;
      return inflight.current;
    }
    const s = latest.current;
    if (s.uploads.some((u) => u.status === "uploading")) {
      timer.current = setTimeout(() => void saveNow(), SAVE_AFTER_MS);
      return Promise.resolve();
    }
    const content = contentOf(s);
    const savedUploads = s.uploads.filter((u) => u.attachment).map((u) => u.key);
    savingAs.current = savedForm(s.accountId, content, [...s.keptFiles.map((a) => a.id), ...savedUploads]);
    savingFiles.current = { kept: s.keptFiles, uploads: s.uploads.filter((u) => u.attachment) };
    const create = () =>
      api.collab.drafts.create({
        account_id: s.accountId,
        mode: s.draft.mode,
        message_id: s.draft.mode === "new" ? undefined : (s.draft.messageId ?? s.message?.id),
        ...content,
        forward_attachments: s.draft.mode === "forward" ? s.forwardFiles : undefined,
      });
    setSaveState("saving");
    const run = async () => {
      const before = draftIdRef.current;
      try {
        let m: MailMessage;
        if (before) {
          const body: CollabDraftBody = { ...content, keep_attachments: s.keptFiles.map((a) => a.id) };
          m = await api.collab.drafts.update(before, body, version.current);
        } else m = await create();
        // Discard waits for this save and uses exactly the revision it wrote.
        draftIdRef.current = m.id;
        version.current = m.draft_version;
        if (gone.current && !handedOff.current) return;
        lastSaved.current = m;
        const kept = m.attachments.filter((a) => !a.inline);
        savedAs.current = savedForm(s.accountId, content, kept.map((a) => a.id));
        // Handed off meanwhile: the outbox sends this draft; the closed composer shows nothing more.
        if (handedOff.current) return;
        thread.current = threadId ?? m.thread_id;
        setKeptFiles(kept);
        setUploads((u) => u.filter((x) => !savedUploads.includes(x.key)));
        const asSaved = { draftId: m.id, draftVersion: m.draft_version, threadId: m.thread_id, kept, unsaved: undefined };
        // Kept here and not in the state's update, which never runs once the composer has closed.
        if (threadId) keepDraft(threadId, latest.current.draft, asSaved);
        setDraftState((d) => ({ ...d, ...asSaved }));
        setSaveState("saved");
        if (m.id !== before) onDraftIdRef.current?.(m.id);
      } catch (e) {
        if (before && (isApiError(e, "draft_changed") || isApiError(e, "not_found"))) {
          markConflict();
          if (thread.current) void qc.invalidateQueries({ queryKey: qk.mailThread(thread.current) });
        }
        if (!handedOff.current) setSaveState("error");
      }
    };
    inflight.current = run().finally(() => {
      inflight.current = null;
      if (again.current) {
        again.current = false;
        void saveNow();
      }
    });
    return inflight.current;
  }, [qc, threadId, markConflict]);

  /** A change by the member: the draft is saved once typing stops. */
  const changed = useCallback(() => {
    touched.current = true;
    if (gone.current || conflicted.current) return;
    if (replyThread && Date.now() - lastTyped.current >= 2500) {
      lastTyped.current = Date.now();
      void api.collab.threads.typing(replyThread, true).catch(() => undefined);
    }
    // Unsaved edits: no stale "Saved" until the next save.
    setSaveState((v) => (v === "saved" || v === "error" ? "idle" : v));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void saveNow(), SAVE_AFTER_MS);
  }, [replyThread, saveNow]);
  const edit = (patch: Partial<ComposerDraft>) => {
    setDraft(patch);
    changed();
  };
  const savedReplies = useMailSavedReplies(changed);
  const replyExtension = savedReplies.extension;
  // The signature block's settings button opens the account's settings (its signature and its addresses').
  const extensions = useMemo(
    () => [MailParagraph, SignatureBlock.configure({ onSettings: () => void navigate({ to: "/settings/mail-accounts/$accountId", params: { accountId: accountIdRef.current } }) }), ReplyQuote, replyExtension],
    [navigate, replyExtension],
  );

  // Its drafts discarded from the Drafts list: it saves nothing more and closes.
  useEffect(() => {
    const c: LiveComposer = {
      thread: () => thread.current,
      stop: async () => {
        gone.current = true;
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        await inflight.current;
        if (variant === "floating") compose.close();
      },
    };
    live.add(c);
    return () => void live.delete(c);
  }, [variant]);

  // Nothing of it was saved: it is saved now, without waiting for a change.
  useEffect(() => {
    if (start.unsaved) changed();
    // Once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Closing (or moving to another conversation) saves what is not saved yet.
  useEffect(
    () => () => {
      if (timer.current && touched.current && !gone.current) void saveNow();
      else if (timer.current) clearTimeout(timer.current);
    },
    [saveNow],
  );

  // ProseMirror restores the draft selection when returning from an internal comment.
  useImperativeHandle(ref, () => ({ focus: () => editor.current?.editor?.view.focus() }), []);

  // Writing starts above the signature (and the forwarded message).
  useEffect(() => {
    if (autoFocus && draft.to.length) requestAnimationFrame(() => editor.current?.editor?.commands.focus("start"));
    // Once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switching the From account: the draft made in the old one goes.
  const prevAccount = useRef(accountId);
  useEffect(() => {
    if (prevAccount.current === accountId) return;
    prevAccount.current = accountId;
    // A draft belongs to its account: the one made in the old account goes, the next save makes it in this one.
    const old = draftIdRef.current;
    if (old) {
      draftIdRef.current = null;
      setKeptFiles([]);
      setDraftState((d) => ({ ...d, draftId: null, draftVersion: undefined }));
      onDraftIdRef.current?.(null);
      if (!conflicted.current) void api.collab.drafts.remove(old, version.current).catch(() => undefined);
      version.current = undefined;
      conflicted.current = false;
      setConflict(false);
      if (touched.current) changed();
    }
  }, [accountId, changed]);

  // A saved draft whose signature takes variables carries the filled one of whoever wrote it
  // (a teammate, on a shared account): opened here, its block takes yours, as the From name does.
  useEffect(() => {
    if (!initial.draftId || identity?.filled_signature_html == null) return;
    const html = replaceSignature(draft.html, signature);
    if (html && html !== draft.html) setDraft({ html });
    // Once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switching the From address (or account) swaps the signature block for the new one's (unless it was taken out).
  const prevSignature = useRef(signature);
  useEffect(() => {
    if (prevSignature.current === signature) return;
    prevSignature.current = signature;
    setDraftState((d) => {
      const { body, quoted } = splitReplyQuote(d.html);
      const html = replaceSignature(d.html, signature) ?? (isBlankHtml(body) ? withSignature(signature) + quoted : d.html);
      return { ...d, html };
    });
  }, [signature]);

  const upload = (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`;
      const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      setUploads((u) => [...u, { key, file, status: "uploading", preview }]);
      api.attachments
        .upload(file)
        .then((attachment) => {
          setUploads((u) => u.map((x) => (x.key === key ? { ...x, status: "done", attachment } : x)));
          changed();
        })
        .catch((e) => {
          setUploads((u) => u.map((x) => (x.key === key ? { ...x, status: "error" } : x)));
          toast.error(e, t("composer.uploadFailed", { name: file.name }));
        });
    }
  };
  useEffect(() => () => uploads.forEach((u) => u.preview && URL.revokeObjectURL(u.preview)), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Text in To, Cc or Bcc that is not an address: Send asks for it to be fixed rather than leaving that person out.
  const invalid = useRef<{ to?: string | null; cc?: string | null; bcc?: string | null }>({});
  const recipients = draft.to.length + draft.cc.length + draft.bcc.length;
  const busy = uploads.some((u) => u.status === "uploading");
  const { data: workspace } = useQuery(q.workspace());
  const { data: followUpSettings } = useQuery(q.mailFollowUpSettings());
  const followUpsReady = !!followUpSettings?.configured;
  const snoozeUnavailable = account?.visibility === "shared" && account.handling_enabled
    ? undefined
    : t(account?.visibility === "private" ? "action.snoozeNeedsSharing" : "action.snoozeNeedsHandling");
  // Handed to the outbox: a second Send does nothing.
  const holding = useRef(false);

  const submit = (snoozeUntil?: string) => {
    if (holding.current || conflicted.current || replyChanged) return;
    if (snoozeUntil && snoozeUnavailable) return;
    if (busy) return toast.error(t("composer.waitUploads"));
    const wrong = invalid.current.to || invalid.current.cc || invalid.current.bcc;
    if (wrong) return toast.error(t("composer.invalid", { value: wrong }));
    if (!recipients) return toast.error(t("composer.needRecipient"));
    if (recipients > 100) return toast.error(t("composer.tooMany"));
    // Nothing written above the quote and signature: asked first, as Gmail does. Send sits where Reply
    // was clicked, so a double click must not mail a blank reply.
    const html = editor.current?.editor?.getHTML() ?? draft.html;
    if (isBlankHtml(withoutSignature(splitReplyQuote(html).body)) && !uploads.length && !keptFiles.length) {
      confirm.show(t("composer.emptyConfirm"), () => sendNow(snoozeUntil), { title: t("composer.emptyTitle"), confirmLabel: t("composer.sendAnyway") });
      return;
    }
    sendNow(snoozeUntil);
  };

  /**
   * Hands what is written to the outbox and closes at once (contracts/collab.md "Undo send"): the
   * outbox saves it as the draft (files and all) in the background, holds it for the undo window
   * and sends it; Undo opens it again. A draft already saved as shown is not saved again, and a
   * save under way that holds what is shown is the one sent. A save that fails sends straight
   * away for plain Send, as before; Send and snooze never skips the window.
   */
  const sendNow = (snoozeUntil?: string) => {
    if (holding.current || conflicted.current || replyChanged) return;
    holding.current = true;
    // Asked for only when the member's follow-up text is set (the menu offers it then).
    const followUpHours = followUpsReady && draft.followUpHours ? draft.followUpHours : undefined;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const s = latest.current;
    const html = editor.current?.editor?.getHTML() ?? s.draft.html;
    // The reply this one was written after (contracts/collab.md "reply_after"): checked on send.
    const replyAfter = s.draft.replyAfter;
    const content = contentOf(s);
    const keep = s.keptFiles.map((a) => a.id);
    const pending = inflight.current;
    const before = lastSaved.current;
    // Saved as shown already, or being saved as shown now: nothing more to save.
    const current = savedAsShown();
    const pendingHolds = !!pending && savingAs.current === savedForm(s.accountId, content, [...keep, ...s.uploads.filter((u) => u.attachment).map((u) => u.key)]);
    const sendBody: CollabSendBody = {
      account_id: s.accountId,
      mode: s.draft.mode,
      message_id: s.draft.mode === "new" ? undefined : (s.draft.messageId ?? s.message?.id),
      ...content,
      forward_attachments: s.draft.mode === "forward" ? s.forwardFiles : undefined,
    };
    handedOff.current = true;
    gone.current = true;
    const origin = pinned();

    /**
     * The files as Send showed them, on the draft as it is now. A save that was under way changed
     * them: a file's id is its place in the message (MailAttachment), what was uploaded is on the
     * draft, and a file taken off meanwhile still is.
     */
    const files = (): { kept: MailAttachment[]; uploads: Upload[] } => {
      const m = lastSaved.current;
      if (!m || m === before) return { kept: s.keptFiles, uploads: s.uploads };
      const { kept, uploads: saved } = savingFiles.current;
      const off = [
        ...kept.filter((a) => !s.keptFiles.includes(a)),
        ...saved.filter((u) => !s.uploads.some((x) => x.key === u.key)).map((u) => ({ filename: u.file.name, size: u.file.size })),
      ];
      return {
        kept: m.attachments.filter((a) => {
          if (a.inline) return false;
          const i = off.findIndex((x) => x.filename === a.filename && x.size === a.size);
          if (i >= 0) off.splice(i, 1);
          return i < 0;
        }),
        uploads: s.uploads.filter((u) => !saved.some((x) => x.key === u.key)),
      };
    };
    const draftBody = (): CollabDraftBody => {
      const f = files();
      return { ...content, attachment_ids: f.uploads.flatMap((u) => (u.attachment ? [u.attachment.id] : [])), keep_attachments: f.kept.map((a) => a.id) };
    };
    /** The draft as saved once a save under way settles; null when what is written still has to be saved. */
    const settled = async (): Promise<MailMessage | null> => {
      if (current) return before;
      if (!pending) return null;
      await pending;
      const saved = lastSaved.current;
      return pendingHolds && saved && saved !== before && draftIdRef.current === saved.id ? saved : null;
    };
    const createDraft = sendOnce((idempotencyKey) => api.collab.drafts.create(sendBody, { ...origin, idempotencyKey }));
    const save = async (): Promise<MailMessage> => {
      const saved = await settled();
      if (saved) return saved;
      const id = draftIdRef.current;
      if (!id) return createDraft();
      try {
        const m = await api.collab.drafts.update(id, draftBody(), version.current, origin);
        version.current = m.draft_version;
        return m;
      } catch (e) {
        // Changed or removed elsewhere meanwhile: never a new draft or a send. The outbox keeps it
        // on screen, and Open draft opens what was written with the change shown.
        if (isApiError(e, "draft_changed") || isApiError(e, "not_found")) {
          markConflict();
          if (thread.current) void qc.invalidateQueries({ queryKey: qk.mailThread(thread.current) });
        }
        throw e;
      }
    };
    // No window, or a failed save on plain Send: the draft (saved with what is written unless it
    // already holds it) or, with none, the message itself goes straight away.
    const sendStraight = sendOnce(async (idempotencyKey) => {
      const saved = await settled();
      const query = sendQuery(snoozeUntil, followUpHours, version.current, replyAfter);
      const id = draftIdRef.current;
      if (!id) return api.collab.send(sendBody, query, { ...origin, idempotencyKey });
      const unmark = markSending(id);
      return api.collab.drafts.send(id, saved ? undefined : draftBody(), { ...origin, idempotencyKey, ...(query && { query }) }).finally(unmark);
    });
    const inline = variant === "inline" ? threadId : undefined;
    queueSend(
      {
        from: fromEmail || account?.email || "",
        snoozeUntil,
        followUpHours,
        replyAfter,
        draftId: draftIdRef.current,
        save,
        sendNow: sendStraight,
        // Nothing saved to open: what was written opens as it was, files included, on the draft saved
        // before if any, at the version last seen, so a draft changed meanwhile shows the change.
        reopen: (saved) => {
          if (saved) return reopenDraft(saved, inline);
          const f = files();
          const unsent: ComposerDraft = { ...s.draft, html, from: s.fromEmail, draftId: draftIdRef.current, draftVersion: version.current, kept: f.kept, unsaved: { uploads: f.uploads.filter((u) => u.attachment), forwardFiles: s.forwardFiles } };
          // Kept with the conversation's unsent answers too, wherever it opens.
          if (inline) keepUnsent(inline, unsent);
          reopenUnsaved(unsent, s.accountId, inline);
        },
      },
      undoSendSeconds(workspace?.settings),
    );
    if (threadId) dropDraft(threadId, s.draft);
    uploads.forEach((u) => u.preview && URL.revokeObjectURL(u.preview));
    setUploads([]);
    onSent?.();
  };

  const discard = () => {
    const clear = () => {
      gone.current = true;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (threadId) dropDraft(threadId, latest.current.draft);
      const remove = async () => {
        if (inflight.current) await inflight.current;
        if (conflicted.current) return false;
        const id = draftIdRef.current;
        if (!id) return true;
        qc.setQueriesData<MailThreadDetail>({ queryKey: qk.of("collab", "thread") }, (old) => (old ? { ...old, messages: old.messages.filter((x) => x.id !== id) } : old));
        try {
          await api.collab.drafts.remove(id, version.current);
          void qc.invalidateQueries({ queryKey: qk.mailThreadLists });
          return true;
        } catch (e) {
          if (thread.current) void qc.invalidateQueries({ queryKey: qk.mailThread(thread.current) });
          toast.error(e, t("composer.discardFailed"));
          return false;
        }
      };
      onDiscard?.(remove());
    };
    if (conflicted.current) {
      confirm.show(t("composer.discardEditsConfirm"), clear, {
        title: t("composer.discardEdits"), confirmLabel: t("composer.discardEdits"), danger: true,
      });
      return;
    }
    const dirty = !!draftIdRef.current || !isBlankHtml(withoutSignature(splitReplyQuote(draft.html).body)) || uploads.length > 0;
    if (!dirty) return clear();
    confirm.show(draftIdRef.current ? t("composer.discardDraftConfirm") : t("composer.discardConfirm"), clear, {
      title: draftIdRef.current ? t("composer.discardDraftTitle") : t("composer.discardTitle"),
      confirmLabel: t("composer.discard"),
      danger: true,
    });
  };

  const showSubject = variant === "floating" || draft.mode === "forward" || draft.mode === "new";
  // Cc or Bcc just added: the cursor goes there.
  const opened = useRef<"cc" | "bcc" | null>(null);
  const ccToggles = (
    <span className="flex shrink-0 items-center gap-0.5">
      {!draft.showCc && (
        <button
          type="button"
          onClick={() => {
            opened.current = "cc";
            setDraft({ showCc: true });
          }} className="rounded-sm px-1.5 py-0.5 text-[11.5px] text-fg-3 hover:bg-hover hover:text-fg">
          {t("composer.addCc")}
        </button>
      )}
      {!draft.showBcc && (
        <button
          type="button"
          onClick={() => {
            opened.current = "bcc";
            setDraft({ showBcc: true });
          }} className="rounded-sm px-1.5 py-0.5 text-[11.5px] text-fg-3 hover:bg-hover hover:text-fg">
          {t("composer.addBcc")}
        </button>
      )}
    </span>
  );

  // Every address it can go out from: each account's own and its aliases ("Name <email>").
  const fromOptions = useMemo(
    () =>
      accounts.flatMap((a) =>
        sendableIdentities(a).map((i) => ({ value: fromValue(a.id, i.email), label: fromLabel(i, a), icon: <AccountDot color={a.color} /> })),
      ),
    [accounts],
  );
  const inlineOptions = useMemo(() => fromOptions.filter((o) => o.value.startsWith(`${accountId}\n`)), [fromOptions, accountId]);
  const pickFrom = (value: string) => {
    const [id, email] = value.split("\n");
    if (id !== accountId) {
      setDraft({ from: email });
      onAccountChange?.(id);
      return;
    }
    edit({ from: email });
  };
  const fromSelect = (options: typeof fromOptions, className: string) => (
    <Select size="sm" value={fromValue(accountId, fromEmail ?? "")} onChange={pickFrom} options={options} aria-label={t("composer.from")} className={className} />
  );

  return (
    <div
      className={cn("flex min-h-0 flex-col", variant === "inline" && "rounded-lg border border-line bg-surface shadow-xs focus-within:border-line-strong")}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          upload(e.dataTransfer.files);
        }
      }}
      onPaste={(e) => {
        const files = Array.from(e.clipboardData.files);
        if (files.length) {
          e.preventDefault();
          upload(files);
        }
      }}
    >
      {variant === "floating" ? (
        <div className="flex min-h-9 items-center gap-2 border-b border-line-soft px-3">
          <span className="w-9 shrink-0 text-xs text-fg-3">{t("composer.from")}</span>
          {fromSelect(fromOptions, "h-7 border-transparent px-1.5 shadow-none hover:border-line")}
        </div>
      ) : (
        <div className="flex h-8 items-center gap-2 border-b border-line-soft px-3 text-[11.5px] text-fg-3">
          {account && <AccountDot color={account.color} />}
          <span className="min-w-0 truncate">
            {draft.mode === "forward" ? t("composer.forwarding") : message ? t("composer.replyingTo", { name: message.from.name || message.from.email }) : ""}
          </span>
          {inlineOptions.length > 1 ? (
            <span className="ms-auto flex min-w-0 items-center gap-1">
              <span className="shrink-0">{t("composer.from")}</span>
              {fromSelect(inlineOptions, "h-6 max-w-[300px] border-transparent px-1.5 text-[11.5px] shadow-none hover:border-line")}
            </span>
          ) : (
            <span className="mono ms-auto truncate text-fg-4">{fromEmail ?? account?.email}</span>
          )}
        </div>
      )}
      <RecipientField label={t("composer.to")} onInvalid={(v) => void (invalid.current.to = v)} values={draft.to} onChange={(to) => edit({ to })} suggestions={suggestions} autoFocus={autoFocus && !draft.to.length} end={ccToggles} onSubmit={() => void submit()} />
      {draft.showCc && <RecipientField label={t("composer.cc")} onInvalid={(v) => void (invalid.current.cc = v)} values={draft.cc} onChange={(cc) => edit({ cc })} suggestions={suggestions} autoFocus={opened.current === "cc"} onSubmit={() => void submit()} />}
      {draft.showBcc && <RecipientField label={t("composer.bcc")} onInvalid={(v) => void (invalid.current.bcc = v)} values={draft.bcc} onChange={(bcc) => edit({ bcc })} suggestions={suggestions} autoFocus={opened.current === "bcc"} onSubmit={() => void submit()} />}
      {showSubject && (
        <div className="flex min-h-8 items-center gap-2 border-b border-line-soft px-3">
          <label htmlFor={`subject-${threadId ?? "new"}`} className="min-w-9 shrink-0 text-xs text-fg-3">
            {t("composer.subject")}
          </label>
          <input
            id={`subject-${threadId ?? "new"}`}
            value={draft.subject}
            onChange={(e) => edit({ subject: e.target.value })}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void submit();
              }
            }}
            className="h-7 min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-fg-4 focus-visible:shadow-none"
            data-ph-mask
          />
        </div>
      )}
      {conflict ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 bg-tone-red-soft px-3 py-2 text-xs text-tone-red">
          <span className="min-w-40 flex-1">{t("composer.draftChanged")}</span>
          <button type="button" className="font-medium underline" onClick={discard}>{t("composer.discardEdits")}</button>
        </div>
      ) : replyChanged ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 bg-sunken px-3 py-2 text-xs text-fg-2">
          <span className="min-w-40 flex-1">{t("composer.replyChanged")}</span>
          <button type="button" className="font-medium underline" onClick={() => setDraft({ replyAfter: lastSentId ?? "none" })}>{t("composer.reviewed")}</button>
        </div>
      ) : null}
      <RichEditor
        ref={editor}
        value={draft.html}
        onChange={(html) => {
          setDraft({ html });
          // Typing, not the editor settling what it was given.
          if (editor.current?.editor?.isFocused) changed();
        }}
        placeholder={draft.mode === "new" ? t("composer.newPlaceholder") : t("composer.placeholder")}
        ariaLabel={draft.mode === "new" ? t("composer.newPlaceholder") : t("composer.placeholder")}
        onSubmit={() => void submit()}
        editable={!conflict}
        extensions={extensions}
        className={variant === "floating" ? "min-h-[200px] flex-1" : "min-h-[112px] max-h-[396px]"}
        contentClassName={cn("mail-lines text-[13px]", variant === "floating" ? "min-h-[180px]" : "min-h-[96px]")}
        toolbar="compact"
        // Send first and on the left, as Gmail and Outlook put it: where the eye lands when
        // the writing is done.
        toolbarStart={
          <>
            <Tooltip content={busy ? t("composer.waitUploads") : t("composer.send")} shortcut="mod enter">
              <Button
                variant="primary"
                size="sm"
                onClick={() => void submit()}
                disabled={busy || !recipients || conflict || replyChanged}
                icon={<Send className="size-3.5 @max-[300px]:hidden" />}
                className="px-3"
              >
                {t("composer.send")}
              </Button>
            </Tooltip>
            <SnoozeMenu
              onSnooze={(at) => void submit(at.toISOString())}
              heading={t("composer.sendAndSnoozeUntil")}
              submitLabel={t("composer.send")}
              unavailable={snoozeUnavailable}
              trigger={
                <Tooltip content={snoozeUnavailable ?? t("composer.sendAndSnooze")}>
                  <Button
                    type="button" variant="ghost" size="sm" square
                    aria-label={t("composer.sendAndSnooze")}
                    aria-disabled={!!snoozeUnavailable}
                    disabled={!snoozeUnavailable && (busy || !recipients || conflict || replyChanged)}
                    icon={<AlarmClock className={cn("size-3.5", snoozeUnavailable && "opacity-40")} />}
                  />
                </Tooltip>
              }
            />
            <FollowUpMenu hours={draft.followUpHours ?? 0} onChange={(h) => setDraft({ followUpHours: h })} />
          </>
        }
        toolbarEnd={
          <>
            {saveState !== "idle" && (
              <span aria-live="polite" className={cn("me-1 whitespace-nowrap text-[11px]", saveState === "error" ? "text-tone-red" : "text-fg-4 @max-[340px]:sr-only")}>
                {saveState === "saving" ? t("composer.saving") : saveState === "saved" ? t("composer.saved") : t("composer.saveFailed")}
              </span>
            )}
            <MailSavedReplyButton saved={savedReplies} getEditor={() => editor.current?.editor} onInsert={changed} disabled={false} />
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => e.target.files && upload(e.target.files)} />
            <Tooltip content={t("composer.attach")}>
              <button
                type="button"
                aria-label={t("composer.attach")}
                onClick={() => fileInput.current?.click()}
                className="flex size-7 items-center justify-center rounded-md text-fg-3 transition-colors hover:bg-hover hover:text-fg"
              >
                <Paperclip className="size-[15px]" />
              </button>
            </Tooltip>
            {onDiscard && (
              <Tooltip content={t("composer.discard")}>
                <button
                  type="button"
                  aria-label={t("composer.discard")}
                  onClick={discard}
                  className="flex size-7 items-center justify-center rounded-md text-fg-3 transition-colors hover:bg-hover hover:text-fg"
                >
                  <Trash2 className="size-[15px]" />
                </button>
              </Tooltip>
            )}
          </>
        }
      />
      <SuggestionPopup store={savedReplies.store} />
      {(uploads.length > 0 || keptFiles.length > 0 || draft.mode === "forward") && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-line-soft px-3 py-2">
          {draft.mode === "forward" && !draft.draftId && message && message.attachments.some((a) => !a.inline) && (
            <label className="me-2 flex items-center gap-2 text-[11.5px] text-fg-3">
              <Switch
                checked={forwardFiles}
                onCheckedChange={(v) => {
                  setForwardFiles(v);
                  changed();
                }}
                aria-label={t("composer.forwardAttachments")}
              />
              {t("composer.forwardAttachments")}
            </label>
          )}
          {keptFiles.map((a) => (
            <span key={`kept-${a.id}`} className="flex h-8 max-w-[220px] items-center gap-2 rounded-md border border-line bg-surface ps-1 pe-1 text-[11.5px]">
              <span className="flex size-6 items-center justify-center rounded-sm bg-hover">
                <Paperclip className="size-3 text-fg-3" />
              </span>
              <span className="min-w-0">
                <span className="block truncate">{a.filename}</span>
                <span className="mono block text-[10px] text-fg-4">{bytes(a.size)}</span>
              </span>
              <button
                type="button"
                aria-label={t("composer.remove", { name: a.filename })}
                onClick={() => {
                  setKeptFiles((x) => x.filter((y) => y.id !== a.id));
                  changed();
                }}
                className="flex size-5 shrink-0 items-center justify-center rounded-sm text-fg-4 hover:bg-hover hover:text-fg"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          {uploads.map((u) => (
            <span key={u.key} className="flex h-8 max-w-[220px] items-center gap-2 rounded-md border border-line bg-surface ps-1 pe-1 text-[11.5px]">
              {u.preview ? (
                <img src={u.preview} alt="" className="size-6 rounded-sm object-cover" />
              ) : (
                <span className="flex size-6 items-center justify-center rounded-sm bg-hover">
                  <Paperclip className="size-3 text-fg-3" />
                </span>
              )}
              <span className="min-w-0">
                <span className="block truncate">{u.file.name}</span>
                <span className="mono block text-[10px] text-fg-4">{u.status === "uploading" ? t("composer.uploading") : u.status === "error" ? t("composer.failed") : bytes(u.file.size)}</span>
              </span>
              {u.status === "uploading" ? (
                <Loader2 className="size-3.5 shrink-0 animate-spin text-fg-4 motion-reduce:animate-none" />
              ) : (
                <button
                  type="button"
                  aria-label={t("composer.remove", { name: u.file.name })}
                  onClick={() => {
                    setUploads((x) => x.filter((y) => y.key !== u.key));
                    changed();
                  }}
                  className="flex size-5 shrink-0 items-center justify-center rounded-sm text-fg-4 hover:bg-hover hover:text-fg"
                >
                  <X className="size-3" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** A From picker value: the account and the address. */
const fromValue = (accountId: string, email: string) => `${accountId}\n${email}`;

/** The original message quoted under a reply or forward, for the editor. */
export function useMessageQuote(mode: ComposeMode | null, message: MailMessage | undefined): string {
  const { t } = useTranslation("collab");
  return useMemo(() => {
    if (!message || !mode || mode === "new") return "";
    const forward = mode === "forward";
    const head = quotedMessageHeader(message, {
      title: forward ? t("composer.fwdTitle") : t("composer.replyQuoteTitle"),
      from: t("composer.fwdFrom"), date: t("composer.fwdDate"), subject: t("composer.fwdSubject"),
      to: t("composer.fwdTo"), cc: forward ? undefined : t("composer.cc"),
    }, fullDate(message.sent_at));
    if (forward) {
      return `${head}<blockquote>${message.body_html ? sanitizeHtml(message.body_html) : `<p>${escapeHtml(message.body_text)}</p>`}</blockquote>`;
    }
    const text = escapeHtml(message.body_text).replace(/\r?\n/g, "<br>");
    return `<blockquote class="gmail_quote">${head}<p>${text}</p></blockquote>`;
  }, [message, mode, t]);
}
