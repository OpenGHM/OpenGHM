import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { richTextExtensions } from "@/components/admin/community/rich-text-extensions";
import { insertImage } from "@/lib/admin/insert-image";

// The email editor's extensions differ only in which images they parse.
const A = { src: "https://a.org/a.png", alt: "A" };
const B = { src: "https://a.org/b.png", alt: "B" };

let editor: Editor;
afterEach(async () => {
  // `focus` lands a moment later; let it before the editor goes.
  await new Promise((resolve) => setTimeout(resolve, 30));
  editor.destroy();
  vi.restoreAllMocks();
});

function open(content: string) {
  editor = new Editor({ extensions: richTextExtensions(""), content });
  editor.view.dom.getClientRects = () => [] as unknown as DOMRectList;
  return editor;
}
/** What a typed key does: the text replaces the selection. */
const type = (text: string) => editor.view.dispatch(editor.state.tr.insertText(text));
/** The blocks in order: an image as its alt, a line as its text. */
const blocks = () => (editor.getJSON().content ?? []).map((n) => (n.type === "image" ? `[${n.attrs?.alt}]` : (n.content?.[0] as { text?: string } | undefined)?.text ?? ""));

describe("insertImage", () => {
  it("keeps the image when the next thing is typed, in an empty document", () => {
    open("");
    insertImage(editor, A);
    type("Hello");
    expect(blocks()).toEqual(["[A]", "Hello"]);
  });

  it("keeps both of two images added one after the other", () => {
    open("");
    insertImage(editor, A);
    insertImage(editor, B);
    type("Hello");
    expect(blocks()).toEqual(["[A]", "[B]", "Hello"]);
  });

  it("goes on in the text that follows when the image splits a line", () => {
    open("<p>onetwo</p>");
    editor.commands.setTextSelection(4);
    insertImage(editor, A);
    type("X");
    expect(blocks()).toEqual(["one", "[A]", "Xtwo"]);
  });

  it("makes a line between the image and an image right after it", () => {
    open(`<p></p><img src="${B.src}" alt="B">`);
    editor.commands.setTextSelection(1);
    insertImage(editor, A);
    type("X");
    expect(blocks()).toEqual(["[A]", "X", "[B]"]);
  });
});
