"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eye, Loader2, RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatPercent } from "@/components/admin/anvil-scratch-card";
import { InlineError } from "@/components/admin/admin-states";
import { ConfirmActionDialog } from "@/components/admin/confirm-action-dialog";
import { TimeStamp } from "@/components/common/time-stamp";
import { EmailHistory } from "@/components/admin/email-history";
import { EMPTY_MESSAGE, EmailMessage, type MessageValue } from "@/components/admin/email-editor";
import { EmailPreviewDialog } from "@/components/admin/email-preview";
import { deleteEmailAttachment, fetchEmailSenders, fetchEmailUsage, sendAdminEmail } from "@/lib/admin/actions";
import { failureCopy, MAX_RECIPIENTS, parseRecipients } from "@/lib/admin/email-form";
import type { EmailLayout, EmailQuotaWindow, EmailSendFailure, EmailUsageResponse } from "@/lib/admin/types";
import type { ActionFailure } from "@/lib/jobs/types";
import { formatCount } from "@/lib/workspace/format";

const SUBJECT_MAX = 200;

const LAYOUTS: { value: EmailLayout; title: string; hint: string }[] = [
  {
    value: "branded",
    title: "OpenGHM layout",
    hint: "The gateway's header, the subject as a heading, and a white card. The same as the account emails.",
  },
  {
    value: "plain",
    title: "Plain",
    hint: "Only your message on a white page, like an email you wrote in your own mail program.",
  },
];

type Load =
  | { kind: "loading" }
  | { kind: "ready"; data: EmailUsageResponse }
  | { kind: "error"; failure: ActionFailure };

function windowText(w: EmailQuotaWindow): string {
  return w.limit === null
    ? `${formatCount(w.used)} used · no limit`
    : `${formatCount(w.used)} of ${formatCount(w.limit)} used · ${formatCount(w.remaining ?? 0)} left`;
}

