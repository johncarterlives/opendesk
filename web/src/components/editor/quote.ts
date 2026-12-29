// Quotes in a message are there because the writer asked for one: pasted text arrives without
// the quotes it had where it was copied, and a quote comes off in one step (the toolbar, its
// shortcut, or Backspace at its start) with the lists and text in it left as they are.

import { Extension, type Editor } from "@tiptap/core";
import { Fragment, NodeRange, Slice, type Node as PMNode, type ResolvedPos } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { findWrapping, liftTarget } from "@tiptap/pm/transform";

const isQuote = (node: PMNode) => node.type.name === "blockquote";

/** Where the quotes a selection is about start: the one around it, else each one it reaches into. */
function selectedQuotes({ doc, selection }: EditorState): number[] {
  const { $from, from, to } = selection;
  for (let d = $from.sharedDepth(to); d > 0; d--) if (isQuote($from.node(d))) return [$from.before(d)];
  const found: number[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (!isQuote(node)) return true;
    found.push(pos);
    return false;
  });
  return found;
}

/** Takes the quote at `pos` off its content, which stays in place. */
function unwrap(tr: Transaction, pos: number) {
  const quote = tr.doc.nodeAt(pos);
  if (!quote) return;
  const $start = tr.doc.resolve(pos + 1);
  const range = new NodeRange($start, tr.doc.resolve(pos + quote.nodeSize - 1), $start.depth);
  const target = liftTarget(range);
  if (target != null) tr.lift(range, target);
}

export const inQuote = (editor: Editor) => selectedQuotes(editor.state).length > 0;

/** Removes the selection's quotes whole, or puts the selected blocks (a list with all its items) in one. */
export function toggleQuote(editor: Editor): boolean {
  return editor
    .chain()
    .focus()
    .command(({ state, tr, dispatch }) => {
      const quotes = selectedQuotes(state);
      if (quotes.length) {
        // Last first, so the positions before it still hold.
        if (dispatch) for (const pos of quotes.reverse()) unwrap(tr, pos);
        return true;
      }
      const type = state.schema.nodes.blockquote;
      const { $from, $to } = state.selection;
      const range = $from.blockRange($to, (node) => !!node.type.contentMatch.matchType(type));
      const wrapping = range && findWrapping(range, type);
      if (!wrapping) return false;
      if (dispatch) tr.wrap(range, wrapping);
      return true;
    })
    .run();
}

function startsBlock($pos: ResolvedPos, depth: number): boolean {
  for (let d = depth; d < $pos.depth; d++) if ($pos.index(d) > 0) return false;
  return $pos.parentOffset === 0;
}

function endsBlock($pos: ResolvedPos, depth: number): boolean {
  for (let d = depth; d < $pos.depth; d++) if ($pos.index(d) < $pos.node(d).childCount - 1) return false;
  return $pos.parentOffset === $pos.parent.content.size;
}

/** The quote whose very first position the cursor is at. A reply's quoted message keeps its lines together. */
function quoteStartedAt({ selection }: EditorState): number | null {
  const { $from, empty } = selection;
  if (!empty || !(selection instanceof TextSelection)) return null;
  for (let d = $from.depth - 1; d > 0; d--) {
    const node = $from.node(d);
    if (isQuote(node)) return !node.attrs.replyQuote && startsBlock($from, d) ? $from.before(d) : null;
  }
  return null;
}

/** The outermost quote the selection covers from its first character to its last. */
function coveredQuote({ selection }: EditorState): number | null {
  const { $from, $to, empty } = selection;
  if (empty || !(selection instanceof TextSelection)) return null;
  const shared = $from.sharedDepth($to.pos);
  for (let d = 1; d <= shared; d++) if (isQuote($from.node(d)) && startsBlock($from, d) && endsBlock($to, d)) return $from.before(d);
  return null;
}

/** A slice's content without its quotes, and how deep its two ends are still open. */
function unquoted(content: Fragment, openStart: number, openEnd: number): Slice {
  const nodes: PMNode[] = [];
  let start = 0;
  let end = 0;
  content.forEach((node, _offset, i) => {
    const opensStart = i === 0 && openStart > 0;
    const opensEnd = i === content.childCount - 1 && openEnd > 0;
    const inner = unquoted(node.content, opensStart ? openStart - 1 : 0, opensEnd ? openEnd - 1 : 0);
    const own = isQuote(node) ? 0 : 1;
    if (own) nodes.push(node.copy(inner.content));
    else inner.content.forEach((n) => void nodes.push(n));
    if (opensStart) start = own + inner.openStart;
    if (opensEnd) end = own + inner.openEnd;
  });
  return new Slice(Fragment.fromArray(nodes), start, end);
}

export const QuoteEditing = Extension.create({
  name: "quoteEditing",
  // Before the list keys, which would take the first item's number off, and after links, which
  // turn selected text into a link when an address is pasted over it.
  priority: 500,

  addKeyboardShortcuts() {
    return {
      "Mod-Shift-b": () => toggleQuote(this.editor),
      Backspace: () => {
        // Right after "> " became a quote, Backspace gives the typed characters back.
        if (this.editor.commands.undoInputRule()) return true;
        const pos = quoteStartedAt(this.editor.state);
        if (pos == null) return false;
        return this.editor.commands.command(({ tr, dispatch }) => {
          if (dispatch) unwrap(tr, pos);
          return true;
        });
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("quoteEditing"),
        props: {
          // Text dragged inside the editor is moved, not brought in: it stays as it was.
          transformPasted: (slice, view) => (view.dragging ? slice : unquoted(slice.content, slice.openStart, slice.openEnd)),
          // Pasting over a whole quote replaces the quote, not only the words in it.
          handlePaste: (view, _event, slice) => {
            const pos = slice.size ? coveredQuote(view.state) : null;
            if (pos != null) view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
            return false;
          },
        },
      }),
    ];
  },
});
