"use server";

import { getApiClient } from "@/lib/api-client";
import { describeFailure } from "@/lib/action-failure";
import { repositoryBase } from "@/lib/jobs/basis";
import type {
  ActionResult,
  DraftChecks,
  InitPreview,
  SpoolCheck,
  Job,
  JobListResponse,
  JobLogChunk,
  JobParameters,
  JobStatsResponse,
  JobStatusResponse,
  LogStream,
  StorageCheck,
  PublishAbout,
  PublishedAnswer,
  PublishRequest,
  PublishResponse,
  CodeDeriveRequest,
  DraftDeriveRequest,
  DraftUpdateRequest,
} from "@/lib/jobs/types";

type ApiClient = Awaited<ReturnType<typeof getApiClient>>;

const SUBMIT_TIMEOUT_MS = 60_000;
/** Cancelling and deleting open an SSH session to Anvil (`scancel`, removing
 *  the job's directories) before they answer, which the 10 s default does not
 *  allow for. */
const ANVIL_ACTION_TIMEOUT_MS = 60_000;
/** The first answer for a snapshot lists its published files in the public
 *  bucket, which the 10 s default may not allow for. */
const PUBLISHED_ANSWER_TIMEOUT_MS = 20_000;
/** The first check of a snapshot reads its datasets' folders in the public bucket
 *  (about 9 s for the global run on 2026-10-23, a repeated one under 1 s). */
const DRAFT_CHECKS_TIMEOUT_MS = 40_000;
/** The backend gives the SSH call 20 s (ADR 0049); the wizard never waits on it. */
const SPOOL_CHECK_TIMEOUT_MS = 30_000;

/**
 * Runs one backend call and folds its failures into an ActionResult, so a
 * 401 reaches the screen as data instead of a thrown error. `notFoundStatuses`
 * are the statuses that mean "this job is not there for you": 404 everywhere
 * (ADR 0024), plus 403 where a caller may still hold an old-contract answer.
 */
async function run<T>(
  call: (client: ApiClient) => Promise<T>,
  notFoundStatuses: number[] = [404],
  timeoutMs?: number
): Promise<ActionResult<T>> {
  try {
    const client = await getApiClient({ timeoutMs });
    return { ok: true, data: await call(client) };
  } catch (error: unknown) {
    return describeFailure(error, notFoundStatuses);
  }
}

/**
 * Submit a DRAFT to Anvil (ADR 0025). Owner only, and only for a user an
 * administrator has allowed to run simulations (ADR 0024). Nothing runs until
 * this succeeds; if Anvil does not take it the draft stays a draft and the
 * failure comes back as `{ reason: "error", code, message }`.
 *
 * A draft the snapshot's published output already answers is refused with
 * `code: "answered_by_published"` (409) unless `opts.rerun` is true: the person
 * asked, on purpose, to compute it again. The body is sent only for a rerun.
 *
 * Its own 60 s timeout: the backend opens an SSH session to Anvil and uploads
 * the script before it answers, which the 10 s default does not allow for.
 */
export async function submitDraft(
  jobId: string,
  opts?: { rerun?: boolean }
): Promise<ActionResult<Job>> {
  // 403 here means "not permitted to run" (ADR 0024), not "not found".
  return run(
    async (client) => {
      const url = `/api/v1/jobs/${encodeURIComponent(jobId)}/submit`;
      const res = opts?.rerun
        ? await client.post<Job>(url, { rerun: true })
        : await client.post<Job>(url);
      return res.data;
    },
    [404],
    SUBMIT_TIMEOUT_MS
  );
}

/**
 * Start a test run of a stored draft (ADR 0057): WBM's `-test` as a short job on Anvil, one time step
 * and no output, so the owner learns the setup starts before the run uses allocation. The draft stays
 * a draft; the answer is the draft with `test_run` `testing`, and the result arrives through
 * `fetchJob`. Failures are `{ reason: "error", code, message }`: the submit's own refusals (422
 * `cross_rules_failed`, `unsupported_fields`, ...), 409 `test_run_active`, 429 `test_run_limit`, 503
 * `anvil_unreachable`. Its own 60 s timeout, as a submit's.
 */
