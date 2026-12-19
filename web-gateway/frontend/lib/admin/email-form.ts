import type { ActionFailure } from "@/lib/jobs/types";
import type { EmailEvent } from "@/lib/admin/types";

/** The most addresses one send takes (the backend's limit). */
export const MAX_RECIPIENTS = 50;

/** What the backend takes with one message: one file, all files together, and how many (images pasted into the text count). */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;

/** A size as people read it: "812 KB", "3.4 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** The address a staged or sent attachment is read from (and what an <img> in the message points at). */
export const ATTACHMENT_URL = "/api/admin/email/attachments/";

/** The ids of attachments an <img> of the message points at. */
export function inlineImageIds(html: string): string[] {
  const ids: string[] = [];
  const re = /<img\b[^>]*?\bsrc="\/api\/admin\/email\/attachments\/([0-9a-f]{24})"/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) if (!ids.includes(m[1])) ids.push(m[1]);
  return ids;
}

/** Addresses as typed: separated by commas, semicolons, spaces or new lines. */
export function parseRecipients(text: string): { valid: string[]; invalid: string[] } {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const address = raw.trim();
    if (!address) continue;
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    (/^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/.test(address) ? valid : invalid).push(address);
  }
  return { valid, invalid };
}

/** What a failed call says, from the backend's `detail.code` or its status. */
export function failureCopy(failure: ActionFailure): { title: string; body: string } {
  if (failure.reason === "session_expired") {
    return { title: "Your session has expired.", body: "Sign in again to continue." };
  }
  if (failure.reason === "not_found") {
    return { title: "Not found.", body: "There is no such sent email." };
  }
  if (failure.status === 403) {
    return { title: "Admins only.", body: "Your account can't send email or read the quota." };
  }
  switch (failure.code) {
    case "email_not_configured":
      return {
        title: "Email isn't configured for this gateway.",
        body: "The backend has no Resend API key (RESEND_API_KEY), so it cannot send or read the quota.",
      };
    case "email_usage_failed":
      return {
        title: "Resend wouldn't report the quota.",
        body: `${failure.message} Reading usage needs a full-access API key; a send can still go ahead.`,
      };
    case "daily_quota_exceeded":
    case "monthly_quota_exceeded":
      return { title: "Not enough quota left.", body: failure.message };
    case "sender_not_allowed":
      return { title: "That sender isn't allowed.", body: failure.message };
    case "email_send_failed":
      return { title: "Resend didn't send the message.", body: failure.message };
    case "attachment_too_large":
    case "file_too_large":
      return { title: "That file is too big.", body: "A file can be at most 10 MiB, and all of a message's files together 10 MiB." };
    case "attachments_too_large":
      return { title: "The files are too big together.", body: failure.message };
    case "attachment_type_not_allowed":
      return { title: "That kind of file can't be attached.", body: failure.message };
    case "attachment_empty":
      return { title: "That file is empty.", body: "Nothing was in it, so nothing was attached." };
    case "attachment_already_sent":
      return { title: "That file was already sent.", body: failure.message };
    default:
      return { title: "Something went wrong.", body: failure.message };
  }
}

export type EventTone = "good" | "bad" | "warn" | "neutral";

const EVENTS: Record<string, { label: string; tone: EventTone }> = {
  delivered: { label: "Delivered", tone: "good" },
  opened: { label: "Opened", tone: "good" },
  clicked: { label: "Clicked", tone: "good" },
  sent: { label: "Sent", tone: "neutral" },
  queued: { label: "Queued", tone: "neutral" },
  scheduled: { label: "Scheduled", tone: "neutral" },
  delivery_delayed: { label: "Delayed", tone: "warn" },
  bounced: { label: "Bounced", tone: "bad" },
  complained: { label: "Marked as spam", tone: "bad" },
  failed: { label: "Failed", tone: "bad" },
  suppressed: { label: "Suppressed", tone: "bad" },
  canceled: { label: "Canceled", tone: "bad" },
  unknown: { label: "Not checked yet", tone: "neutral" },
};

/** An event as words and a tone; one Resend adds later still shows, in neutral. */
export function eventInfo(event: EmailEvent | null): { label: string; tone: EventTone } {
  const key = event ?? "unknown";
  return EVENTS[key] ?? { label: key.replace(/_/g, " "), tone: "neutral" };
}
