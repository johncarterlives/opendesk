import { useTranslation } from "react-i18next";
import { EditorContent, useEditor, useEditorState, type Editor, type Extensions } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Image from "@tiptap/extension-image";
import { Bold, Code, ExternalLink, Heading2, Heading3, ImageIcon, Italic, Link2, List, ListOrdered, Quote, Strikethrough, Underline } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { Popover } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { TextInput } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { modClickedLink, openableLink } from "@/lib/links";
import { Tooltip } from "@/components/ui/tooltip";
import { FormattingBar, type FormattingItem } from "./FormattingBar";
import { inQuote, QuoteEditing, toggleQuote } from "./quote";

// A copied link can include a site icon alongside its label. Remove it before
// the block image node splits the sentence, keeping image-only links intact.
function withoutLinkIcons(html: string): string {
  if (!/<img\b/i.test(html) || !/<a\b/i.test(html)) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  let changed = false;
  for (const image of template.content.querySelectorAll("img")) {
    if (image.closest(".od-signature, .gmail_signature")) continue;
    const favicon = /favicon/i.test(image.getAttribute("src") ?? "") || image.classList.contains("favicon");
    const link = image.closest("a[href]") ?? (favicon ? image.nextElementSibling?.closest("a[href]") : null);
    if (!link?.textContent?.trim()) continue;
    // Keep captioned photos and illustrations. Icons may have no dimensions
    // in the clipboard HTML, or be sized for a single line of text.
    const size = Math.max(image.width, image.height);
    if (!favicon && (size > 48 || (!size && image.alt.trim()))) continue;
    image.remove();
    changed = true;
  }
  return changed ? template.innerHTML : html;
}

export type RichEditorHandle = {
  editor: Editor | null;
  focus: () => void;
  clear: () => void;
  insertHtml: (html: string) => void;
  /** Replaces the content; onChange hears it unless silent (loading what is stored is not an edit). */
  setHtml: (html: string, opts?: { silent?: boolean }) => void;
  isEmpty: () => boolean;
};

export type RichEditorProps = {
  value?: string;
  onChange?: (html: string) => void;
  placeholder?: string;
  className?: string;
  contentClassName?: string;
  /** "compact" shows inline formatting, lists and quotes; "full" adds headings and code. Images show with onImage. */
  toolbar?: "none" | "compact" | "full";
  /** Before the formatting buttons: a mail composer's Send, first and on the left, as mail clients put it. */
  toolbarStart?: ReactNode;
  toolbarEnd?: ReactNode;
  /** Drawn under what is written, above the toolbar: what goes out with it (a reply's signature). */
  afterContent?: ReactNode;
  extensions?: Extensions;
  onSubmit?: () => void;
  autofocus?: boolean;
  onImage?: () => void;
  editable?: boolean;
  onFocus?: () => void;
  onKeyDown?: (e: KeyboardEvent) => boolean | void;
  ariaLabel?: string;
};

