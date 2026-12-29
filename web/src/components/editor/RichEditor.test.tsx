import type { Editor, Extensions } from "@tiptap/react";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ReplyQuote } from "@/components/collab/ReplyQuote";
import { RichEditor, type RichEditorHandle } from "./RichEditor";

// A focused editor scrolls to its selection on the next frame; jsdom lays nothing out.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

describe("RichEditor links", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await i18n.changeLanguage("en");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render(onPaste?: () => void) {
    const ref = createRef<RichEditorHandle>();
    await act(async () =>
      root.render(
        <TooltipProvider>
          <div onPaste={onPaste}>
            <RichEditor ref={ref} value={`<p>Pay <a href="https://pay.example.test/i/42">here</a> today</p>`} />
          </div>
        </TooltipProvider>,
      ),
    );
    return ref.current!.editor!;
  }

  const button = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);

  it("pastes a text link inline without the site icon or a paragraph break", async () => {
    const editor = await render();
    await act(async () => {
      editor.commands.selectAll();
      editor.view.pasteHTML(
        '<p>Try our <a href="https://example.test/agency"><span><img src="https://example.test/icon.png" width="16"></span><strong>Agency</strong></a> plan.</p>',
        new Event("paste") as ClipboardEvent,
      );
    });
    expect(editor.getText()).toBe("Try our Agency plan.");
    expect(editor.getHTML()).not.toContain("<img");
    expect(host.querySelector(".tiptap a")?.getAttribute("href")).toBe("https://example.test/agency");
    expect(host.querySelector(".tiptap strong")?.textContent).toBe("Agency");
  });

  it("keeps standalone images and image-only links when pasting formatted text", async () => {
    const editor = await render();
    await act(async () => {
      editor.commands.selectAll();
      editor.view.pasteHTML(
        '<p><img src="/favicon.ico"><a href="https://example.test">Details</a></p><img src="/diagram.png"><a href="https://example.test/logo"><img src="/logo.png"></a><a href="/photo"><img src="/photo.png" width="600">Photo</a>',
        new Event("paste") as ClipboardEvent,
      );
    });
    expect([...host.querySelectorAll(".tiptap img")].map((img) => img.getAttribute("src"))).toEqual(["/diagram.png", "/logo.png", "/photo.png"]);
  });

  it("passes image pastes through to attachments but keeps a link's clipboard image out", async () => {
    const attach = vi.fn();
    const editor = await render(attach);
    const paste = (target: HTMLElement, html: string, text: string) => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      const clipboardData = {
        files: [new File(["image"], "image.png", { type: "image/png" })],
        getData: (type: string) => type === "text/html" ? html : type === "text/plain" ? text : "",
      };
      Object.defineProperty(event, "clipboardData", { value: clipboardData });
      target.dispatchEvent(event);
    };
    await act(async () => {
      paste(editor.view.dom, '<a href="https://example.test"><img src="/favicon.ico">Agency</a>', "Agency");
    });
    expect(editor.getHTML()).toContain("Agency");
    expect(editor.getHTML()).not.toContain("<img");
    await act(async () => { paste(editor.view.dom, "", "https://example.test"); });
    await act(async () => button("Link")!.click());
    await act(async () => { paste(button("Link address")!, "", "https://example.test"); });
    expect(attach).not.toHaveBeenCalled();
    await act(async () => { paste(editor.view.dom, "", ""); });
    expect(attach).toHaveBeenCalledOnce();
  });

  it("opens a link on Ctrl or Cmd click, and leaves a plain click to the cursor", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const editor = await render();
    const link = host.querySelector<HTMLAnchorElement>(".tiptap a")!;
    // ProseMirror turns a mousedown and mouseup into a click with a document position, which needs a layout jsdom lacks.
    const click = (o: MouseEventInit) => {
      const e = new MouseEvent("click", { bubbles: true, ...o });
      Object.defineProperty(e, "target", { value: link });
      return editor.view.someProp("handleClick", (f) => f(editor.view, 7, e)) ?? false;
    };
    expect(click({})).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(click({ ctrlKey: true })).toBe(true);
    expect(click({ metaKey: true })).toBe(true);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledWith("https://pay.example.test/i/42", "_blank", "noopener,noreferrer");
  });

  it("offers to open the link from its box while the address is the link's own", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const editor = await render();
    await act(async () => editor.commands.setTextSelection(7));
    await act(async () => button("Link")!.click());
    expect(button("Open link")).not.toBeNull();
    await act(async () => button("Open link")!.click());
    expect(open).toHaveBeenCalledWith("https://pay.example.test/i/42", "_blank", "noopener,noreferrer");

    const input = button("Link address") as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(input, "https://other.example.test");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("Open link")).toBeNull();
  });
});