export async function startTestRun(jobId: string): Promise<ActionResult<Job>> {
  return run(
    async (client) => {
      const res = await client.post<Job>(`/api/v1/jobs/${encodeURIComponent(jobId)}/test-run`);
      return res.data;
    },
    [404],
    SUBMIT_TIMEOUT_MS
  );
}

/** Cancel a draft's test run that is queued or running. The sweep then writes `cancelled`. */
export async function cancelTestRun(jobId: string): Promise<ActionResult<Job>> {
  return run(
    async (client) => {
      const res = await client.post<Job>(`/api/v1/jobs/${encodeURIComponent(jobId)}/test-run/cancel`);
      return res.data;
    },
    [404],
    ANVIL_ACTION_TIMEOUT_MS
  );
}

/** One chunk of the test run's stdout or stderr, live while it runs; the same chunk contract as `fetchJobLog`. */
export async function fetchTestRunLog(
  jobId: string,
  stream: "stdout" | "stderr",
  offset?: number,
  limit?: number
): Promise<ActionResult<JobLogChunk>> {
  const params: Record<string, string | number> = { stream };
  if (offset !== undefined) params.offset = offset;
  if (limit !== undefined) params.limit = limit;
  return run(async (client) => {
    const res = await client.get<JobLogChunk>(
      `/api/v1/jobs/${encodeURIComponent(jobId)}/test-run/logs`,
      { params }
    );
    return res.data;
  });
}

/**
 * Publish a snapshot draft whose simulation succeeded, as a snapshot (ADR
 * 0031). Owner (or an administrator) only. The gateway mints the snapshot's id,
 * composes its `metadata.json` from `about` and submits a publish job on
 * Anvil: the answer carries `publish` with `state: "publishing"`, and the
 * outcome arrives through the job's status. A retry after a failure calls this
 * again, with the same `about` for `retry: "same"`.
 *
 * Failures come back as `{ reason: "error", code, message }`:
 * - 409 `not_publishable`, with `conflictReason` (`not_completed`,
 *   `run_failed`, `answered_by_published`, `publishing`, `already_published`);
 * - 422 `invalid_about`, with `errors` naming the fields; nothing was stored;
 * - 503 `anvil_not_configured` / `anvil_unreachable`, as for a submit.
 * `not_found` means the draft is missing or not the caller's.
 *
 * Its own 60 s timeout: the backend writes the metadata to Anvil and submits
 * the job before it answers, which the 10 s default does not allow for.
 */
export async function publishDraft(
  jobId: string,
  about: PublishAbout
): Promise<ActionResult<PublishResponse>> {
  return run(
    async (client) => {
      const body: PublishRequest = { about };
      const res = await client.post<PublishResponse>(
        `/api/v1/jobs/${encodeURIComponent(jobId)}/publish`,
        body
      );
      return res.data;
    },
    [404],
    ANVIL_ACTION_TIMEOUT_MS
  );
}

/**
 * Whether the snapshot's published output already answers a draft with these
 * parameters, and the public files that do. It takes the parameters rather than
 * a job id so that a new snapshot draft, which is not stored yet, can ask too.
 * Any signed-in user may ask (the files are public). Failures: `not_found` is
 * an unknown snapshot; a 502 `published_listing_unavailable` comes back as
 * `{ reason: "error", code, status }`, and callers treat every failure as "could
 * not be checked", never as a reason to stop a submit.
 */
export async function publishedAnswer(
  datasetId: string,
  parameters: JobParameters,
  modelInputIds: string[] | null
): Promise<ActionResult<PublishedAnswer>> {
  return run(
    async (client) => {
      const res = await client.post<PublishedAnswer>(
        `/api/v1/repository/datasets/${encodeURIComponent(datasetId)}/published-answer`,
        { parameters, model_input_ids: modelInputIds }
      );
      return res.data;
    },
    [404],
    PUBLISHED_ANSWER_TIMEOUT_MS
  );
}

