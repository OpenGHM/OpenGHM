"use server";

import { getApiClient } from "@/lib/api-client";
import { describeFailure } from "@/lib/action-failure";
import { refusalMessage } from "@/lib/account/refusal";
import type { UserRole } from "@/lib/auth.types";
import type { ActionResult, JobStatsResponse } from "@/lib/jobs/types";
import type { SessionListResponse } from "@/lib/account/types";
import type {
  AuditFilters,
  AuditLogListResponse,
  AdminUser,
  AdminUserDetail,
  UserListResponse,
  TimeSeriesResponse,
  StatusBreakdownResponse,
  SystemInfoResponse,
  AnvilScratchResponse,
  SpoolClearResponse,
  EmailHistoryDetail,
  EmailHistoryListResponse,
  EmailLayout,
  EmailPreview,
  EmailSendResponse,
  EmailSendersResponse,
  EmailUsageResponse,
  UserLabel,
  UserLabels,
} from "@/lib/admin/types";

/**
 * All of these hit endpoints gated server-side by Permission.USER_VIEW_ANY /
 * USER_MANAGE (see web-gateway/backend/app/api/v1/users.py, admin.py). A non-admin/staff
 * caller gets a 403 from the backend — these functions don't duplicate that
 * check, they rely on it.
 */

export async function fetchUsers(
  page: number = 1,
  role?: UserRole,
  filters?: { q?: string; is_active?: boolean; awaiting_approval?: boolean }
): Promise<UserListResponse> {
  const client = await getApiClient();
  const res = await client.get<UserListResponse>("/api/v1/users", {
    params: {
      page,
      page_size: 20,
      ...(role ? { role } : {}),
      ...(filters?.q ? { q: filters.q } : {}),
      ...(filters?.is_active !== undefined ? { is_active: filters.is_active } : {}),
      ...(filters?.awaiting_approval ? { awaiting_approval: true } : {}),
    },
  });
  return res.data;
}

export async function fetchUserDetail(userId: string): Promise<AdminUserDetail | null> {
  try {
    const client = await getApiClient();
    const res = await client.get<AdminUserDetail>(`/api/v1/users/${encodeURIComponent(userId)}`);
    return res.data;
  } catch (error: unknown) {
    const axiosError = error as { response?: { status?: number } };
    if (axiosError?.response?.status === 404) return null;
    throw error;
  }
}

export async function fetchUserSessions(userId: string): Promise<SessionListResponse> {
  const client = await getApiClient();
  const res = await client.get<SessionListResponse>(
    `/api/v1/users/${encodeURIComponent(userId)}/sessions`
  );
  return res.data;
}

