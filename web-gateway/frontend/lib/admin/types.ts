import type { UserRole } from "@/lib/auth.types";

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  organization: string | null;
  email_verified: boolean;
  is_active: boolean;
  /** ADR 0024: lets a role `user` submit a snapshot draft. Admin and staff are
   *  always permitted and a guest never is, whatever this says. */
  can_run_simulations: boolean;
  /** ADR 0058: this user's own run-storage limits; null or absent is the default. */
  storage_quota_bytes?: number | null;
  storage_quota_files?: number | null;
  created_at: string | null;
}

/** `UserStorageResponse`: a user's runs on Anvil scratch against the limits in force. */
export interface AdminUserStorage {
  used_bytes: number;
  used_files: number;
  quota_bytes: number;
  quota_files: number;
  runs: number;
  /** admin and staff are measured, never limited. */
  exempt: boolean;
}

export interface UserListResponse {
  items: AdminUser[];
  total_count: number;
  page: number;
  total_pages: number;
}

/** Mirrors web-gateway/backend/app/core/audit.py:AuditCategory. */
export type AuditCategory = "auth" | "job" | "system" | "content";

export interface AuditLogEntry {
  id: string;
  action: string;
  category: AuditCategory;
  actor_id: string;
  actor_email: string | null;
  target_id: string | null;
  detail: Record<string, unknown> | null;
  created_at: string;
}

/** Who an id belongs to (GET /admin/user-labels). */
export interface UserLabel {
  id: string;
  name: string;
  email: string;
}

/** The users found for a batch of ids, by id. An id that is no user is absent. */
export type UserLabels = Record<string, UserLabel>;

/** What the audit log is narrowed to; every field optional. Days are YYYY-MM-DD, UTC. */
export interface AuditFilters {
  category?: AuditCategory;
  actor_id?: string;
  date_from?: string;
  date_to?: string;
}

export interface AuditLogListResponse {
  items: AuditLogEntry[];
  total_count: number;
  page: number;
  total_pages: number;
}

export interface AdminUserDetail extends AdminUser {
  updated_at: string | null;
  sso_provider: string | null;
  /** The address the connected identity gave, which may differ from `email`. */
  sso_email: string | null;
  has_password: boolean;
  active_session_count: number;
  job_counts: Record<string, number>;
  last_login_at: string | null;
  storage?: AdminUserStorage | null;
}

export interface TimeSeriesPoint {
  bucket: string;
  count: number;
}

export interface TimeSeriesResponse {
  metric: string;
  granularity: string;
  timezone: string;
  start: string;
  end: string;
  total: number;
  points: TimeSeriesPoint[];
}

export interface StatusCount {
  status: string;
  count: number;
}

export interface StatusBreakdownResponse {
  items: StatusCount[];
  total: number;
  since: string | null;
}

export type DependencyStatus = "ok" | "degraded" | "unconfigured" | "error";

export interface DependencyHealth {
  name: string;
  status: DependencyStatus;
  detail: string | null;
  latency_ms: number | null;
}

export interface FeatureStatus {
  name: string;
  configured: boolean;
  note: string | null;
}

export interface RuntimeSettingsSummary {
  jwt_expire_minutes: number;
  refresh_token_expire_days: number;
  job_status_sweep: string;
  job_live_ttl_seconds: number;
  anvil_host: string;
  anvil_partition: string;
  anvil_execution_profile: string;
  anvil_openghm_home: string;
  s3_bucket: string;
  cors_origins: string[];
}

export interface SystemInfoResponse {
  environment: string;
  project_name: string;
  version: string;
  server_time: string;
  uptime_seconds: number;
  dependencies: DependencyHealth[];
  features: FeatureStatus[];
  settings: RuntimeSettingsSummary;
}

/** GET /api/v1/admin/anvil/scratch. `quota` is null when Anvil's quota report
 *  could not be read; `quota_error` then says why. */
export interface AnvilScratchQuota {
  files_used: number;
  files_limit: number;
  bytes_used: number;
  bytes_limit: number;
}

export interface SpoolVariant {
  input_set: string;
  network: string;
  variant: string;
  dir: string;
  units: number;
  files: number;
  bytes: number;
  last_used: string | null;
  on_s3_units: number;
  leased_units: number;
}