/**
 * What a submit of a draft with these parameters would refuse or warn about: the parameter
 * tree's cross rules, dataset file coverage first (docs/architecture/model-parameters.md
 * section 6). It takes the parameters rather than a job id, like `publishedAnswer`, because
 * what the wizard shows is not always what is saved and a new draft has no id. Any signed-in
 * user may ask. Failures are "could not be checked", never a reason to stop a submit: the
 * submit asks the same questions and says what it refuses.
 */
export async function draftChecks(
  /** A snapshot id, or the ref of a code basis (`code:wbm:23.9.0`, lib/jobs/basis.ts), whose checks are
   *  the sibling route's: the checklist of required inputs first, the compute estimated from cells. */
  datasetId: string,
  parameters: JobParameters,
  modelInputIds: string[] | null = null,
  cores: number | null = null
): Promise<ActionResult<DraftChecks>> {
  return run(
    async (client) => {
      const res = await client.post<DraftChecks>(
        `${repositoryBase(datasetId)}/checks`,
        {
          parameters,
          ...(modelInputIds === null ? {} : { model_input_ids: modelInputIds }),
          ...(cores === null ? {} : { slurm_config: { cores } }),
        }
      );
      return res.data;
    },
    [404],
    DRAFT_CHECKS_TIMEOUT_MS
  );
}

/**
 * The init of a draft as it will run, as a line diff against its snapshot's init (the Init file tab): the same body as
 * `draftChecks`. Any signed-in user may ask. A failure is "could not be shown", never a reason to stop anything.
 */
export async function initPreview(
  datasetId: string,
  parameters: JobParameters,
  modelInputIds: string[] | null = null
): Promise<ActionResult<InitPreview>> {
  return run(
    async (client) => {
      const res = await client.post<InitPreview>(`${repositoryBase(datasetId)}/init-preview`, {
        parameters,
        ...(modelInputIds === null ? {} : { model_input_ids: modelInputIds }),
      });
      return res.data;
    },
    [404],
    DRAFT_CHECKS_TIMEOUT_MS
  );
}

/**
 * Whether Anvil's spool cache holds the days of a run of this draft (ADR 0049): the same body as
 * `draftChecks`, and an answer that is `unknown` rather than an error whenever Anvil could not say.
 * A server action cannot be aborted: the caller drops an answer it no longer wants. A failure of
 * the request itself is "no answer" to the caller, never a reason to stop a submit.
 */
export async function spoolCheck(
  datasetId: string,
  parameters: JobParameters,
  modelInputIds: string[] | null = null
): Promise<ActionResult<SpoolCheck>> {
  return run(
    async (client) => {
      const res = await client.post<SpoolCheck>(
        `/api/v1/repository/datasets/${encodeURIComponent(datasetId)}/spool-check`,
        { parameters, ...(modelInputIds === null ? {} : { model_input_ids: modelInputIds }) }
      );
      return res.data;
    },
    [404, 429],
    SPOOL_CHECK_TIMEOUT_MS
  );
}

/**
 * Fetch a job list (paginated). Defaults to the authenticated user's own
 * jobs; pass userId="*" for the site-wide list or a specific user id to
 * scope to them — both require Permission.JOB_VIEW_ANY server-side (see
 * web-gateway/backend/app/api/v1/jobs.py's _job_scope_query), used by /admin/jobs.
 */
export async function fetchJobs(
  page: number = 1,
  status?: string,
  userId?: string,
  options: { pageSize?: number; sort?: "updated" | "created"; q?: string } = {}
): Promise<JobListResponse> {
  const client = await getApiClient();
  // `sort=updated` is the backend's default; stated so the list does not
  // depend on it.
  const params: Record<string, string | number> = {
    page,
    page_size: options.pageSize ?? 10,
    sort: options.sort ?? "updated",
  };
  if (status) params.status = status;
  if (userId) params.user_id = userId;
  if (options.q) params.q = options.q;
  const res = await client.get<JobListResponse>("/api/v1/jobs", { params });
  return res.data;
}