function QuotaMeter({ label, window }: { label: string; window: EmailQuotaWindow }) {
  const fraction = window.limit ? window.used / window.limit : 0;
  const alert = window.limit !== null && fraction >= 0.9;
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-foreground">{label}</span>
        {window.limit === null ? (
          <span className="tabular-nums text-muted-foreground">{windowText(window)}</span>
        ) : (
          <span className="tabular-nums text-muted-foreground">
            <span className="font-semibold text-foreground">{formatCount(window.used)}</span> / {formatCount(window.limit)}
          </span>
        )}
      </div>
      {window.limit !== null && (
        <div
          role="progressbar"
          aria-label={`${label} used`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(Math.min(100, fraction * 100))}
          aria-valuetext={`${windowText(window)}, ${formatPercent(fraction)}`}
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          <div
            className={`h-full rounded-full motion-safe:transition-[width] ${alert ? "bg-destructive" : "bg-primary"}`}
            style={{ width: `${Math.min(100, fraction * 100)}%` }}
          />
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {window.limit !== null && <>{formatCount(window.remaining ?? 0)} left · </>}
        resets <TimeStamp value={window.resets_at} />
      </p>
    </div>
  );
}

function QuotaCard({ load, onRefresh }: { load: Load; onRefresh: () => void }) {
  return (
    <section
      aria-label="Resend quota"
      className="flex flex-wrap items-start gap-x-8 gap-y-3 rounded-2xl border bg-card px-4 py-3"
    >
      <div className="flex w-full items-center justify-between gap-3 sm:w-auto sm:flex-col sm:items-start sm:gap-0.5">
        <h2
          className="text-sm font-semibold"
          title="Sent and received mail both count, and each address is one email. The daily window is a UTC day."
        >
          Resend quota
        </h2>
        {load.kind === "ready" && (
          <p className="text-xs text-muted-foreground">
            <TimeStamp value={load.data.checked_at} format="relative" />
          </p>
        )}
      </div>
      <div className="min-w-0 flex-1">
        {load.kind === "loading" && <p className="text-sm text-muted-foreground">Reading the quota from Resend…</p>}
        {load.kind === "error" && (
          <InlineError title={failureCopy(load.failure).title}>{failureCopy(load.failure).body}</InlineError>
        )}
        {load.kind === "ready" && (
          <div className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
            <QuotaMeter label="Today" window={load.data.daily} />
            <QuotaMeter label="This month" window={load.data.monthly} />
          </div>
        )}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8"
        onClick={onRefresh}
        disabled={load.kind === "loading"}
        aria-label="Refresh the quota"
      >
        {load.kind === "loading" ? (
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <RefreshCw className="size-4" aria-hidden="true" />
        )}
      </Button>
    </section>
  );
}

/** The quota as it will read once `sent` more emails count against it. */
function bump(window: EmailQuotaWindow, sent: number): EmailQuotaWindow {
  return {
    ...window,
    used: window.used + sent,
    sent: window.sent + sent,
    remaining: window.remaining === null ? null : Math.max(0, window.remaining - sent),
  };
}

/** When to read the quota again after a send. Resend's count can trail a send by a few seconds. */
export const SETTLE_DELAYS_MS = [0, 3000, 8000];

/** The most the quota allows right now, or null when it has no cap or is unknown. */
function allowance(load: Load): number | null {
  if (load.kind !== "ready") return null;
  const left = [load.data.daily.remaining, load.data.monthly.remaining].filter((n): n is number => n !== null);
  return left.length ? Math.min(...left) : null;
}

export function EmailConsole() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState<MessageValue>(EMPTY_MESSAGE);
  // Changing it remounts the editor and its attachments: a fresh message.
  const [composerKey, setComposerKey] = useState(0);
  const [unsent, setUnsent] = useState<EmailSendFailure[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [layout, setLayout] = useState<EmailLayout>("branded");
  const [lastSent, setLastSent] = useState<number | null>(null);
  const [senders, setSenders] = useState<string[]>([]);
  const [sender, setSender] = useState("");
  const [sendersFailure, setSendersFailure] = useState<ActionFailure | null>(null);
  const [historyKey, setHistoryKey] = useState(0);

  const mounted = useRef(true);
  const latest = useRef<EmailUsageResponse | null>(null);
  const sentCount = useRef(0);
  const sendFailures = useRef<EmailSendFailure[]>([]);

  const apply = useCallback((result: Awaited<ReturnType<typeof fetchEmailUsage>>) => {
    if (!mounted.current) return;
    latest.current = result.ok ? result.data : null;
    setLoad(result.ok ? { kind: "ready", data: result.data } : { kind: "error", failure: result });
  }, []);

  useEffect(() => {
    mounted.current = true;
    void fetchEmailUsage().then(apply);
    void fetchEmailSenders().then((result) => {
      if (!mounted.current) return;
      if (result.ok) {
        setSenders(result.data.senders);
        setSender(result.data.default);
      } else {
        setSendersFailure(result);
      }
    });
    return () => {
      mounted.current = false;
    };
  }, [apply]);

  const refresh = useCallback(async () => {
    setLoad({ kind: "loading" });
    apply(await fetchEmailUsage());
  }, [apply]);

  // After a send: show the new count at once, then read it from Resend until
  // Resend has caught up, so the number never steps back to the old one.
  const settleQuota = useCallback(
    async (sent: number) => {
      const before = latest.current;
      if (!before) {
        await refresh();
        return;
      }
      const expected = { daily: before.daily.used + sent, monthly: before.monthly.used + sent };
      const optimistic = { ...before, daily: bump(before.daily, sent), monthly: bump(before.monthly, sent) };
      latest.current = optimistic;
      setLoad({ kind: "ready", data: optimistic });
      for (const [i, delay] of SETTLE_DELAYS_MS.entries()) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        if (!mounted.current) return;
        const result = await fetchEmailUsage();
        if (!mounted.current || !result.ok) return;
        const caughtUp = result.data.daily.used >= expected.daily && result.data.monthly.used >= expected.monthly;
        if (caughtUp || i === SETTLE_DELAYS_MS.length - 1) {
          apply(result);
          return;
        }
      }
    },
    [apply, refresh]
  );

  const { valid, invalid } = useMemo(() => parseRecipients(to), [to]);
  const left = allowance(load);
  const overQuota = left !== null && valid.length > left;
  const problem =
    invalid.length > 0
      ? `Not an email address: ${invalid.slice(0, 3).join(", ")}${invalid.length > 3 ? ` and ${invalid.length - 3} more` : ""}.`
      : valid.length > MAX_RECIPIENTS
        ? `At most ${MAX_RECIPIENTS} addresses at a time.`
        : overQuota
          ? `${valid.length} addresses, but only ${left} left in the quota.`
          : null;
  const canSend =
    sender !== "" && valid.length > 0 && subject.trim() !== "" && !message.empty && !message.uploading && !problem;
  // A preview needs only something to show: the addresses and the subject can still be blank.
  const canPreview = !message.empty && !message.uploading;

  return (
    <div className="space-y-6">
      <QuotaCard load={load} onRefresh={refresh} />

      <Card>
        <CardHeader>
          <CardTitle>Send a message</CardTitle>
          <CardDescription>
            Each address gets its own copy, so nobody sees the others. Choose the layout, and use Preview to see what
            people will get. It is written to the audit log.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (canSend) setConfirming(true);
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="email-from">From</Label>
              <select
                id="email-from"
                value={sender}
                onChange={(event) => setSender(event.target.value)}
                disabled={senders.length === 0}
                className="h-10 w-full rounded-xl border border-input bg-card px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-50 md:text-sm dark:bg-input/30"
              >
                {senders.map((address) => (
                  <option key={address} value={address}>
                    {address}
                  </option>
                ))}
              </select>
              {sendersFailure ? (
                <p className="text-xs text-destructive">{failureCopy(sendersFailure).body}</p>
              ) : (
                <p className="text-xs text-muted-foreground">Replies go to the person this address is forwarded to.</p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="email-to">To</Label>
              <textarea
                id="email-to"
                value={to}
                onChange={(event) => setTo(event.target.value)}
                rows={3}
                placeholder="ada@example.org, bo@example.org"
                aria-invalid={problem !== null && to.trim() !== ""}
                aria-describedby="email-to-hint"
                className="w-full rounded-xl border border-input bg-card px-3.5 py-2 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-invalid:border-destructive md:text-sm dark:bg-input/30"
              />
              <p id="email-to-hint" className={`text-xs ${problem ? "text-destructive" : "text-muted-foreground"}`}>
                {problem ??
                  (valid.length === 0
                    ? `Separate addresses with commas, spaces or new lines. Up to ${MAX_RECIPIENTS}.`
                    : `${valid.length} ${valid.length === 1 ? "address" : "addresses"}, ${valid.length} of the quota.`)}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="email-subject">Subject</Label>
              <Input
                id="email-subject"
                value={subject}
                maxLength={SUBJECT_MAX}
                onChange={(event) => setSubject(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label id="email-message-label">Message</Label>
              <EmailMessage
                key={composerKey}
                onChange={setMessage}
                labelledBy="email-message-label"
                describedBy="email-body-hint"
              />
              <p id="email-body-hint" className="text-xs text-muted-foreground">
                Paste formatted text, or drag in images and files. Tables and colours are not kept. Images in the text
                and attached files count together toward 10 files and 10 MiB.
              </p>
            </div>
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium leading-none">Layout</legend>
              <div className="grid gap-2 pt-1.5 sm:grid-cols-2">
                {LAYOUTS.map((option) => (
                  <label
                    key={option.value}
                    className={`flex cursor-pointer gap-3 rounded-xl border bg-card p-3 text-sm has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/30 ${
                      layout === option.value ? "border-primary ring-1 ring-primary" : "border-input hover:bg-accent/40"
                    }`}
                  >
                    <input
                      type="radio"
                      name="email-layout"
                      value={option.value}
                      checked={layout === option.value}
                      onChange={() => setLayout(option.value)}
                      className="mt-0.5 size-4 accent-[var(--primary)]"
                    />
                    <span className="min-w-0">
                      <span className="block font-medium">{option.title}</span>
                      <span className="block text-xs text-muted-foreground">{option.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="outline" disabled={!canPreview} onClick={() => setPreviewing(true)}>
                <Eye className="size-4" aria-hidden="true" />
                Preview
              </Button>
              <Button type="submit" disabled={!canSend}>
                <Send className="size-4" aria-hidden="true" />
                Send…
              </Button>
              {lastSent !== null && (
                <p role="status" className="text-sm text-muted-foreground">
                  Sent {lastSent} {lastSent === 1 ? "email" : "emails"}.
                </p>
              )}
            </div>
            {unsent.length > 0 && (
              <InlineError
                title={`${unsent.length} ${unsent.length === 1 ? "address" : "addresses"} did not get the message.`}
              >
                <span className="block">The rest went out. The addresses below are back in To, so Send tries them again.</span>
                {unsent.map((failure) => (
                  <span key={failure.address} className="block [overflow-wrap:anywhere]">
                    {failure.address}: {failure.message}
                  </span>
                ))}
              </InlineError>
            )}
          </form>
        </CardContent>
      </Card>

      <EmailHistory reloadKey={historyKey} />

      <EmailPreviewDialog
        open={previewing}
        onOpenChange={setPreviewing}
        from={sender}
        recipients={valid}
        subject={subject}
        html={message.html}
        layout={layout}
        attachmentIds={message.attachmentIds}
      />

      <ConfirmActionDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Send to ${valid.length} ${valid.length === 1 ? "address" : "addresses"}?`}
        description={`This sends "${subject.trim()}" from ${sender}, in the ${layout === "plain" ? "plain" : "OpenGHM"} layout, now and uses ${valid.length} of the email quota${
          message.attachmentCount > 0
            ? `, with ${message.attachmentCount} ${message.attachmentCount === 1 ? "file" : "files"} (images in the text included) in each email`
            : ""
        }. Mail that has been sent cannot be recalled.`}
        detail={valid.join(", ")}
        confirmLabel="Send"
        pendingLabel="Sending…"
        successMessage="Email sent."
        failureMessage="The email could not be sent."
        destructive={false}
        onConfirm={async () => {
          const result = await sendAdminEmail({
            to: valid,
            sender,
            subject: subject.trim(),
            html: message.html,
            attachments: message.attachmentIds,
            layout,
          });
          if (!result.ok) return { ok: false, message: failureCopy(result).body };
          setLastSent(result.data.sent);
          sentCount.current = result.data.sent;
          sendFailures.current = result.data.failed ?? [];
          // Pictures taken out of the text were staged and never sent: drop them now, not in a day.
          for (const id of message.orphanIds) void deleteEmailAttachment(id);
          return { ok: true };
        }}
        onDone={() => {
          const failed = sendFailures.current;
          setUnsent(failed);
          if (failed.length > 0) {
            // A partial send: the message and its files stay, and To holds who is left.
            setTo(failed.map((f) => f.address).join(", "));
          } else {
            setTo("");
            setSubject("");
            setComposerKey((key) => key + 1);
            setMessage(EMPTY_MESSAGE);
          }
          setHistoryKey((key) => key + 1);
          void settleQuota(sentCount.current);
        }}
      />
    </div>
  );
}
