"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import Image from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  Code,
  Code2,
  Heading2,
  Heading3,
  ImageIcon,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Loader2,
  Minus,
  Paperclip,
  Quote,
  Redo2,
  Strikethrough,
  Underline as UnderlineIcon,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { InlineError } from "@/components/admin/admin-states";
import { deleteEmailAttachment } from "@/lib/admin/actions";
import {
  ATTACHMENT_URL,
  failureCopy,
  formatBytes,
  inlineImageIds,
  MAX_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_BYTES,
} from "@/lib/admin/email-form";
import type { EmailAttachment } from "@/lib/admin/types";
import { cn } from "@/lib/utils";

/** What the page needs to know about the message to send it. */
export interface MessageValue {
  /** The text as the editor writes it. */
  html: string;
  /** No words and no image: an empty paragraph alone is empty. */
  empty: boolean;
  /** A file is still going up. */
  uploading: boolean;
  /** The staged files that go along: the listed ones, and the images the text still shows. */
  attachmentIds: string[];
  /** How many of those there are, images in the text included. */
  attachmentCount: number;
  /** Images that were added to the text and then deleted from it: staged, and not to be sent. */
  orphanIds: string[];
}

export const EMPTY_MESSAGE: MessageValue = {
  html: "",
  empty: true,
  uploading: false,
  attachmentIds: [],
  attachmentCount: 0,
  orphanIds: [],
};

