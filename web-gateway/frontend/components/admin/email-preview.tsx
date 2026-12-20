"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InlineError } from "@/components/admin/admin-states";
import { MailFrame } from "@/components/admin/email-frame";
import { previewAdminEmail } from "@/lib/admin/actions";
import { failureCopy, formatBytes } from "@/lib/admin/email-form";
import type { EmailLayout, EmailPreview } from "@/lib/admin/types";
import type { ActionFailure } from "@/lib/jobs/types";

type Load = { kind: "loading" } | { kind: "ready"; data: EmailPreview } | { kind: "error"; failure: ActionFailure };

function Choice({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`rounded-lg px-2.5 py-1 text-xs font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
        on ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

function Segmented({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded-xl bg-muted p-0.5">
      {children}
    </div>
  );
}

type PreviewProps = {
  from: string;
  recipients: string[];
  subject: string;
  html: string;
  layout: EmailLayout;
  /** Ids of the files that would go along. */
  attachmentIds: string[];
};

/** The dialog's content. It exists only while the dialog is open, so each opening starts from "Building…" and asks again. */
function PreviewBody({ from, recipients, subject, html, layout, attachmentIds }: PreviewProps) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [view, setView] = useState<"email" | "text">("email");
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    let live = true;
    void previewAdminEmail({ subject, html, layout, attachments: attachmentIds }).then((result) => {
      if (!live) return;
      setLoad(result.ok ? { kind: "ready", data: result.data } : { kind: "error", failure: result });
    });
    return () => {
      live = false;
    };
  }, [subject, html, layout, attachmentIds]);

  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">From</dt>
        <dd className="[overflow-wrap:anywhere]">{from || "—"}</dd>
        <dt className="text-muted-foreground">To</dt>
        <dd className="[overflow-wrap:anywhere]">
          {recipients.length === 0
            ? "No address yet"
            : recipients.length > 3
              ? `${recipients.slice(0, 3).join(", ")} and ${recipients.length - 3} more`
              : recipients.join(", ")}
        </dd>
        <dt className="text-muted-foreground">Subject</dt>
        <dd className="[overflow-wrap:anywhere]">
          {load.kind === "ready" ? load.data.subject : subject.trim() || "(no subject)"}
        </dd>
      </dl>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented label="Version">
          <Choice on={view === "email"} onClick={() => setView("email")}>
            Email
          </Choice>
          <Choice on={view === "text"} onClick={() => setView("text")}>
            Plain text
          </Choice>
        </Segmented>
        {view === "email" && (
          <Segmented label="Width">
            <Choice on={!narrow} onClick={() => setNarrow(false)}>
              Desktop
            </Choice>
            <Choice on={narrow} onClick={() => setNarrow(true)}>
              Phone
            </Choice>
          </Segmented>
        )}
      </div>

      {load.kind === "loading" && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          Building the preview…
        </p>
      )}
      {load.kind === "error" && (
        <InlineError title={failureCopy(load.failure).title}>{failureCopy(load.failure).body}</InlineError>
      )}
      {load.kind === "ready" && view === "email" && <MailFrame html={load.data.html} narrow={narrow} />}
      {load.kind === "ready" && (
        <section aria-label="Attachments" className="space-y-1.5">
          <h3 className="text-sm font-semibold">Attachments ({load.data.attachments.length})</h3>
          {load.data.attachments.length === 0 ? (
            <p className="text-xs text-muted-foreground">No files go along with this message.</p>
          ) : (
            <>
              <ul className="divide-y divide-border rounded-xl border border-border">
                {load.data.attachments.map((file) => (
                  <li key={file.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{file.filename}</span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {formatBytes(file.size)}
                      {file.inline && " · shown in the text"}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">
                Every address gets these files. They are checked here the way the send checks them.
              </p>
            </>
          )}
        </section>
      )}
      {load.kind === "ready" && view === "text" && (
        <>
          <pre
            aria-label="The plain-text version"
            className="max-h-[28rem] overflow-auto rounded-xl border border-border bg-muted/40 p-3 font-sans text-sm whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {load.data.text}
          </pre>
          <p className="text-xs text-muted-foreground">
            Sent along with the formatted email, for mail programs that show text only.
          </p>
        </>
      )}
    </>
  );
}

/**
 * What the message will look like to the people who get it: the email as the
 * backend builds it for sending (so the layout, the sanitizing and the text
 * part are the real ones), in a frame that can do nothing. Nothing is sent and
 * no quota is used.
 */
export function EmailPreviewDialog({
  open,
  onOpenChange,
  ...props
}: PreviewProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Preview</DialogTitle>
          <DialogDescription>
            How the email will look when it arrives. Nothing is sent and no quota is used.
          </DialogDescription>
        </DialogHeader>
        <PreviewBody {...props} />
      </DialogContent>
    </Dialog>
  );
}