/**
 * What the caller's runs hold on Anvil scratch against their limit (ADR 0058), for the header of the runs
 * list. A failure is "not shown", never a reason to stop the page.
 */
export async function fetchRunStorage(): Promise<StorageCheck | null> {
  try {
    const client = await getApiClient();
    const res = await client.get<StorageCheck>("/api/v1/jobs/storage");
    return res.data;
  } catch {
    return null;
  }
}

/**
 * Create a new snapshot draft (status DRAFT) pre-filled from a published snapshot
 * (T4/T9) — the only creation path for a snapshot draft. The source dataset is
 * only ever read.
 */
export async function deriveDraft(
  datasetId: string,
  request: DraftDeriveRequest = {}
): Promise<ActionResult<Job>> {
  return run(async (client) => {
    const res = await client.post<Job>(
      `/api/v1/jobs/derive/${encodeURIComponent(datasetId)}`,
      request
    );
    return res.data;
  });
}

/**
 * The draft `deriveDraft` would create from a snapshot, without creating
 * it: nothing is stored. The new snapshot draft wizard (`/workspace/new/<id>`) is
 * seeded with it and keeps everything in the browser until the user saves.
 * Its `id` carries no meaning (the backend sends an empty string): never use
 * it as a job id. `not_found` means the snapshot is not in the repository.
 */
export async function previewDraft(datasetId: string): Promise<ActionResult<Job>> {
  return run(async (client) => {
    const res = await client.get<Job>(
      `/api/v1/jobs/derive/${encodeURIComponent(datasetId)}`
    );
    return res.data;
  });
}

/**
 * Create a new snapshot draft that starts from a WBM code version and nothing else (ADR 0050): no
 * base snapshot, no period, every module off, the outputs at the tree's default. The refusals are
 * the backend's own sentences: 422 `wbm_code_not_current`, `wbm_code_no_container` and
 * `wbm_code_unknown`, 503 `wbm_code_manifest_unreadable`.
 */
export async function deriveCodeDraft(
  name: string,
  version: string,
  request: Omit<CodeDeriveRequest, "name" | "version"> = {}
): Promise<ActionResult<Job>> {
  return run(async (client) => {
    const body: CodeDeriveRequest = { name, version, ...request };
    const res = await client.post<Job>("/api/v1/jobs/derive-code", body);
    return res.data;
  });
}

/** What `deriveCodeDraft` would create, without creating it, as `previewDraft` does for a snapshot. */
export async function previewCodeDraft(name: string, version: string): Promise<ActionResult<Job>> {
  return run(async (client) => {
    const res = await client.get<Job>(
      `/api/v1/jobs/derive-code/${encodeURIComponent(name)}/${encodeURIComponent(version)}`
    );
    return res.data;
  });
}

/**
 * Create a new DRAFT from one of the caller's own snapshot drafts, whatever its
 * status: the second creation path. The source is only ever read. A source
 * whose model snapshot has left the repository answers
 * `{ reason: "error", code: "snapshot_not_found" }` and nothing is created;
 * `not_found` means the source is missing or not the caller's.
 */
export async function duplicateDraft(jobId: string): Promise<ActionResult<Job>> {
  return run(async (client) => {
    const res = await client.post<Job>(
      `/api/v1/jobs/${encodeURIComponent(jobId)}/duplicate`
    );
    return res.data;
  });
}

/**
 * Edit a snapshot draft while it is still a DRAFT. The backend returns 409
 * once the status has moved past DRAFT — callers should check
 * `job.status` before offering the control rather than relying on this
 * throwing.
 */
export async function updateDraft(
  jobId: string,
  request: DraftUpdateRequest
): Promise<ActionResult<Job>> {
  return run(async (client) => {
    const res = await client.patch<Job>(
      `/api/v1/jobs/${encodeURIComponent(jobId)}`,
      request
    );
    return res.data;
  });
}