/** Image types a message can show in its text; any other image is an ordinary attachment. */
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** A bare domain ("example.org/page") that autolink may turn into an https link. */
const BARE_DOMAIN = /^[^\s/@:]+\.[^\s/@:.]{2,}(?:[/?#]\S*)?$/;
/** A link a mail can carry: a relative path would lead nowhere from an inbox. */
const MAIL_LINK = /^(https?:\/\/[^/\s]\S*|mailto:\S+)$/i;

/** An <img> keeps its place only when it is one of this page's staged files. */
const StagedImage = Image.extend({
  parseHTML() {
    return [{ tag: `img[src^="${ATTACHMENT_URL}"]` }];
  },
});

/**
 * The message's schema, cut to what a mail can carry: paragraphs, headings 2 and
 * 3, lists, a quote, a code block, a divider, the bold, italic, underline, strike
 * and code marks, links to the web or to an address, and the images staged for
 * this message. Nothing else is registered, so a paste with a table, a colour or
 * a picture from another site loses them before they reach the message.
 */
export function messageExtensions(placeholder: string) {
  return [
    StarterKit.configure({
      heading: { levels: [2, 3] },
      trailingNode: false,
      link: {
        openOnClick: false,
        autolink: true,
        defaultProtocol: "https",
        protocols: ["http", "https", "mailto"],
        isAllowedUri: (url) => MAIL_LINK.test(url) || BARE_DOMAIN.test(url),
      },
    }),
    StagedImage.configure({ inline: false, allowBase64: false }),
    Placeholder.configure({ placeholder }),
  ];
}

/** Where a failed upload's words come from: the route's `{code, message}` or the backend's `{detail: {code, message}}`. */
async function uploadFailure(res: Response, name: string): Promise<string> {
  let code: string | undefined;
  let message = "";
  try {
    const body = await res.json();
    const detail = body?.detail && typeof body.detail === "object" ? body.detail : body;
    code = typeof detail?.code === "string" ? detail.code : undefined;
    message = typeof detail?.message === "string" ? detail.message : typeof body?.detail === "string" ? body.detail : "";
  } catch {
    // Not JSON: the status is all there is.
  }
  const copy = failureCopy(
    res.status === 401
      ? { ok: false, reason: "session_expired" }
      : { ok: false, reason: "error", status: res.status, code, message: message || `The upload failed (${res.status}).` }
  );
  return `${name}: ${copy.title} ${copy.body}`.trim();
}

/** Stages one file on the backend. */
async function uploadFile(file: File): Promise<{ ok: true; data: EmailAttachment } | { ok: false; message: string }> {
  const form = new FormData();
  form.append("file", file);
  try {
    const res = await fetch("/api/admin/email/attachments", { method: "POST", body: form });
    if (!res.ok) return { ok: false, message: await uploadFailure(res, file.name) };
    return { ok: true, data: (await res.json()) as EmailAttachment };
  } catch {
    return { ok: false, message: `${file.name}: The upload didn't go through. Try again.` };
  }
}

interface ToolbarItem {
  key: string;
  label: string;
  icon: LucideIcon;
  active: (editor: Editor) => boolean;
  can?: (editor: Editor) => boolean;
  run: (editor: Editor) => void;
}

const ITEMS: ToolbarItem[] = [
  { key: "bold", label: "Bold", icon: Bold, active: (e) => e.isActive("bold"), run: (e) => void e.chain().focus().toggleBold().run() },
  { key: "italic", label: "Italic", icon: Italic, active: (e) => e.isActive("italic"), run: (e) => void e.chain().focus().toggleItalic().run() },
  { key: "underline", label: "Underline", icon: UnderlineIcon, active: (e) => e.isActive("underline"), run: (e) => void e.chain().focus().toggleUnderline().run() },
  { key: "strike", label: "Strikethrough", icon: Strikethrough, active: (e) => e.isActive("strike"), run: (e) => void e.chain().focus().toggleStrike().run() },
  { key: "code", label: "Inline code", icon: Code, active: (e) => e.isActive("code"), run: (e) => void e.chain().focus().toggleCode().run() },
  { key: "h2", label: "Heading", icon: Heading2, active: (e) => e.isActive("heading", { level: 2 }), run: (e) => void e.chain().focus().toggleHeading({ level: 2 }).run() },
  { key: "h3", label: "Subheading", icon: Heading3, active: (e) => e.isActive("heading", { level: 3 }), run: (e) => void e.chain().focus().toggleHeading({ level: 3 }).run() },
  { key: "bulletList", label: "Bulleted list", icon: List, active: (e) => e.isActive("bulletList"), run: (e) => void e.chain().focus().toggleBulletList().run() },
  { key: "orderedList", label: "Numbered list", icon: ListOrdered, active: (e) => e.isActive("orderedList"), run: (e) => void e.chain().focus().toggleOrderedList().run() },
  { key: "blockquote", label: "Quote", icon: Quote, active: (e) => e.isActive("blockquote"), run: (e) => void e.chain().focus().toggleBlockquote().run() },
  { key: "codeBlock", label: "Code block", icon: Code2, active: (e) => e.isActive("codeBlock"), run: (e) => void e.chain().focus().toggleCodeBlock().run() },
  { key: "horizontalRule", label: "Divider", icon: Minus, active: () => false, run: (e) => void e.chain().focus().setHorizontalRule().run() },
];

const HISTORY: ToolbarItem[] = [
  { key: "undo", label: "Undo", icon: Undo2, active: () => false, can: (e) => e.can().undo(), run: (e) => void e.chain().focus().undo().run() },
  { key: "redo", label: "Redo", icon: Redo2, active: () => false, can: (e) => e.can().redo(), run: (e) => void e.chain().focus().redo().run() },
];

const GROUP_ENDS = new Set(["code", "h3", "orderedList", "horizontalRule", "image"]);

const CONTENT_CLASS = cn(
  "min-h-56 px-4 py-3 text-[15px] leading-7 text-foreground outline-none sm:px-5",
  "[&>p]:my-2 [&>p:first-child]:mt-0",
  "[&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:leading-tight [&_h2]:font-semibold",
  "[&_h3]:mt-4 [&_h3]:mb-2 [&_h3]:text-lg [&_h3]:leading-snug [&_h3]:font-semibold",
  "[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2",
  "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.9em]",
  "[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:bg-muted [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-[13px] [&_pre]:leading-6 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
  "[&_blockquote]:my-3 [&_blockquote]:rounded-xl [&_blockquote]:bg-secondary [&_blockquote]:px-4 [&_blockquote]:py-2 [&_blockquote_p]:my-1",
  "[&_hr]:my-5 [&_hr]:border-border",
  "[&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_li>p]:my-0",
  "[&_img]:my-3 [&_img]:h-auto [&_img]:max-w-full [&_img]:rounded-lg [&_img.ProseMirror-selectednode]:outline-2 [&_img.ProseMirror-selectednode]:outline-offset-2 [&_img.ProseMirror-selectednode]:outline-ring",
  "[&_p.is-editor-empty:first-child::before]:pointer-events-none [&_p.is-editor-empty:first-child::before]:float-left [&_p.is-editor-empty:first-child::before]:h-0 [&_p.is-editor-empty:first-child::before]:text-muted-foreground [&_p.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]"
);

/** Whether the message shows anything a reader would see: words, or one of its images. */
function isEmptyMessage(editor: Editor): boolean {
  if (editor.getText().trim() !== "") return false;
  let image = false;
  editor.state.doc.descendants((node) => {
    if (node.type.name === "image") image = true;
    return !image;
  });
  return !image;
}

type Notice = { id: number; text: string };

/**
 * The Email page's message: a rich-text editor (Tiptap), the images in it, and
 * the files that go along. Images (the toolbar button, a paste, a drop) and
 * files (the Attach button, the drop zone) are staged on the backend as they
 * are added; the message itself carries only their ids. `onChange` reports the
 * state the page needs to send. The editor starts empty and does not follow
 * later changes: remount it (change its `key`) to start over.
 */
export function EmailMessage({
  onChange,
  labelledBy,
  describedBy,
}: {
  onChange: (value: MessageValue) => void;
  labelledBy?: string;
  describedBy?: string;
}) {
  const [html, setHtml] = useState("");
  const [empty, setEmpty] = useState(true);
  const [files, setFiles] = useState<EmailAttachment[]>([]);
  const [images, setImages] = useState<EmailAttachment[]>([]);
  const [uploading, setUploading] = useState<string[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [linking, setLinking] = useState(false);
  const [dragging, setDragging] = useState(false);

  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const imagePicker = useRef<HTMLInputElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const noticeId = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // What is staged, as the upload loop sees it (state is a render behind inside an async loop).
  const staged = useRef({ files: [] as EmailAttachment[], images: [] as EmailAttachment[], html: "" });
  useEffect(() => {
    staged.current = { files, images, html };
  });
  const addFilesRef = useRef<(list: File[], asImages: boolean) => Promise<void>>(async () => {});

  const editor = useEditor({
    immediatelyRender: false,
    extensions: messageExtensions("Write the message…"),
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        ...(labelledBy ? { "aria-labelledby": labelledBy } : { "aria-label": "Message" }),
        ...(describedBy ? { "aria-describedby": describedBy } : {}),
        class: CONTENT_CLASS,
      },
      // A screenshot or a copied picture is files only; text copied from a page
      // or a document may carry a picture of itself too, and the text wins.
      handlePaste: (_view, event) => {
        const data = event.clipboardData;
        const list = Array.from(data?.files ?? []);
        if (!list.length || data?.types.includes("text/html") || data?.types.includes("text/plain")) return false;
        event.preventDefault();
        void addFilesRef.current(list, true);
        return true;
      },
      handleDrop: (_view, event, _slice, moved) => {
        const list = Array.from(event.dataTransfer?.files ?? []);
        if (moved || !list.length) return false;
        event.preventDefault();
        void addFilesRef.current(list, true);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => {
      setHtml(e.getHTML());
      setEmpty(isEmptyMessage(e));
    },
  });

  const notify = useCallback((text: string) => {
    noticeId.current += 1;
    setNotices((all) => [...all, { id: noticeId.current, text }]);
  }, []);

  const addFiles = useCallback(
    async (list: File[], asImages: boolean) => {
      if (!mounted.current || !list.length) return;
      setNotices([]);
      for (const file of list) {
        const now = staged.current;
        const live = now.images.filter((i) => inlineImageIds(now.html).includes(i.id));
        const count = now.files.length + live.length;
        const total = [...now.files, ...live].reduce((sum, f) => sum + f.size, 0);
        if (count >= MAX_ATTACHMENTS) {
          notify(`${file.name}: A message takes at most ${MAX_ATTACHMENTS} files, images in the text included.`);
          continue;
        }
        if (total + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
          notify(`${file.name}: Files and images together can be at most ${formatBytes(MAX_TOTAL_ATTACHMENT_BYTES)}.`);
          continue;
        }
        setUploading((names) => [...names, file.name]);
        const result = await uploadFile(file);
        if (!mounted.current) return;
        setUploading((names) => {
          const at = names.indexOf(file.name);
          return at < 0 ? names : [...names.slice(0, at), ...names.slice(at + 1)];
        });
        if (!result.ok) {
          notify(result.message);
          continue;
        }
        const inline = asImages && INLINE_IMAGE_TYPES.has(result.data.content_type || file.type);
        // The loop's own view moves on at once, so the next file is counted against this one.
        if (inline && editor && !editor.isDestroyed) {
          staged.current = { ...staged.current, images: [...staged.current.images, result.data] };
          setImages((all) => [...all, result.data]);
          editor
            .chain()
            .focus()
            .setImage({ src: `${ATTACHMENT_URL}${result.data.id}`, alt: result.data.filename })
            .run();
          staged.current = { ...staged.current, html: editor.getHTML() };
        } else {
          staged.current = { ...staged.current, files: [...staged.current.files, result.data] };
          setFiles((all) => [...all, result.data]);
        }
      }
    },
    [editor, notify]
  );
  useEffect(() => {
    addFilesRef.current = addFiles;
  }, [addFiles]);

  const removeFile = (file: EmailAttachment) => {
    setFiles((all) => all.filter((f) => f.id !== file.id));
    void deleteEmailAttachment(file.id);
  };

  const referenced = inlineImageIds(html);
  const liveImages = images.filter((i) => referenced.includes(i.id));
  const orphanIds = images.filter((i) => !referenced.includes(i.id)).map((i) => i.id);
  const attachmentIds = [...files.map((f) => f.id), ...liveImages.map((i) => i.id)];
  const totalBytes = [...files, ...liveImages].reduce((sum, f) => sum + f.size, 0);
  const busy = uploading.length > 0;
  const orphanKey = orphanIds.join(",");
  const idsKey = attachmentIds.join(",");

  useEffect(() => {
    onChangeRef.current({
      html,
      empty,
      uploading: busy,
      attachmentIds: idsKey ? idsKey.split(",") : [],
      attachmentCount: idsKey ? idsKey.split(",").length : 0,
      orphanIds: orphanKey ? orphanKey.split(",") : [],
    });
  }, [html, empty, busy, idsKey, orphanKey]);

  const dropTarget = {
    onDragOver: (event: React.DragEvent) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (event: React.DragEvent) => {
      setDragging(false);
      const list = Array.from(event.dataTransfer.files);
      if (!list.length) return;
      event.preventDefault();
      void addFiles(list, false);
    },
  };

  return (
    <div className="space-y-3">
      <div
        className={cn(
          "rounded-xl border border-input bg-card transition-[box-shadow,border-color] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30"
        )}
      >
        {editor ? (
          <>
            <Toolbar editor={editor} onLink={() => setLinking(true)} onImage={() => imagePicker.current?.click()} />
            <EditorContent editor={editor} />
            <LinkDialog editor={editor} open={linking} onOpenChange={setLinking} />
          </>
        ) : (
          <div className="min-h-56" aria-hidden="true" />
        )}
      </div>
      <input
        ref={imagePicker}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        hidden
        aria-label="Choose images to put in the message"
        onChange={(event) => {
          const list = Array.from(event.target.files ?? []);
          event.target.value = "";
          void addFiles(list, true);
        }}
      />

      <section
        aria-label="Attachments"
        {...dropTarget}
        className={cn(
          "space-y-2 rounded-xl border border-dashed border-input px-3 py-3 transition-colors",
          dragging && "border-ring bg-secondary"
        )}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button type="button" variant="outline" size="sm" onClick={() => filePicker.current?.click()}>
            <Paperclip className="size-4" aria-hidden="true" />
            Attach files
          </Button>
          <input
            ref={filePicker}
            type="file"
            multiple
            hidden
            aria-label="Choose files to attach"
            onChange={(event) => {
              const list = Array.from(event.target.files ?? []);
              event.target.value = "";
              void addFiles(list, false);
            }}
          />
          <p className="text-xs text-muted-foreground">
            or drop them here. {attachmentIds.length} of {MAX_ATTACHMENTS} files · {formatBytes(totalBytes)} of{" "}
            {formatBytes(MAX_TOTAL_ATTACHMENT_BYTES)}
            {liveImages.length > 0 && ` · ${liveImages.length} ${liveImages.length === 1 ? "image" : "images"} in the text`}
          </p>
        </div>
        {files.length > 0 && (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {files.map((file) => (
              <li key={file.id} className="flex items-center justify-between gap-3 px-3 py-1.5 text-sm">
                <span className="flex min-w-0 items-center gap-2">
                  <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{file.filename}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatBytes(file.size)}</span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 shrink-0"
                  aria-label={`Remove ${file.filename}`}
                  onClick={() => removeFile(file)}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {busy && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            Uploading {uploading.join(", ")}…
          </p>
        )}
        {notices.length > 0 && (
          <InlineError title={notices.length === 1 ? "A file wasn't added." : "Some files weren't added."}>
            {notices.map((n) => (
              <span key={n.id} className="block">
                {n.text}
              </span>
            ))}
          </InlineError>
        )}
      </section>
    </div>
  );
}

function Toolbar({ editor, onLink, onImage }: { editor: Editor; onLink: () => void; onImage: () => void }) {
  const bar = useRef<HTMLDivElement>(null);
  const [rovingKey, setRovingKey] = useState("bold");

  const items: ToolbarItem[] = [
    ...ITEMS,
    { key: "link", label: "Link", icon: LinkIcon, active: (e) => e.isActive("link"), run: onLink },
    { key: "image", label: "Insert image", icon: ImageIcon, active: () => false, run: onImage },
    ...HISTORY,
  ];

  const state = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      Object.fromEntries(items.map((item) => [item.key, { on: item.active(e), can: item.can ? item.can(e) : true }])),
  });

  const onKeyDown = (event: React.KeyboardEvent) => {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key) || !bar.current) return;
    const buttons = Array.from(bar.current.querySelectorAll<HTMLButtonElement>("button"));
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    const next =
      event.key === "Home" ? 0
      : event.key === "End" ? buttons.length - 1
      : event.key === "ArrowRight" ? (at + 1) % buttons.length
      : (at - 1 + buttons.length) % buttons.length;
    buttons[next].focus();
  };

  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label="Text formatting"
      aria-orientation="horizontal"
      onKeyDown={onKeyDown}
      className="flex flex-wrap items-center gap-y-1 rounded-t-xl border-b bg-card px-1.5 py-1.5"
    >
      {items.map((item) => {
        const s = state?.[item.key];
        const Icon = item.icon;
        const isToggle = !["undo", "redo", "horizontalRule", "image"].includes(item.key);
        const unavailable = s?.can === false;
        return (
          <span key={item.key} className="contents">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={item.label}
                  aria-pressed={isToggle ? Boolean(s?.on) : undefined}
                  aria-disabled={unavailable || undefined}
                  tabIndex={item.key === rovingKey ? 0 : -1}
                  onFocus={() => setRovingKey(item.key)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (!unavailable) item.run(editor);
                  }}
                  className={cn(
                    "inline-flex size-10 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:bg-transparent sm:size-8",
                    s?.on && "bg-secondary text-primary hover:bg-secondary hover:text-primary"
                  )}
                >
                  <Icon className="size-4" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{item.label}</TooltipContent>
            </Tooltip>
            {GROUP_ENDS.has(item.key) && <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />}
          </span>
        );
      })}
    </div>
  );
}

