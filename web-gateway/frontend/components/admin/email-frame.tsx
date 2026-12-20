"use client";

import { useEffect, useState } from "react";
import { ATTACHMENT_URL } from "@/lib/admin/email-form";

/** A page for the sandboxed frame: readable type, nothing loaded from anywhere but the images handed in as data. */
const FRAME_STYLE =
  "body{margin:0;padding:14px 16px;font:14px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1c2333;background:#fff;overflow-wrap:anywhere}" +
  "img{max-width:100%;height:auto;border-radius:6px}a{color:#1d5fa8}h1,h2,h3{line-height:1.3}" +
  "blockquote{margin:12px 0;padding:6px 14px;background:#f1f4f8;border-radius:8px}pre{overflow:auto;padding:10px;background:#f1f4f8;border-radius:8px}" +
  "code{font-family:ui-monospace,Menlo,monospace;font-size:.9em}hr{border:0;border-top:1px solid #d9dee7}";

/** Where the message's pictures are read from: `cid:<id>` in the stored text, the attachment's address for the page. */
export function attachmentSrc(id: string): string {
  return `${ATTACHMENT_URL}${id}`;
}

/** The ids of the pictures a stored message shows (`cid:` references). */
function cidIds(html: string): string[] {
  return Array.from(new Set(Array.from(html.matchAll(/\bcid:([0-9a-f]{24})/gi), (m) => m[1])));
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** A picture bigger than this is shrunk for the preview: base64 of a phone photo makes a frame that takes seconds to show. */
const SHRINK_ABOVE_BYTES = 400_000;
const SHRINK_TO_PIXELS = 1280;

/**
 * The picture as the preview shows it: the file itself when it is small, a copy
 * no wider than `SHRINK_TO_PIXELS` when it is large (the mail carries the original).
 * Animated and unusual types are left whole. `reduced` says a copy was made.
 */
async function forPreview(blob: Blob): Promise<{ url: string; reduced: boolean }> {
  const shrinkable = ["image/jpeg", "image/png", "image/webp"].includes(blob.type);
  if (blob.size > SHRINK_ABOVE_BYTES && shrinkable && typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      const scale = Math.min(1, SHRINK_TO_PIXELS / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const small = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, blob.type === "image/png" ? "image/png" : "image/jpeg", 0.85)
      );
      if (small && small.size < blob.size) return { url: await blobToDataUrl(small), reduced: true };
    } catch {
      // Fall through to the file as it is.
    }
  }
  return { url: await blobToDataUrl(blob), reduced: false };
}

type Pictures = {
  /** Data URLs by attachment id. */
  byId: Record<string, string>;
  /** How many of the pictures could not be read at all. */
  missing: number;
  /** True while some of the pictures the message shows are still being read. */
  loading: boolean;
  /** True when a large picture is shown smaller than it is sent. */
  reduced: boolean;
};

/** The pictures of a message (`cid:` references), read with the admin's session and handed back as data URLs by id. */
function usePictures(html: string): Pictures {
  const [done, setDone] = useState<{
    html: string;
    byId: Record<string, string>;
    reduced: boolean;
    missing: number;
  } | null>(null);
  const wanted = cidIds(html).length;

  useEffect(() => {
    let live = true;
    const ids = cidIds(html);
    void Promise.all(
      ids.map(async (id) => {
        try {
          const res = await fetch(attachmentSrc(id), { cache: "no-store" });
          if (!res.ok) return null;
          return [id, await forPreview(await res.blob())] as const;
        } catch {
          return null;
        }
      })
    ).then((found) => {
      if (!live) return;
      const ok = found.filter((f): f is NonNullable<typeof f> => f !== null);
      setDone({
        html,
        byId: Object.fromEntries(ok.map(([id, picture]) => [id, picture.url])),
        reduced: ok.some(([, picture]) => picture.reduced),
        missing: found.length - ok.length,
      });
    });
    return () => {
      live = false;
    };
  }, [html]);

  const current = done?.html === html ? done : null;
  return {
    byId: current?.byId ?? {},
    missing: current?.missing ?? 0,
    loading: wanted > 0 && current === null,
    reduced: current?.reduced ?? false,
  };
}

/** Shown where a picture could not be read, so a missing picture is a visible gap and not blank space. */
const MISSING_PICTURE =
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><rect width="320" height="120" fill="#f1f4f8" stroke="#c7ced9" stroke-dasharray="6 4"/>' +
      '<text x="160" y="66" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#5b6575">Picture could not be loaded</text></svg>'
  );

function withPictures(html: string, pictures: Record<string, string>): string {
  return html.replace(/\bcid:([0-9a-f]{24})/gi, (_all, id: string) => pictures[id] ?? MISSING_PICTURE);
}

function MissingNote({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <p role="alert" className="text-xs text-destructive-text">
      {count === 1 ? "A picture" : `${count} pictures`} in the message could not be loaded here. If it shows as a gap, upload it
      again.
    </p>
  );
}

const FRAME_POLICY =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'\">";

/**
 * The message as the recipient saw it, in a frame that can do nothing: no
 * scripts, no forms, no same-origin access (`sandbox=""`), and a policy that
 * loads only inline images. A sandboxed frame has no origin, so the browser
 * would not send the admin's session with its picture requests; the pictures
 * are read here, with the session, and handed in as data.
 */
export function MessageFrame({ html }: { html: string }) {
  const { byId: pictures, loading, missing } = usePictures(html);
  const doc =
    "<!doctype html><html><head><meta charset=\"utf-8\">" +
    FRAME_POLICY +
    `<style>${FRAME_STYLE}</style></head><body>${withPictures(html, pictures)}</body></html>`;
  return (
    <>
      {loading ? (
        <p
          role="status"
          className="flex h-80 w-full items-center justify-center rounded-xl border border-border bg-white text-xs text-muted-foreground"
        >
          Loading the pictures…
        </p>
      ) : (
        <iframe
          // Made once, with its final text: a frame whose text is swapped while a dialog is still opening can stay blank.
          key={doc.length}
          title="The message as it was sent"
          sandbox=""
          srcDoc={doc}
          className="h-80 w-full rounded-xl border border-border bg-white"
        />
      )}
      <MissingNote count={missing} />
    </>
  );
}

/**
 * A whole email document, as the backend built it (layout and all), in the
 * same kind of frame as `MessageFrame`. `narrow` shows it at a phone's width.
 */
export function MailFrame({ html, narrow = false }: { html: string; narrow?: boolean }) {
  const { byId, loading, reduced, missing } = usePictures(html);
  const doc = withPictures(html, byId).replace(/<head[^>]*>/i, (open) => `${open}${FRAME_POLICY}`);
  return (
    <>
      {loading ? (
        <p
          role="status"
          className="flex h-[28rem] w-full items-center justify-center rounded-xl border border-border bg-white text-xs text-muted-foreground"
        >
          Loading the pictures…
        </p>
      ) : (
        <iframe
          // Made once, with its final text: a frame whose text is swapped while a dialog is still opening can stay blank.
          key={`${doc.length}:${narrow}`}
          title="The email as it will be received"
          sandbox=""
          srcDoc={doc}
          className={`mx-auto h-[28rem] rounded-xl border border-border bg-white ${narrow ? "w-[375px] max-w-full" : "w-full"}`}
        />
      )}
      <MissingNote count={missing} />
      {reduced && (
        <p className="text-xs text-muted-foreground">
          Large pictures are shown smaller here to keep the preview quick. They are sent as they are.
        </p>
      )}
    </>
  );
}