describe("RichEditor quotes", () => {
  const list = "<ol><li><p>one</p></li><li><p>two</p></li></ol>";
  const quoted = `<p>Before</p><blockquote>${list}<p>If</p><p>Sorry</p></blockquote><p>After</p>`;
  const plain = `<p>Before</p>${list}<p>If</p><p>Sorry</p><p>After</p>`;
  let host: HTMLDivElement;
  let root: Root;
  let editor: Editor;

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await i18n.changeLanguage("en");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await show(quoted);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  async function show(value: string, extensions: Extensions = []) {
    const ref = createRef<RichEditorHandle>();
    await act(async () => root.render(<TooltipProvider><RichEditor key={value} ref={ref} value={value} extensions={extensions} /></TooltipProvider>));
    editor = ref.current!.editor!;
  }

  const start = (text: string) => {
    let at = -1;
    editor.state.doc.descendants((n, pos) => {
      if (n.isText && n.text === text) at = pos;
    });
    expect(at).toBeGreaterThan(0);
    return at;
  };
  const select = (from: string, to?: string) =>
    act(async () => void editor.commands.setTextSelection({ from: start(from), to: to ? start(to) + to.length : start(from) }));
  const backspace = () =>
    act(async () => void editor.view.someProp("handleKeyDown", (f) => f(editor.view, new KeyboardEvent("keydown", { key: "Backspace" }))));
  const paste = (html: string) => act(async () => void editor.view.pasteHTML(html, new Event("paste") as ClipboardEvent));
  const button = () => host.querySelector<HTMLElement>('[aria-label="Quote"]')!;
  const pressed = () => button().getAttribute("aria-pressed");
  const press = () => act(async () => button().click());

  it.each([
    ["the cursor in its list", "two", undefined],
    ["all of it selected", "one", "Sorry"],
    ["text around it selected too", "Before", "After"],
  ])("comes off whole from the toolbar with %s, and keeps its list", async (_name, from, to) => {
    await select(from, to);
    expect(pressed()).toBe("true");
    await press();
    expect(editor.getHTML()).toBe(plain);
    expect(pressed()).toBe("false");
  });

  it("comes off whole with Backspace at its start, and keeps its list", async () => {
    await select("one");
    await backspace();
    expect(editor.getHTML()).toBe(plain);
  });

  it("goes with its text when all of it is deleted", async () => {
    await select("one", "Sorry");
    await backspace();
    expect(editor.getHTML()).not.toMatch(/<blockquote|<ol/);
  });

  it("puts a whole list in a quote from inside it", async () => {
    await show(`<p>Hi</p>${list}<p>Bye</p>`);
    await select("two");
    expect(pressed()).toBe("false");
    await press();
    expect(editor.getHTML()).toBe(`<p>Hi</p><blockquote>${list}</blockquote><p>Bye</p>`);
  });

  it.each([
    ["a quote", `<blockquote>${list}<p>If</p></blockquote>`],
    ["quotes in quotes", `<blockquote><blockquote>${list}</blockquote><p>If</p></blockquote>`],
    ["a quote copied from an editor", `<ol data-pm-slice="3 1 [&quot;blockquote&quot;,{}]"><li><p>one</p></li><li><p>two</p></li></ol><p>If</p>`],
  ])("pastes %s as plain text and lists", async (_name, html) => {
    await show("<p></p>");
    await paste(html);
    expect(editor.getHTML()).not.toContain("<blockquote");
    expect(host.querySelectorAll(".tiptap li")).toHaveLength(2);
    expect(editor.getText()).toMatch(/one\s+two\s+If/);
  });

  it("is replaced by what is pasted over all of it", async () => {
    await select("one", "Sorry");
    await paste("<p>new</p><p>text</p>");
    expect(editor.getHTML()).toBe("<p>Before</p><p>new</p><p>text</p><p>After</p>");
  });

  it("keeps the message a reply answers quoted when Backspace reaches it", async () => {
    await show(`<p>Hi</p><blockquote class="gmail_quote"><p>wrote</p><p>original</p></blockquote>`, [ReplyQuote]);
    await select("wrote");
    await backspace();
    expect(host.querySelector(".tiptap blockquote.gmail_quote")?.textContent).toContain("original");
  });
});