/** Turns what was typed into an address a mail can carry, or null. */
export function mailLink(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  if (MAIL_LINK.test(text)) return text;
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(text)) return `mailto:${text}`;
  if (BARE_DOMAIN.test(text)) return `https://${text}`;
  return null;
}

/** The link dialog: set, change or remove the address of the selected text. */
function LinkDialog({
  editor,
  open,
  onOpenChange,
}: {
  editor: Editor;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={() => !editor.isDestroyed && editor.commands.focus()}>
        {open && <LinkForm editor={editor} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function LinkForm({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const existing = editor.isActive("link") ? String(editor.getAttributes("link").href ?? "") : "";
  const needsText = !editor.isActive("link") && editor.state.selection.empty;
  const [href, setHref] = useState(existing);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const apply = (event: React.FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const address = mailLink(href);
    if (!address) {
      setError("Use an https:// address or an email address.");
      return;
    }
    if (needsText) {
      const label = text.trim() || address.replace(/^mailto:/, "");
      editor
        .chain()
        .focus()
        .insertContent({ type: "text", text: label, marks: [{ type: "link", attrs: { href: address } }] })
        .run();
    } else {
      editor.chain().focus().extendMarkRange("link").setLink({ href: address }).run();
    }
    onClose();
  };

  const remove = () => {
    editor.chain().focus().extendMarkRange("link").unsetLink().run();
    onClose();
  };

  return (
    <form onSubmit={apply} noValidate className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{existing ? "Edit link" : "Add a link"}</DialogTitle>
        <DialogDescription>
          {needsText ? "Type the words readers will click, and where they lead." : "Where the selected text leads."}
        </DialogDescription>
      </DialogHeader>
      {needsText && (
        <div className="space-y-1.5">
          <Label htmlFor="email-link-text" className="text-xs text-muted-foreground">
            Link text
          </Label>
          <Input id="email-link-text" value={text} autoComplete="off" onChange={(e) => setText(e.target.value)} />
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="email-link-href" className="text-xs text-muted-foreground">
          Address
        </Label>
        <Input
          id="email-link-href"
          value={href}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="https://example.org"
          aria-invalid={error ? true : undefined}
          onChange={(e) => {
            setHref(e.target.value);
            setError(null);
          }}
        />
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        {existing && (
          <Button type="button" variant="outline" className="min-h-10 sm:mr-auto sm:min-h-9" onClick={remove}>
            Remove link
          </Button>
        )}
        <Button type="button" variant="outline" className="min-h-10 sm:min-h-9" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" className="min-h-10 sm:min-h-9">
          {existing ? "Update link" : "Add link"}
        </Button>
      </DialogFooter>
    </form>
  );
}
