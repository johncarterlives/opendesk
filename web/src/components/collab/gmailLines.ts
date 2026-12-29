// Gmail writes mail line by line: each line a <div>, an empty line <div><br></div> (the <br>
// only holds the empty div open), and no space between lines. The composer opens a draft
// written that way as the same lines, Enter in one adds another, and it saves them back as
// Gmail wrote them, so a draft started in Gmail looks the same in both and an edit here
// moves no line in Gmail. Paragraphs written here stay paragraphs.

import { mergeAttributes, Node } from "@tiptap/core";

const BLOCKS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DETAILS", "DIV", "DL", "FIELDSET", "FIGURE", "FOOTER", "FORM",
  "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "TABLE", "UL",
]);
// Signatures open as one block of their own (editor/signature.tsx) and are kept as written.
const SIGNATURES = ".od-signature, .gmail_signature";

const isBlock = (n: ChildNode) => n.nodeType === 1 && BLOCKS.has((n as Element).tagName);
const isBlankText = (n: ChildNode) => (n.nodeType === 3 && !n.textContent?.trim()) || n.nodeType === 8;

/** A line: a div holding text and inline markup only. */
function isLine(el: HTMLElement): boolean {
  return el.tagName === "DIV" && !el.matches(SIGNATURES) && ![...el.childNodes].some(isBlock);
}

/** The last child that shows anything (whitespace and comments do not). */
function lastShown(el: ParentNode): ChildNode | null {
  let n = el.lastChild;
  while (n && isBlankText(n)) n = n.previousSibling;
  return n;
}

/**
 * A line's content as the browser draws it: a <br> that ends the line draws nothing (in
 * <div><br></div> it only holds the empty line open), so it is not a line break here.
 */
function lineContent(el: HTMLElement): HTMLElement {
  if (lastShown(el)?.nodeName !== "BR") return el;
  const copy = el.cloneNode(true) as HTMLElement;
  lastShown(copy)?.remove();
  return copy;
}

/**
 * The mail composer's paragraph: a <p> as before, or a Gmail line (`line`), read from a <div>
 * and written as one. Enter in a line starts another line.
 */
export const MailParagraph = Node.create({
  name: "paragraph",
  priority: 1000,
  group: "block",
  content: "inline*",

  addAttributes() {
    return { line: { default: false, keepOnSplit: true, rendered: false, parseHTML: (el: HTMLElement) => el.tagName === "DIV" } };
  },

  parseHTML() {
    return [
      { tag: "p" },
      { tag: "div", getAttrs: (el: HTMLElement) => (isLine(el) ? null : false), contentElement: (el: globalThis.Node) => lineContent(el as HTMLElement) },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [node.attrs.line ? "div" : "p", mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return { setParagraph: () => ({ commands }) => commands.setNode(this.name) };
  },
});

function fragment(html: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

/**
 * A stored draft's HTML as the composer opens it. Gmail writes the first line straight into
 * the div that holds the others (<div dir="ltr">Hi,<div><br></div>…); the browser draws it as
 * a line of its own, so it becomes one here too.
 */
export function gmailLines(html: string): string {
  if (!/<div\b/i.test(html)) return html;
  const root = fragment(html);
  let changed = false;
  const visit = (el: Element | DocumentFragment) => {
    for (const child of [...el.children]) if (!child.matches(SIGNATURES)) visit(child);
    const kids = [...el.childNodes];
    const holdsLines = el instanceof DocumentFragment ? kids.some((n) => n.nodeName === "DIV") : el.tagName === "DIV" && kids.some(isBlock);
    if (!holdsLines) return;
    let run: ChildNode[] = [];
    const flush = (before: ChildNode | null) => {
      if (run.some((n) => !isBlankText(n))) {
        const line = document.createElement("div");
        el.insertBefore(line, before);
        line.append(...run);
        changed = true;
      }
      run = [];
    };
    for (const n of kids) {
      if (isBlock(n)) flush(n);
      else run.push(n);
    }
    flush(null);
  };
  visit(root);
  if (!changed) return html;
  const out = document.createElement("div");
  out.append(root);
  return out.innerHTML;
}

/**
 * The composer's HTML as it is saved: each line ends as Gmail ends one, so an empty line is
 * <div><br></div> and a line ending in a line break keeps it (a last <br> alone draws nothing).
 */
export function gmailLinesOut(html: string): string {
  if (!/<div\b/i.test(html)) return html;
  const root = fragment(html);
  let changed = false;
  for (const div of root.querySelectorAll("div")) {
    if (div.attributes.length || div.closest(SIGNATURES) || !isLine(div)) continue;
    const last = lastShown(div);
    if (last && last.nodeName !== "BR") continue;
    div.append(document.createElement("br"));
    changed = true;
  }
  if (!changed) return html;
  const out = document.createElement("div");
  out.append(root);
  return out.innerHTML;
}
