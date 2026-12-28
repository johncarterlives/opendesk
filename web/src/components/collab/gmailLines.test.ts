import { afterEach, describe, expect, it } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { SignatureBlock } from "@/components/editor/signature";
import { ReplyQuote } from "./ReplyQuote";
import { gmailLines, gmailLinesOut, MailParagraph } from "./gmailLines";

// How Gmail's composer stores a draft: the first line in the wrapper, one div per line after it.
const gmail =
  '<div dir="ltr">Hi Alex,<div><br></div><div>Thanks for the quick reply.</div><div><br></div><div>The documents are attached.</div>' +
  '<div><br></div><div><div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature"><div dir="ltr">Sam Sender<div><br></div><div><b>Acme Co.</b></div></div></div></div></div>';

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

function open(html: string): Editor {
  editor = new Editor({ extensions: [StarterKit.configure({ paragraph: false }), MailParagraph, SignatureBlock.configure({ onSettings: null }), ReplyQuote], content: html });
  return editor;
}

const blocks = (e: Editor) => ((e.getJSON() as JSONContent).content ?? []).map((n) => (n.type === "paragraph" ? `${n.attrs?.line ? "line" : "p"}:${(n.content ?? []).map((c) => c.text ?? c.type).join("")}` : n.type));

describe("Gmail drafts in the mail composer", () => {
  it("opens each Gmail line as one line, an empty line holding no line break", () => {
    const e = open(gmailLines(gmail));
    expect(blocks(e)).toEqual(["line:Hi Alex,", "line:", "line:Thanks for the quick reply.", "line:", "line:The documents are attached.", "line:", "signatureBlock"]);
    // Drawn one line high: ProseMirror's own trailing break only, no second one.
    expect(e.view.dom.querySelectorAll("div > br:not(.ProseMirror-trailingBreak)")).toHaveLength(0);
  });

  it("saves it back as Gmail wrote it", () => {
    const saved = gmailLinesOut(open(gmailLines(gmail)).getHTML());
    expect(saved.split('<div class="od-signature">')[0]).toBe(
      "<div>Hi Alex,</div><div><br></div><div>Thanks for the quick reply.</div><div><br></div><div>The documents are attached.</div><div><br></div>",
    );
    // Opened again, it is the same.
    expect(gmailLinesOut(open(gmailLines(saved)).getHTML())).toBe(saved);
  });

  it("keeps a line break that ends a line", () => {
    const e = open("<div>One<br><br></div><div>Two</div>");
    expect(blocks(e)).toEqual(["line:OnehardBreak", "line:Two"]);
    expect(gmailLinesOut(e.getHTML())).toBe("<div>One<br><br></div><div>Two</div>");
  });

  it("starts another line on Enter in a line", () => {
    const e = open("<div>Hi Alex,</div>");
    e.chain().focus("end").splitBlock().insertContent("More").run();
    expect(gmailLinesOut(e.getHTML())).toBe("<div>Hi Alex,</div><div>More</div>");
  });

  it("leaves paragraphs written in OpenDesk as paragraphs", () => {
    const html = '<p>Thanks.</p><p></p><div class="od-signature"><div><br></div><p>Sam</p></div>';
    expect(gmailLines(html)).toBe(html);
    const e = open(html);
    expect(blocks(e)).toEqual(["p:Thanks.", "p:", "signatureBlock"]);
    expect(gmailLinesOut(e.getHTML())).toBe(e.getHTML());
  });
});
