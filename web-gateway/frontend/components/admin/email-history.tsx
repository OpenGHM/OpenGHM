"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Loader2, Paperclip, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TableHead, TableRow } from "@/components/ui/table";
import { EmptyState, InlineError } from "@/components/admin/admin-states";
import {
  StackedBody,
  StackedCell,
  StackedHeader,
  StackedRow,
  StackedTable,
} from "@/components/admin/stacked-table";
import { TimeStamp } from "@/components/common/time-stamp";
import { fetchEmailHistory, fetchEmailHistoryDetail } from "@/lib/admin/actions";
import { MessageFrame, attachmentSrc } from "@/components/admin/email-frame";
import { eventInfo, failureCopy, formatBytes, type EventTone } from "@/lib/admin/email-form";
import type { EmailHistoryDetail, EmailHistoryItem } from "@/lib/admin/types";
import type { ActionFailure } from "@/lib/jobs/types";

const TONE: Record<EventTone, string> = {
  good: "bg-success/10 text-success border-success/25",
  bad: "bg-destructive/10 text-destructive-text border-destructive/25",
  warn: "bg-warning/10 text-warning border-warning/25",
  neutral: "bg-muted text-muted-foreground border-border",
};

export function StatusBadge({ event, count }: { event: string | null; count?: number }) {
  const { label, tone } = eventInfo(event);
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONE[tone]}`}>
      {label}
      {count !== undefined && <span className="tabular-nums">{count}</span>}
    </span>
  );
}

/** The statuses of a message's recipients, each with how many have it. */
function StatusSummary({ counts }: { counts: Record<string, number> }) {
  const entries = Object.entries(counts);
  const single = entries.length === 1 ? entries[0] : null;
  return (
    <span className="flex flex-wrap gap-1.5">
      {single ? (
        <StatusBadge event={single[0] === "unknown" ? null : single[0]} />
      ) : (
        entries.map(([event, count]) => (
          <StatusBadge key={event} event={event === "unknown" ? null : event} count={count} />
        ))
      )}
    </span>
  );
}

function Detail({ id }: { id: string }) {
  const [detail, setDetail] = useState<EmailHistoryDetail | null>(null);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [busy, setBusy] = useState(true);
  const mounted = useRef(true);

  const load = useCallback(
    async (refresh: boolean) => {
      setBusy(true);
      const result = await fetchEmailHistoryDetail(id, refresh);
      if (!mounted.current) return;
      if (result.ok) {
        setDetail(result.data);
        setFailure(null);
      } else {
        setFailure(result);
      }
      setBusy(false);
    },
    [id]
  );

  useEffect(() => {
    mounted.current = true;
    // The stored answer first, so the text shows at once; then Resend's.
    void fetchEmailHistoryDetail(id, false).then((stored) => {
      if (!mounted.current) return;
      if (stored.ok) setDetail(stored.data);
      else setFailure(stored);
      setBusy(false);
      if (stored.ok) void load(true);
    });
    return () => {
      mounted.current = false;
    };
  }, [id, load]);

  if (failure && !detail) {
    return <InlineError title={failureCopy(failure).title}>{failureCopy(failure).body}</InlineError>;
  }
  if (!detail) return <p className="text-sm text-muted-foreground">Loading…</p>;

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">From</dt>
        <dd className="[overflow-wrap:anywhere]">{detail.sender}</dd>
        <dt className="text-muted-foreground">Sent</dt>
        <dd>
          <TimeStamp value={detail.sent_at} />
        </dd>
        <dt className="text-muted-foreground">Sent by</dt>
        <dd className="[overflow-wrap:anywhere]">
          {detail.actor_name || detail.actor_email || detail.actor_id ? (
            <>
              {detail.actor_name && <span className="font-medium">{detail.actor_name}</span>}
              {detail.actor_email && (
                <span className={detail.actor_name ? "text-muted-foreground" : undefined}>
                  {detail.actor_name ? ` · ${detail.actor_email}` : detail.actor_email}
                </span>
              )}
              {!detail.actor_name && !detail.actor_email && detail.actor_id}
            </>
          ) : (
            <span className="text-muted-foreground">Unknown account</span>
          )}
        </dd>
        <dt className="text-muted-foreground">Layout</dt>
        <dd>{detail.layout === "plain" ? "Plain: the message alone" : "OpenGHM layout"}</dd>
      </dl>

      <section aria-label="Recipients" className="space-y-1.5">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">
            To ({detail.recipients.length})
          </h3>
          <Button type="button" variant="outline" size="sm" onClick={() => void load(true)} disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="size-4" aria-hidden="true" />}
            Check delivery
          </Button>
        </div>
        <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-xl border border-border">
          {detail.recipients.map((r) => (
            <li key={r.resend_id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 [overflow-wrap:anywhere]">{r.address}</span>
              <StatusBadge event={r.last_event} />
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          {detail.status_checked_at ? (
            <>
              Delivery checked with Resend <TimeStamp value={detail.status_checked_at} format="relative" />.
            </>
          ) : (
            "Delivery has not been checked with Resend yet."
          )}{" "}
          Delivered means the receiving mail server accepted it, not that it reached the inbox.
        </p>
        {failure && <InlineError title={failureCopy(failure).title}>{failureCopy(failure).body}</InlineError>}
      </section>

      <section aria-label="Message" className="space-y-1.5">
        <h3 className="text-sm font-semibold">Message</h3>
        {detail.html ? (
          <MessageFrame html={detail.html} />
        ) : (
          <pre className="max-h-72 overflow-auto rounded-xl border border-border bg-muted/40 p-3 font-sans text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
            {detail.body}
          </pre>
        )}
      </section>

      {detail.attachments.length > 0 && (
        <section aria-label="Attachments" className="space-y-1.5">
          <h3 className="text-sm font-semibold">Attachments ({detail.attachments.length})</h3>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {detail.attachments.map((file) => (
              <li key={file.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {file.filename}{" "}
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {formatBytes(file.size)}
                    {file.inline && " · in the text"}
                  </span>
                </span>
                <a
                  href={attachmentSrc(file.id)}
                  download={file.filename}
                  aria-label={`Download ${file.filename}`}
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <Download className="size-4" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function EmailHistory({ reloadKey }: { reloadKey: number }) {
  const [items, setItems] = useState<EmailHistoryItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [open, setOpen] = useState<EmailHistoryItem | null>(null);
  const mounted = useRef(true);

  const apply = useCallback((result: Awaited<ReturnType<typeof fetchEmailHistory>>) => {
    if (!mounted.current) return false;
    if (result.ok) {
      setItems(result.data.items);
      setHasMore(result.data.has_more);
      setRefreshError(result.data.refresh_error);
      setFailure(null);
    } else {
      setFailure(result);
    }
    return result.ok;
  }, []);

  const refresh = useCallback(async () => {
    setBusy(true);
    apply(await fetchEmailHistory({ refresh: true }));
    if (mounted.current) setBusy(false);
  }, [apply]);

  useEffect(() => {
    mounted.current = true;
    // What is stored first, so the list shows at once; then Resend is asked
    // how the undecided messages stand.
    void fetchEmailHistory().then((stored) => {
      if (!apply(stored)) {
        if (mounted.current) setBusy(false);
        return;
      }
      void fetchEmailHistory({ refresh: true }).then((fresh) => {
        apply(fresh);
        if (mounted.current) setBusy(false);
      });
    });
    return () => {
      mounted.current = false;
    };
  }, [apply, reloadKey]);

  const older = async () => {
    if (!items?.length) return;
    setBusy(true);
    const result = await fetchEmailHistory({ before: items[items.length - 1].sent_at });
    if (mounted.current) {
      if (result.ok) {
        setItems([...items, ...result.data.items]);
        setHasMore(result.data.has_more);
      } else {
        setFailure(result);
      }
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div className="space-y-1.5">
          <CardTitle>Sent messages</CardTitle>
          <CardDescription>
            What was sent from this page and whether Resend reports it delivered. Select one to read it.
          </CardDescription>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={busy} aria-label="Refresh delivery status">
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="size-4" aria-hidden="true" />}
          Refresh
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {failure && <InlineError title={failureCopy(failure).title}>{failureCopy(failure).body}</InlineError>}
        {refreshError && (
          <InlineError title="Couldn't check delivery with Resend.">
            {refreshError} The status shown is the last one stored.
          </InlineError>
        )}
        {items && items.length === 0 && (
          <EmptyState title="Nothing sent yet.">Messages you send from this page will be listed here.</EmptyState>
        )}
        {items && items.length > 0 && (
          <StackedTable>
            <StackedHeader>
              <TableRow>
                <TableHead>Subject</TableHead>
                <TableHead>From</TableHead>
                <TableHead>To</TableHead>
                <TableHead>Sent</TableHead>
                <TableHead>Delivery</TableHead>
              </TableRow>
            </StackedHeader>
            <StackedBody>
              {items.map((item) => (
                <StackedRow key={item.id}>
                  <StackedCell className="max-w-xs font-medium">
                    <button
                      type="button"
                      onClick={() => setOpen(item)}
                      className="text-left text-primary underline-offset-2 hover:underline focus-visible:underline max-sm:min-h-10 [overflow-wrap:anywhere]"
                    >
                      {item.subject}
                    </button>
                    {item.attachment_count > 0 && (
                      <span className="ml-2 inline-flex items-center gap-1 align-middle text-xs font-normal text-muted-foreground">
                        <Paperclip className="size-3.5" aria-hidden="true" />
                        <span aria-hidden="true">{item.attachment_count}</span>
                        <span className="sr-only">
                          {item.attachment_count} {item.attachment_count === 1 ? "attachment" : "attachments"}
                        </span>
                      </span>
                    )}
                  </StackedCell>
                  <StackedCell label="From" className="[overflow-wrap:anywhere]">{item.sender}</StackedCell>
                  <StackedCell label="To">
                    {item.recipient_count} {item.recipient_count === 1 ? "address" : "addresses"}
                  </StackedCell>
                  <StackedCell label="Sent" className="whitespace-nowrap">
                    <TimeStamp value={item.sent_at} />
                  </StackedCell>
                  <StackedCell label="Delivery">
                    <StatusSummary counts={item.status_counts} />
                  </StackedCell>
                </StackedRow>
              ))}
            </StackedBody>
          </StackedTable>
        )}
        {hasMore && (
          <Button type="button" variant="outline" onClick={() => void older()} disabled={busy}>
            Show older
          </Button>
        )}
      </CardContent>

      <Dialog open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="[overflow-wrap:anywhere]">{open?.subject}</DialogTitle>
            <DialogDescription>A message sent from the console.</DialogDescription>
          </DialogHeader>
          {open && <Detail key={open.id} id={open.id} />}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