export const RichEditor = forwardRef<RichEditorHandle, RichEditorProps>(function RichEditor(
  {
    value = "",
    onChange,
    placeholder,
    className,
    contentClassName,
    toolbar = "compact",
    toolbarStart,
    toolbarEnd,
    afterContent,
    extensions = [],
    onSubmit,
    autofocus,
    onImage,
    editable = true,
    onFocus,
    onKeyDown,
    ariaLabel,
  },
  ref,
) {
  // Read when the editor draws it, so it follows the composer's mode.
  const placeholderRef = useRef(placeholder);
  placeholderRef.current = placeholder;
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" } },
        // A paragraph of its own from the caller (the mail composer's keeps Gmail's lines) replaces the kit's.
        ...(extensions.some((e) => e.name === "paragraph") ? { paragraph: false as const } : {}),
      }),
      Placeholder.configure({ placeholder: () => placeholderRef.current ?? "" }),
      Image.configure({ inline: false }),
      QuoteEditing,
      ...extensions,
    ],
    content: value,
    editable,
    autofocus: autofocus ? "end" : false,
    immediatelyRender: true,
    editorProps: {
      attributes: {
        class: cn("tiptap prose-od min-h-[64px] px-3 py-2.5", contentClassName),
        "aria-label": ariaLabel ?? placeholder ?? "Editor",
        "data-ph-mask": "true",
        dir: "auto",
      },
      transformPastedHTML: withoutLinkIcons,
      // Some clipboards also offer the link icon as an image file. Let the
      // editor paste the link without the surrounding composer attaching it.
      handlePaste: (_view, event, slice) => {
        const data = event.clipboardData;
        if (data?.files.length !== 1 || !data.files[0].type.startsWith("image/")) return false;
        let linked = false;
        let hasImage = false;
        slice.content.descendants((node) => {
          if (node.type.name === "image") hasImage = true;
          if (node.isText && node.marks.some((mark) => mark.type.name === "link")) linked = true;
        });
        if (!hasImage && (linked || /^https?:\/\/\S+$/i.test(data.getData("text/plain").trim()))) event.stopPropagation();
        return false;
      },
      // A plain click places the cursor in a link to edit it; Ctrl/Cmd+click opens it, to
      // check where it goes before sending.
      handleClick: (_view, _pos, e) => {
        const href = modClickedLink(e);
        if (!href) return false;
        window.open(href, "_blank", "noopener,noreferrer");
        return true;
      },
      handleKeyDown: (_view, e) => {
        if (onKeyDown?.(e)) return true;
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && onSubmit) {
          e.preventDefault();
          onSubmit();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor }) => onChange?.(editor.isEmpty ? "" : editor.getHTML()),
    onFocus: () => onFocus?.(),
  });

  // Follow external value changes (switching saved reply, loading an article).
  useEffect(() => {
    if (!editor) return;
    const cur = editor.isEmpty ? "" : editor.getHTML();
    if (value !== cur && !editor.isFocused) editor.commands.setContent(value || "", { emitUpdate: false });
  }, [value, editor]);

  // Locking or unlocking the editor is not an edit: onChange stays quiet.
  useEffect(() => {
    editor?.setEditable(editable, false);
  }, [editable, editor]);

  // A new placeholder shows at once on an empty editor.
  useEffect(() => {
    if (editor && !editor.isDestroyed && editor.isEmpty) editor.view.dispatch(editor.state.tr);
  }, [placeholder, editor]);

  useImperativeHandle(
    ref,
    () => ({
      editor,
      focus: () => editor?.commands.focus("end"),
      clear: () => editor?.commands.clearContent(true),
      insertHtml: (html) => editor?.chain().focus().insertContent(html).run(),
      setHtml: (html, opts) => editor?.commands.setContent(html, { emitUpdate: !opts?.silent }),
      isEmpty: () => editor?.isEmpty ?? true,
    }),
    [editor],
  );

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <EditorContent editor={editor} className="min-h-0 flex-1 overflow-y-auto" />
      {afterContent}
      {toolbar !== "none" && editor && (
        <Toolbar editor={editor} full={toolbar === "full"} onImage={onImage} start={toolbarStart} end={toolbarEnd} />
      )}
    </div>
  );
});

function TB({ label, active, onClick, children, shortcut }: { label: string; active?: boolean; onClick: () => void; children: ReactNode; shortcut?: string }) {
  return (
    <Tooltip content={label} shortcut={shortcut}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-md text-fg-3 transition-colors hover:bg-hover hover:text-fg [&_svg]:size-[15px]",
          active && "bg-hover text-fg",
        )}
      >
        {children}
      </button>
    </Tooltip>
  );
}