/**
 * Fetch a single job by ID. Used by server components: `not_found` becomes the
 * page's notFound(), `session_expired` a redirect to sign in (see
 * redirectToSignIn in lib/auth-guard.ts).
 *
 * The backend answers 404 for a job that is missing or not yours (ADR 0024).
 * 403 is still treated as not-found so an old backend degrades the same way.
 */
export async function fetchJob(jobId: string): Promise<ActionResult<Job>> {
  return run(async (client) => {
    const res = await client.get<Job>(`/api/v1/jobs/${encodeURIComponent(jobId)}`);
    return res.data;
  }, [404, 403]);
}

/**
 * Poll a job's latest status (lightweight endpoint).
 */
export async function pollJobStatus(
  jobId: string
): Promise<ActionResult<JobStatusResponse>> {
  return run(async (client) => {
    const res = await client.get<JobStatusResponse>(
      `/api/v1/jobs/${encodeURIComponent(jobId)}/status`
    );
    return res.data;
  });
}

/**
 * Cancel a job that has not ended (ADR 0026). With a SLURM id the status does
 * not change yet: `cancel_requested_at` is set and the job is *Cancelling*
 * until SLURM confirms. Without one it comes back CANCELLED at once. Failures
 * carry the backend's `code`: `cancel_failed` (502), or a 409 when the job can
 * no longer be cancelled (`not_cancellable`).
 */
export async function cancelJob(
  jobId: string
): Promise<ActionResult<JobStatusResponse>> {
  return run(
    async (client) => {
      const res = await client.post<JobStatusResponse>(
        `/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`
      );
      return res.data;
    },
    [404],
    ANVIL_ACTION_TIMEOUT_MS
  );
}

/**
 * Delete a snapshot draft: a draft, or one that has ended. Removes the job's two
 * directories on Anvil and then the record (ADR 0026). On any failure the
 * snapshot draft still exists, and `code` says why: `job_active` (409, cancel it
 * first), `refused_path` (409), `anvil_unreachable` (503) or `cleanup_failed`
 * (502), among others: the UI shows the backend's `message` whatever the code.
 * `not_found` means it is already gone.
 */
export async function deleteDraft(jobId: string): Promise<ActionResult<null>> {
  return run(
    async (client) => {
      await client.delete(`/api/v1/jobs/${encodeURIComponent(jobId)}`);
      return null;
    },
    [404],
    ANVIL_ACTION_TIMEOUT_MS
  );
}

/**
 * Read one log of a job by byte offset (ADR 0027). Without `offset` the read
 * is the tail: it starts `limit` bytes before the end, at a line start. With
 * one it continues from there, and `next_offset` of the answer is the next
 * `offset`. A missing file is `exists: false`, not a failure. `job` is the job
 * of a simulation run by several (ADR 0037) whose stdout or stderr is read;
 * without it the backend reads the current job's. The `wbm` stream is one file
 * across jobs and is read without one.
 */
export async function fetchJobLog(
  jobId: string,
  stream: LogStream,
  offset?: number,
  limit?: number,
  job?: number
): Promise<ActionResult<JobLogChunk>> {
  const params: Record<string, string | number> = { stream };
  if (offset !== undefined) params.offset = offset;
  if (limit !== undefined) params.limit = limit;
  if (job !== undefined && stream !== "wbm") params.job = job;
  return run(async (client) => {
    const res = await client.get<JobLogChunk>(
      `/api/v1/jobs/${encodeURIComponent(jobId)}/logs`,
      { params }
    );
    return res.data;
  });
}

/**
 * Fetch aggregate snapshot draft counts for the listing hero. Same userId
 * scoping rules as fetchJobs (see above).
 */
export async function fetchJobStats(userId?: string, q?: string): Promise<JobStatsResponse> {
  const client = await getApiClient();
  const search = q?.trim() ?? "";
  const params = userId || search ? { ...(userId ? { user_id: userId } : {}), ...(search ? { q: search } : {}) } : undefined;
  const res = await client.get<JobStatsResponse>("/api/v1/jobs/stats", { params });
  return res.data;
}