export interface SpoolLease {
  sim_id: string;
  variant_dir: string;
  units: string[];
  expires: string;
}

export interface AnvilScratchResponse {
  checked_at: string;
  quota: AnvilScratchQuota | null;
  quota_error: string | null;
  /** Fraction of the file quota at which the cache is pruned (0.8). */
  high: number;
  /** Fraction of the file quota it is pruned down to (0.5). */
  low: number;
  cache_root: string;
  variants: SpoolVariant[];
  leases: SpoolLease[];
  totals: { units: number; files: number; bytes: number };
}

/** POST /api/v1/admin/anvil/spool-cache/clear. With `dry_run` it reports what
 *  a clear would delete and deletes nothing. */
export interface SpoolClearResponse {
  dry_run: boolean;
  deleted_units: number;
  deleted_files: number;
  deleted_bytes: number;
  skipped_leased: number;
  deleted: { variant_dir: string; unit: string; files: number; bytes: number }[];
}

/** One of Resend's quota windows. `limit` and `remaining` are null when the
 *  plan has no cap for it (a paid plan has no daily cap). */
export interface EmailQuotaWindow {
  used: number;
  limit: number | null;
  remaining: number | null;
  sent: number;
  received: number;
  resets_at: string;
}

/** GET /api/v1/admin/email/usage: Resend's own count, read at each call. */
export interface EmailUsageResponse {
  daily: EmailQuotaWindow;
  monthly: EmailQuotaWindow;
  checked_at: string;
}

/**
 * How a message is laid out: the gateway's own (`branded`: navy band, the
 * subject as a heading, a white card; the same as the account emails) or only
 * the message on a white page (`plain`).
 */
export type EmailLayout = "branded" | "plain";

/** POST /api/v1/admin/email/preview: the email as it would be built, nothing sent. Images are still `cid:<id>`. */
export interface EmailPreview {
  subject: string;
  html: string;
  text: string;
  layout: EmailLayout;
  /** The files each copy would carry, as the server found them; `inline` ones are the pictures in the text. */
  attachments: EmailAttachmentInfo[];
}

/** POST /api/v1/admin/email/send. */
export interface EmailSendResponse {
  sent: number;
  sender: string;
  recipients: string[];
  ids: string[];
  /** The stored record; null when it could not be written (the mail is out). */
  history_id: string | null;
  /** Addresses the message did not go to. Non-empty is a partial send; the rest went out. */
  failed: EmailSendFailure[];
}

export interface EmailSendFailure {
  address: string;
  message: string;
}

/** POST /api/v1/admin/email/attachments: a file staged for the next send. */
export interface EmailAttachment {
  id: string;
  filename: string;
  size: number;
  content_type: string;
}

/** A file of a sent message; `inline` when the text shows it as an image. */
export interface EmailAttachmentInfo extends EmailAttachment {
  inline: boolean;
}

/** GET /api/v1/admin/email/senders. */
export interface EmailSendersResponse {
  senders: string[];
  default: string;
}

/** What Resend last reported for a message (`last_event`), or "unknown" before it was asked. */
export type EmailEvent = string;

/** One row of the sent-message history. `status_counts` is event -> recipients. */
export interface EmailHistoryItem {
  id: string;
  sent_at: string;
  sender: string;
  subject: string;
  /** The account that sent it: its id, and its name and email as they are now. */
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  recipient_count: number;
  status_counts: Record<EmailEvent, number>;
  status_checked_at: string | null;
  attachment_count: number;
  layout: EmailLayout;
}

export interface EmailRecipientStatus {
  address: string;
  resend_id: string;
  last_event: EmailEvent | null;
}

/** GET /api/v1/admin/email/history/{id}: the text as typed and each address's status. */
export interface EmailHistoryDetail extends EmailHistoryItem {
  body: string;
  /** The message as sent (sanitized); an inline image is `cid:<attachment id>`. Null for a plain-text message. */
  html: string | null;
  attachments: EmailAttachmentInfo[];
  recipients: EmailRecipientStatus[];
}

/** GET /api/v1/admin/email/history. */
export interface EmailHistoryListResponse {
  items: EmailHistoryItem[];
  has_more: boolean;
  /** Why the delivery status could not be refreshed, when it was asked for. */
  refresh_error: string | null;
}