export async function revokeUserSession(
  userId: string,
  sessionId: string
): Promise<{ ok: boolean }> {
  try {
    const client = await getApiClient();
    await client.delete(
      `/api/v1/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(sessionId)}`
    );
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export async function revokeAllUserSessions(userId: string): Promise<{ ok: boolean; revoked?: number }> {
  try {
    const client = await getApiClient();
    const res = await client.delete<{ revoked: number }>(
      `/api/v1/users/${encodeURIComponent(userId)}/sessions`
    );
    return { ok: true, revoked: res.data.revoked };
  } catch {
    return { ok: false };
  }
}

export async function updateUser(
  userId: string,
  updates: {
    role?: UserRole;
    is_active?: boolean;
    can_run_simulations?: boolean;
    /** Run-storage limits (ADR 0058): a number sets one, null goes back to the default. */
    storage_quota_bytes?: number | null;
    storage_quota_files?: number | null;
    email_verified?: true;
    name?: string;
    organization?: string;
    email?: string;
  }
): Promise<{ ok: boolean; message?: string; user?: AdminUser }> {
  try {
    const client = await getApiClient();
    const res = await client.patch<AdminUser>(`/api/v1/users/${userId}`, updates);
    return { ok: true, user: res.data };
  } catch (err) {
    // A refusal the route raises is a string; a body that failed validation (a name with a control
    // character, a limit too large to store) is a list, and was "Update failed." with no reason.
    return { ok: false, message: refusalMessage(err, "Update failed.") };
  }
}

/** Permanently delete an account (admin only). The backend refuses your own
 *  account, the last active admin, and a user with a simulation in progress,
 *  and says why in `detail`. */
export async function deleteUser(userId: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const client = await getApiClient();
    await client.delete(`/api/v1/users/${encodeURIComponent(userId)}`);
    return { ok: true };
  } catch (err) {
    const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
    return { ok: false, message: typeof detail === "string" ? detail : "Delete failed." };
  }
}

export async function fetchAuditLog(
  page: number = 1,
  filters: AuditFilters = {},
  pageSize: number = 50
): Promise<AuditLogListResponse> {
  const client = await getApiClient();
  const res = await client.get<AuditLogListResponse>("/api/v1/admin/audit-log", {
    params: {
      page,
      page_size: pageSize,
      ...(filters.category ? { category: filters.category } : {}),
      ...(filters.actor_id ? { actor_id: filters.actor_id } : {}),
      ...(filters.date_from ? { date_from: filters.date_from } : {}),
      ...(filters.date_to ? { date_to: filters.date_to } : {}),
    },
  });
  return res.data;
}

/**
 * Name and email for the users among `ids`, in one call (the job list's
 * owners, the audit log's actors and targets), keyed by id. An id that is no
 * user (a job id, `system`) is absent. A failure gives an empty map: the table
 * then shows the ids it was given, which is true if less friendly, and the
 * list itself has already told the page about an expired session.
 */
export async function fetchUserLabels(ids: string[]): Promise<UserLabels> {
  const unique = [...new Set(ids.filter(Boolean))].slice(0, 100);
  if (unique.length === 0) return {};
  try {
    const client = await getApiClient();
    const res = await client.get<{ items: UserLabel[] }>("/api/v1/admin/user-labels", {
      params: { ids: unique },
    });
    return Object.fromEntries(res.data.items.map((u) => [u.id, u]));
  } catch {
    return {};
  }
}

/** Site-wide job stats — user_id="*" requires Permission.JOB_VIEW_ANY
 * (staff/admin), see web-gateway/backend/app/api/v1/jobs.py's _job_scope_query. */
export async function fetchSiteJobStats(): Promise<JobStatsResponse> {
  const client = await getApiClient();
  const res = await client.get<JobStatsResponse>("/api/v1/jobs/stats", {
    params: { user_id: "*" },
  });
  return res.data;
}

export async function fetchTimeSeries(
  metric: "jobs" | "registrations",
  days: number = 30
): Promise<TimeSeriesResponse> {
  const client = await getApiClient();
  const res = await client.get<TimeSeriesResponse>(`/api/v1/admin/metrics/${metric}`, {
    params: { days },
  });
  return res.data;
}

export async function fetchJobStatusBreakdown(days?: number): Promise<StatusBreakdownResponse> {
  const client = await getApiClient();
  const res = await client.get<StatusBreakdownResponse>("/api/v1/admin/metrics/job-status", {
    params: days ? { days } : undefined,
  });
  return res.data;
}

export async function fetchSystemInfo(): Promise<SystemInfoResponse | null> {
  try {
    const client = await getApiClient();
    const res = await client.get<SystemInfoResponse>("/api/v1/admin/system");
    return res.data;
  } catch {
    return null;
  }
}

/** Both Anvil calls open an SSH session and walk the spool cache, which the
 *  10 s default does not allow for. */
const ANVIL_TIMEOUT_MS = 60_000;

/**
 * Scratch quota and the spool cache, read live from Anvil. A failure comes back
 * as data: 503 `anvil_not_configured` / `anvil_unreachable`, 502
 * `spool_status_failed` (`code`, `message`), 403 for a non-admin (`status`).
 */
export async function fetchAnvilScratch(): Promise<ActionResult<AnvilScratchResponse>> {
  try {
    const client = await getApiClient({ timeoutMs: ANVIL_TIMEOUT_MS });
    const res = await client.get<AnvilScratchResponse>("/api/v1/admin/anvil/scratch");
    return { ok: true, data: res.data };
  } catch (error: unknown) {
    return describeFailure(error, []);
  }
}

/**
 * Clears the spool cache on Anvil, except the years a running job holds. With
 * `dryRun` it only reports what it would delete. Failures as for
 * `fetchAnvilScratch`, plus 502 `spool_clear_failed`.
 */
export async function clearSpoolCache(dryRun: boolean): Promise<ActionResult<SpoolClearResponse>> {
  try {
    const client = await getApiClient({ timeoutMs: ANVIL_TIMEOUT_MS });
    const res = await client.post<SpoolClearResponse>("/api/v1/admin/anvil/spool-cache/clear", {
      dry_run: dryRun,
    });
    return { ok: true, data: res.data };
  } catch (error: unknown) {
    return describeFailure(error, []);
  }
}

/**
 * Resend's daily and monthly email quota. A failure comes back as data: 503
 * `email_not_configured`, 502 `email_usage_failed` (Resend refused; a
 * sending-only key may not read usage), 403 for a non-admin (`status`).
 */
export async function fetchEmailUsage(): Promise<ActionResult<EmailUsageResponse>> {
  try {
    const client = await getApiClient();
    const res = await client.get<EmailUsageResponse>("/api/v1/admin/email/usage");
    return { ok: true, data: res.data };
  } catch (error: unknown) {
    return describeFailure(error, []);
  }
}

/**
 * Sends `html` (with the staged `attachments`) to each address as its own
 * email. A partial send is a 200 whose `failed` lists the addresses it did not
 * reach. Refusals: 409
 * `daily_quota_exceeded` / `monthly_quota_exceeded` (nothing was sent), 503
 * `email_not_configured`, 502 `email_send_failed`, 422 for a malformed list or
 * a `sender_not_allowed` address or files over the limit (`attachments_too_large`).
 */
export async function sendAdminEmail(input: {
  to: string[];
  sender?: string;
  subject: string;
  /** The message as the editor writes it. */
  html: string;
  /** Ids of the staged files that go along (inline images included). */
  attachments: string[];
  /** The gateway's layout (the default) or the message alone. */
  layout?: EmailLayout;
}): Promise<ActionResult<EmailSendResponse>> {
  try {
    // Each address is its own call to Resend when files go along.
    const client = await getApiClient({ timeoutMs: 120_000 });
    const res = await client.post<EmailSendResponse>("/api/v1/admin/email/send", input);
    return { ok: true, data: res.data };
  } catch (error: unknown) {
    return describeFailure(error, []);
  }
}

/**
 * The message as the backend would build it for sending, in the layout asked
 * for: no mail is sent and no quota used. 422 `message_empty` when there is
 * nothing to show.
 */
export async function previewAdminEmail(input: {
  subject: string;
  html: string;
  layout: EmailLayout;
  /** Ids of the staged files that would go along (the pictures in the text are found from the html). */
  attachments: string[];
}): Promise<ActionResult<EmailPreview>> {
  try {
    const client = await getApiClient();
    const res = await client.post<EmailPreview>("/api/v1/admin/email/preview", input);
    return { ok: true, data: res.data };
  } catch (error: unknown) {
    return describeFailure(error, []);
  }
}

/**
 * Drops a file that was staged for a message and will not be sent (removed
 * from the list, or an image deleted from the text). Best-effort for the
 * caller: the backend purges staged files after a day anyway. 409
 * `attachment_already_sent` for a file a sent message holds.
 */
export async function deleteEmailAttachment(id: string): Promise<ActionResult<null>> {
  try {
    const client = await getApiClient();
    await client.delete(`/api/v1/admin/email/attachments/${encodeURIComponent(id)}`);
    return { ok: true, data: null };
  } catch (error: unknown) {
    return describeFailure(error, []);
  }
}

/** The addresses a message may be sent from, and the default. */
export async function fetchEmailSenders(): Promise<ActionResult<EmailSendersResponse>> {
  try {
    const client = await getApiClient();
    const res = await client.get<EmailSendersResponse>("/api/v1/admin/email/senders");
    return { ok: true, data: res.data };
  } catch (error: unknown) {
    return describeFailure(error, []);
  }
}

/**
 * Sent messages, newest first. `before` is the `sent_at` of the last row
 * already shown; `refresh` has the backend ask Resend for the delivery status
 * of undecided messages first (the answer's `refresh_error` says why it could
 * not). Asking Resend can take a few seconds.
 */
export async function fetchEmailHistory(options: {
  before?: string;
  refresh?: boolean;
} = {}): Promise<ActionResult<EmailHistoryListResponse>> {
  try {
    const client = await getApiClient({ timeoutMs: 30_000 });
    const res = await client.get<EmailHistoryListResponse>("/api/v1/admin/email/history", {
      params: { before: options.before, refresh: options.refresh ? true : undefined },
    });
    return { ok: true, data: res.data };
  } catch (error: unknown) {
    return describeFailure(error, []);
  }
}

/** Removes one sent message from the history, with its files; the mail is not recalled. 404 as `not_found`. */
export async function deleteEmailHistory(id: string): Promise<ActionResult<null>> {
  try {
    const client = await getApiClient();
    await client.delete(`/api/v1/admin/email/history/${encodeURIComponent(id)}`);
    return { ok: true, data: null };
  } catch (error: unknown) {
    return describeFailure(error, [404]);
  }
}

/** One sent message with its text and per-address status; 404 as `not_found`. */
export async function fetchEmailHistoryDetail(
  id: string,
  refresh = false
): Promise<ActionResult<EmailHistoryDetail>> {
  try {
    const client = await getApiClient({ timeoutMs: 30_000 });
    const res = await client.get<EmailHistoryDetail>(
      `/api/v1/admin/email/history/${encodeURIComponent(id)}`,
      { params: { refresh: refresh ? true : undefined } }
    );
    return { ok: true, data: res.data };
  } catch (error: unknown) {
    return describeFailure(error, [404]);
  }
}