export function Toolbar({
  editor,
  full,
  onImage,
  start,
  end,
}: {
  editor: Editor;
  full?: boolean;
  onImage?: () => void;
  start?: ReactNode;
  end?: ReactNode;
}) {
  const { t: ui } = useTranslation("ui");
  // The buttons show what the cursor is in, so they follow it, not only what is typed.
  useEditorState({ editor, selector: ({ transactionNumber }) => transactionNumber });
  const chain = () => editor.chain().focus();
  const button = (id: string, label: string, icon: ReactNode, active: boolean, onClick: () => void, shortcut?: string): FormattingItem => ({
    id,
    active,
    button: (
      <TB label={label} active={active} onClick={onClick} shortcut={shortcut}>
        {icon}
      </TB>
    ),
  });
  const items: FormattingItem[] = [
    ...(full
      ? [
          button("h2", ui("heading"), <Heading2 />, editor.isActive("heading", { level: 2 }), () => chain().toggleHeading({ level: 2 }).run()),
          button("h3", ui("subheading"), <Heading3 />, editor.isActive("heading", { level: 3 }), () => chain().toggleHeading({ level: 3 }).run()),
        ]
      : []),
    { ...button("bold", ui("bold"), <Bold />, editor.isActive("bold"), () => chain().toggleBold().run(), "mod b"), group: full },
    button("italic", ui("italic"), <Italic />, editor.isActive("italic"), () => chain().toggleItalic().run(), "mod i"),
    button("underline", ui("underline"), <Underline />, editor.isActive("underline"), () => chain().toggleUnderline().run(), "mod u"),
    ...(full ? [button("strike", ui("strikethrough"), <Strikethrough />, editor.isActive("strike"), () => chain().toggleStrike().run())] : []),
    { id: "link", active: editor.isActive("link"), button: <LinkButton editor={editor} /> },
    button("bullets", ui("bulletedList"), <List />, editor.isActive("bulletList"), () => chain().toggleBulletList().run()),
    button("numbers", ui("numberedList"), <ListOrdered />, editor.isActive("orderedList"), () => chain().toggleOrderedList().run()),
    button("quote", ui("quote"), <Quote />, inQuote(editor), () => toggleQuote(editor), "mod shift b"),
    ...(full ? [button("code", ui("codeBlock"), <Code />, editor.isActive("codeBlock"), () => chain().toggleCodeBlock().run())] : []),
    ...(onImage ? [button("image", ui("image"), <ImageIcon />, editor.isActive("image"), onImage)] : []),
  ];
  return (
    <div className="@container flex flex-wrap items-center gap-0.5 px-1.5 pb-1.5">
      {start && (
        <>
          <div className="flex shrink-0 items-center gap-1">{start}</div>
          <span aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-line" />
        </>
      )}
      <FormattingBar items={items} />
      <div className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">{end}</div>
    </div>
  );
}

function LinkButton({ editor }: { editor: Editor }) {
  const { t: ui } = useTranslation("ui");
  const [open, setOpen] = useState(false);
  const [href, setHref] = useState("");
  // The link as it stands in the text, which the open button opens while the address is unchanged.
  const [saved, setSaved] = useState("");
  const active = editor.isActive("link");
  const apply = () => {
    const v = href.trim();
    if (!v) editor.chain().focus().extendMarkRange("link").unsetLink().run();
    else {
      // A template tag (contracts/templates.md) is kept as written.
      const url = /^(https?:|mailto:|tel:|\{\{)/i.test(v) ? v : `https://${v}`;
      editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
    }
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          const linked = (editor.getAttributes("link").href as string | undefined) ?? "";
          setHref(linked);
          setSaved(linked);
        }
      }}
      side="top"
      className="w-[300px] p-2"
      trigger={
        <Tooltip content={active ? ui("editLink") : ui("link")} shortcut="mod k">
          <button
            type="button"
            aria-label={ui("link")}
            aria-pressed={active}
            onMouseDown={(e) => e.preventDefault()}
            className={cn(
              "flex size-7 shrink-0 items-center justify-center rounded-md text-fg-3 transition-colors hover:bg-hover hover:text-fg [&_svg]:size-[15px]",
              active && "bg-hover text-fg",
            )}
          >
            <Link2 />
          </button>
        </Tooltip>
      }
    >
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          // The popover renders in a portal, but React still bubbles the submit to a form around the editor.
          e.preventDefault();
          e.stopPropagation();
          apply();
        }}
      >
        <TextInput autoFocus inputSize="sm" onPaste={(e) => e.stopPropagation()} value={href} onChange={(e) => setHref(e.target.value)} placeholder="https://" aria-label={ui("linkAddress")} />
        {openableLink(saved) && href.trim() === saved.trim() && (
          <Tooltip content={ui("openLink")}>
            <button
              type="button"
              onClick={() => window.open(saved.trim(), "_blank", "noopener,noreferrer")}
              aria-label={ui("openLink")}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-fg-3 outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--focus)]"
            >
              <ExternalLink className="size-3.5" aria-hidden />
            </button>
          </Tooltip>
        )}
        <Button type="submit" size="sm" variant="primary">
          {href.trim() ? ui("apply") : ui("remove")}
        </Button>
      </form>
    </Popover>
  );
}
