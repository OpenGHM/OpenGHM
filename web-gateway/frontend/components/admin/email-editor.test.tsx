import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Editor } from "@tiptap/core";

const { deleteEmailAttachment } = vi.hoisted(() => ({ deleteEmailAttachment: vi.fn() }));
vi.mock("@/lib/admin/actions", () => ({ deleteEmailAttachment }));

import { EmailMessage, mailLink, messageExtensions, type MessageValue } from "@/components/admin/email-editor";
import { inlineImageIds } from "@/lib/admin/email-form";

// A focused toolbar button opens its tooltip, which measures itself.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
);
// jsdom has no layout; ProseMirror asks for rectangles when it scrolls the selection into view.
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

const ID1 = "0123456789abcdef01234567";
const ID2 = "0123456789abcdef01234568";
const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  deleteEmailAttachment.mockResolvedValue({ ok: true, data: null });
});
afterEach(async () => {
  // Inserting an image focuses the editor a moment later; let that land before the editor goes.
  await new Promise((resolve) => setTimeout(resolve, 30));
  cleanup();
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

function staged(id: string, filename: string, content_type: string, size = 1000) {
  return new Response(JSON.stringify({ id, filename, size, content_type }), {
    status: 201,
    headers: { "content-type": "application/json" },
  });
}

function refused(status: number, code: string, message = "") {
  return new Response(JSON.stringify({ detail: { code, message } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function renderMessage() {
  const onChange = vi.fn<(value: MessageValue) => void>();
  render(<EmailMessage onChange={onChange} />);
  await screen.findByRole("toolbar", { name: "Text formatting" });
  const last = () => onChange.mock.calls[onChange.mock.calls.length - 1][0];
  return { onChange, last };
}

const png = (name = "shot.png") => new File(["x"], name, { type: "image/png" });
const pdf = (name = "report.pdf") => new File(["x"], name, { type: "application/pdf" });

function choose(label: string, files: File[]) {
  const input = screen.getByLabelText(label) as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
}

describe("the message's schema", () => {
  const editor = new Editor({ extensions: messageExtensions("") });

  it("holds the nodes and marks a mail can carry, and nothing else", () => {
    expect(Object.keys(editor.schema.nodes).sort()).toEqual(
      ["blockquote", "bulletList", "codeBlock", "doc", "hardBreak", "heading", "horizontalRule", "image", "listItem", "orderedList", "paragraph", "text"].sort()
    );
    expect(Object.keys(editor.schema.marks).sort()).toEqual(["bold", "code", "italic", "link", "strike", "underline"]);
  });

  it("keeps a staged image and drops a picture from anywhere else, a data: image and a table", () => {
    const e = new Editor({
      extensions: messageExtensions(""),
      content:
        `<p>Hi</p><img src="/api/admin/email/attachments/${ID1}" alt="ours"><img src="https://evil.example/x.png"><img src="data:image/png;base64,AAAA">` +
        "<table><tr><td>cell</td></tr></table>",
    });
    const html = e.getHTML();
    expect(inlineImageIds(html)).toEqual([ID1]);
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain("data:image");
    expect(html).not.toContain("<table");
    expect(html).toContain("cell");
  });

  it("refuses a javascript: link and a link to a path, and keeps a web link", () => {
    const e = new Editor({
      extensions: messageExtensions(""),
      content: '<p><a href="javascript:alert(1)">a</a> <a href="/admin">b</a> <a href="https://a.org">c</a></p>',
    });
    const html = e.getHTML();
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain('href="/admin"');
    expect(html).toContain('href="https://a.org"');
  });

  it("makes a heading 1 into nothing it knows: only levels 2 and 3 exist", () => {
    const e = new Editor({ extensions: messageExtensions(""), content: "<h1>Big</h1><h2>Two</h2>" });
    const levels = (e.getJSON().content ?? []).filter((n) => n.type === "heading").map((n) => n.attrs?.level);
    expect(levels.every((l) => l === 2 || l === 3)).toBe(true);
  });
});

describe("the toolbar", () => {
  it("names every button, marks toggles with aria-pressed, and has one tab stop", async () => {
    await renderMessage();
    for (const name of [
      "Bold", "Italic", "Underline", "Strikethrough", "Inline code", "Heading", "Subheading", "Bulleted list",
      "Numbered list", "Quote", "Code block", "Divider", "Link", "Insert image", "Undo", "Redo",
    ]) {
      expect(screen.getByRole("button", { name }), name).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "Bold" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "Insert image" }).getAttribute("aria-pressed")).toBeNull();
    const stops = within(screen.getByRole("toolbar")).getAllByRole("button").filter((b) => b.tabIndex === 0);
    expect(stops).toHaveLength(1);
  });

  it("bolds the selection and reports the HTML", async () => {
    const { last } = await renderMessage();
    const textbox = screen.getByRole("textbox", { name: "Message" });
    act(() => {
      textbox.focus();
    });
    fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    expect(screen.getByRole("button", { name: "Bold" }).getAttribute("aria-pressed")).toBe("true");
    expect(last().empty).toBe(true);
  });
});

describe("an empty message", () => {
  it("is empty with nothing in it, and an empty paragraph alone is empty", async () => {
    const { last } = await renderMessage();
    expect(last().empty).toBe(true);
    expect(last().attachmentIds).toEqual([]);
    expect(last().uploading).toBe(false);
  });
});

describe("images in the text", () => {
  it("uploads a chosen image, puts it in the text, and counts it as a file that goes along", async () => {
    fetchMock.mockResolvedValue(staged(ID1, "shot.png", "image/png", 2048));
    const { last } = await renderMessage();
    choose("Choose images to put in the message", [png()]);

    await waitFor(() => expect(last().attachmentIds).toEqual([ID1]));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/admin/email/attachments");
    expect(init.method).toBe("POST");
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
    expect(last().html).toContain(`src="/api/admin/email/attachments/${ID1}"`);
    expect(last().html).toContain('alt="shot.png"');
    // An image alone is a message; it is not also listed as a file.
    expect(last().empty).toBe(false);
    expect(last().attachmentCount).toBe(1);
    expect(screen.queryByRole("button", { name: "Remove shot.png" })).toBeNull();
    expect(screen.getByText(/1 image in the text/)).toBeTruthy();
    expect(inlineImageIds(last().html)).toEqual([ID1]);
  });

  it("shows an uploading indicator while the file goes up, and says Send must wait", async () => {
    let finish: (r: Response) => void = () => {};
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => (finish = resolve)));
    const { last } = await renderMessage();
    choose("Choose images to put in the message", [png()]);
    expect((await screen.findByRole("status")).textContent).toContain("Uploading shot.png");
    expect(last().uploading).toBe(true);
    await act(async () => finish(staged(ID1, "shot.png", "image/png")));
    await waitFor(() => expect(last().uploading).toBe(false));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("puts a pasted screenshot in the text, but leaves text copied from a page to the editor", async () => {
    fetchMock.mockResolvedValue(staged(ID1, "image.png", "image/png"));
    const { last } = await renderMessage();
    const textbox = screen.getByRole("textbox", { name: "Message" });

    const withText = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    withText.clipboardData = {
      files: [png()],
      types: ["text/html", "text/plain", "Files"],
      getData: (type: string) => (type === "text/html" ? "<p>pasted</p>" : type === "text/plain" ? "pasted" : ""),
    };
    textbox.dispatchEvent(withText);
    expect(fetchMock).not.toHaveBeenCalled();

    const screenshot = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    screenshot.clipboardData = { files: [png("image.png")], types: ["Files"], getData: () => "" };
    textbox.dispatchEvent(screenshot);
    await waitFor(() => expect(last().attachmentIds).toEqual([ID1]));
  });

  it("puts a dropped image in the text and makes any other dropped file an attachment", async () => {
    fetchMock
      .mockResolvedValueOnce(staged(ID1, "shot.png", "image/png"))
      .mockResolvedValueOnce(staged(ID2, "report.pdf", "application/pdf"));
    const { last } = await renderMessage();
    // jsdom cannot hit-test a drop, so the editor's drop handler is called as ProseMirror calls it.
    const editor = (screen.getByRole("textbox", { name: "Message" }) as unknown as { editor: Editor }).editor;
    const handleDrop = editor.options.editorProps.handleDrop!;
    const event = { dataTransfer: { files: [png(), pdf()], types: ["Files"] }, preventDefault: vi.fn() } as unknown as DragEvent;
    expect(handleDrop(editor.view, event, null as never, false)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    // A drop that only moves text inside the editor is left alone.
    expect(handleDrop(editor.view, event, null as never, true)).toBe(false);

    await waitFor(() => expect(last().attachmentIds).toHaveLength(2));
    expect(last().attachmentIds).toEqual([ID2, ID1]);
    expect(screen.getByText("report.pdf")).toBeTruthy();
    expect(inlineImageIds(last().html)).toEqual([ID1]);
  });

  it("does not send an image that was deleted from the text, and reports it as an orphan", async () => {
    fetchMock.mockResolvedValue(staged(ID1, "shot.png", "image/png"));
    const { last } = await renderMessage();
    choose("Choose images to put in the message", [png()]);
    await waitFor(() => expect(last().attachmentIds).toEqual([ID1]));

    // The person deletes the picture from the text.
    const editor = (screen.getByRole("textbox", { name: "Message" }) as unknown as { editor: Editor }).editor;
    act(() => void editor.commands.clearContent(true));
    await waitFor(() => expect(last().attachmentIds).toEqual([]));
    expect(last().orphanIds).toEqual([ID1]);
    expect(last().empty).toBe(true);
  });
});

describe("attached files", () => {
  it("lists a file with its size and counts it", async () => {
    fetchMock.mockResolvedValue(staged(ID1, "report.pdf", "application/pdf", 3 * 1024 * 1024));
    const { last } = await renderMessage();
    choose("Choose files to attach", [pdf()]);
    expect(await screen.findByText("report.pdf")).toBeTruthy();
    expect(screen.getByText("3.0 MB")).toBeTruthy();
    expect(last().attachmentIds).toEqual([ID1]);
    expect(last().attachmentCount).toBe(1);
    expect(screen.getByText(/1 of 10 files · 3.0 MB of 10 MB/)).toBeTruthy();
    // It is a file, not a picture in the text.
    expect(last().html).not.toContain("<img");
  });

  it("removes a file from the list and asks the backend to drop it", async () => {
    fetchMock.mockResolvedValue(staged(ID1, "report.pdf", "application/pdf"));
    const { last } = await renderMessage();
    choose("Choose files to attach", [pdf()]);
    await screen.findByText("report.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Remove report.pdf" }));
    expect(screen.queryByText("report.pdf")).toBeNull();
    expect(deleteEmailAttachment).toHaveBeenCalledWith(ID1);
    expect(last().attachmentIds).toEqual([]);
  });

  it("keeps an image chosen with Attach files as a file, not as a picture in the text", async () => {
    fetchMock.mockResolvedValue(staged(ID1, "shot.png", "image/png"));
    const { last } = await renderMessage();
    choose("Choose files to attach", [png()]);
    await screen.findByText("shot.png");
    expect(last().html).not.toContain("<img");
  });

  it.each([
    [413, "attachment_too_large", /too big/],
    [415, "attachment_type_not_allowed", /can't be attached/],
    [422, "attachment_empty", /empty/],
  ])("says why the backend refused a file (%s)", async (status, code, words) => {
    fetchMock.mockResolvedValue(refused(status, code, "No."));
    const { last } = await renderMessage();
    choose("Choose files to attach", [pdf()]);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("report.pdf");
    expect(alert.textContent).toMatch(words);
    expect(last().attachmentIds).toEqual([]);
    expect(last().uploading).toBe(false);
  });

  it("says so when the upload did not go through at all", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));
    await renderMessage();
    choose("Choose files to attach", [pdf()]);
    expect((await screen.findByRole("alert")).textContent).toContain("didn't go through");
  });

  it("refuses a file that would pass the total limit without calling the backend", async () => {
    const big = new File([new Uint8Array(1)], "huge.zip", { type: "application/zip" });
    Object.defineProperty(big, "size", { value: 11 * 1024 * 1024 });
    await renderMessage();
    choose("Choose files to attach", [big]);
    expect((await screen.findByRole("alert")).textContent).toContain("at most 10 MB");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("takes at most ten files", async () => {
    let n = 0;
    fetchMock.mockImplementation(async () => {
      n += 1;
      return staged(`0123456789abcdef012345${String(n).padStart(2, "0")}`, `f${n}.txt`, "text/plain", 10);
    });
    const { last } = await renderMessage();
    choose("Choose files to attach", Array.from({ length: 11 }, (_, i) => new File(["x"], `f${i + 1}.txt`, { type: "text/plain" })));
    await waitFor(() => expect(last().attachmentIds).toHaveLength(10));
    expect(fetchMock).toHaveBeenCalledTimes(10);
    expect((await screen.findByRole("alert")).textContent).toContain("at most 10 files");
  });

  it("takes a file dropped on the attachments area", async () => {
    fetchMock.mockResolvedValue(staged(ID1, "report.pdf", "application/pdf"));
    const { last } = await renderMessage();
    const zone = screen.getByRole("region", { name: "Attachments" });
    fireEvent.drop(zone, { dataTransfer: { files: [pdf()], types: ["Files"] } });
    await waitFor(() => expect(last().attachmentIds).toEqual([ID1]));
  });
});

describe("mailLink", () => {
  it.each([
    ["https://example.org/a", "https://example.org/a"],
    ["example.org/page", "https://example.org/page"],
    ["ada@example.org", "mailto:ada@example.org"],
    ["mailto:ada@example.org", "mailto:ada@example.org"],
    ["/admin/users", null],
    ["javascript:alert(1)", null],
    ["", null],
  ])("turns %j into %j", (input, out) => {
    expect(mailLink(input)).toBe(out);
  });
});

describe("the link dialog", () => {
  it("adds a link with its words and refuses an address a mail cannot carry", async () => {
    const { last } = await renderMessage();
    act(() => {
      screen.getByRole("textbox", { name: "Message" }).focus();
    });
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Link text"), { target: { value: "the docs" } });
    fireEvent.change(within(dialog).getByLabelText("Address"), { target: { value: "/admin" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add link" }));
    expect(within(dialog).getByRole("alert").textContent).toContain("https://");
    fireEvent.change(within(dialog).getByLabelText("Address"), { target: { value: "example.org" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add link" }));
    await waitFor(() => expect(last().html).toContain('href="https://example.org"'));
    expect(last().html).toContain("the docs");
    expect(last().empty).toBe(false);
  });
});
