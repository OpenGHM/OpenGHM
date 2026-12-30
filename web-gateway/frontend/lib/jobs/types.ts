import type { OpenGHMCitationBlock } from "@/lib/repository/generated";

// ─── Job status ──────────────────────────────────────────────────────────────

export type JobStatus =
  | "DRAFT"
  | "PENDING"
  | "SUBMITTED"
  | "RUNNING"
  | "COMPLETING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

const TERMINAL: Set<JobStatus> = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

export function isTerminalStatus(s: JobStatus): boolean {
  return TERMINAL.has(s);
}

// ─── Verdict (ADR 0026) ──────────────────────────────────────────────────────

/** Why a job ended the way it did. The backend's `classify`
 *  (app/services/job_verdict.py) is the only place a cause is named; the words
 *  a user reads for each live in lib/workspace/failure-copy.ts. */
export type FailureCause =
  | "fetch_failed"
  | "gateway_setup"
  | "run_refused"
  | "wbm_error"
  | "post_processing_failed"
  | "wbm_silent_failure"
  | "timeout"
  | "out_of_memory"
  | "node_failure"
  | "cancelled_by_user"
  | "cancelled_by_system"
  | "lost"
  | "outcome_missing"
  | "continuation_failed"
  | "run_state_incomplete"
  | "run_incomplete";

/** Why a `timeout` was not continued in a next job (ADR 0037): the job saved
 *  no new state, or the simulation had used all the jobs it may have. */
export type TimeoutDetail = "no_new_state" | "job_limit";

/** Set on FAILED and CANCELLED. `excerpt` is the WBM log tail for the WBM
 *  causes and the stderr tail for the others. */
export interface JobFailure {
  cause: FailureCause;
  phase: string | null;
  message: string;
  excerpt: string | null;
  /** Set on a `timeout`: why it was not continued (`TimeoutDetail`). Absent
   *  on other causes and on a verdict written before it existed. */
  detail?: TimeoutDetail | null;
}

/** `purged`: Anvil's 30-day scratch purge removed the simulation's work directory. `expired`: the
 *  gateway removed it itself, `RUN_RETENTION_DAYS` after the run ended (ADR 0058). */
export type FilesState = "present" | "purged" | "expired";

export interface OutputFile {
  /** Relative to `work_dir`. */
  path: string;
  bytes: number;
}

/** What a COMPLETED job wrote, from the job's own outcome record. */
export interface OutputManifest {
  nc_count: number;
  total_bytes: number;
  file_count: number;
  files: OutputFile[];
  /** `files` was cut short; `file_count` is still the real total. */
  truncated: boolean;
}

/** What the verdict adds to a job. On both `Job` (GET /jobs/{id}) and
 *  `JobStatusResponse` (GET /jobs/{id}/status); every field is null until it
 *  applies. `work_dir` and `completed_at` are on both too, declared there. */
export interface JobVerdictFields {
  /** SLURM's own words, e.g. `COMPLETED`, `TIMEOUT`, `CANCELLED by 8013088`. */
  slurm_state: string | null;
  /** e.g. `0:0`, `1:0`. */
  slurm_exit_code: string | null;
  slurm_start: string | null;
  slurm_end: string | null;
  failure: JobFailure | null;
  /** Set when a cancel was asked for. The status stays non-terminal until
   *  SLURM confirms it. */
  cancel_requested_at: string | null;
  cancel_requested_by_email: string | null;
  files: FilesState | null;
  output: OutputManifest | null;
  /** ADR 0058: the day the gateway deletes the run's files (null when gone, held or not ended). */
  files_expire_at: string | null;
  /** When the gateway deleted them (`files: "expired"`). */
  files_expired_at: string | null;
  /** An administrator keeps this run's files past the retention. */
  retention_hold: boolean;
  /** What the run holds on scratch; null when not known. */
  storage_bytes: number | null;
  storage_files: number | null;
}

// ─── A simulation run by more than one job (ADR 0037) ───────────────────────

/** A job of the simulation that has already ended. Oldest first in
 *  `JobRunFields.previous_jobs`. `state_saved_at` is when WBM last saved its
 *  run state in that job; null when it saved none. */
export interface PreviousJob {
  /** 1-based, in the order the jobs ran. */
  number: number;
  slurm_job_id: string | null;
  /** SLURM's own word, e.g. `TIMEOUT`. */
  slurm_state: string | null;
  slurm_start: string | null;
  slurm_end: string | null;
  state_saved_at: string | null;
}

/** Set while the gateway is submitting the next job of a simulation, after
 *  SLURM stopped the last one at its time limit with a saved state: the
 *  status is `SUBMITTED` and there is no SLURM id yet. `number` is the job
 *  being submitted, `tries` how many submits did not go through so far. */
export interface Continuation {
  number: number;
  requested_at: string;
  tries: number;
}

/** What says a simulation was run by several jobs. On both `Job` (GET
 *  /jobs/{id}) and `JobStatusResponse` (GET /jobs/{id}/status). `slurm_*` and
 *  `slurm_job_id` on those are the job running now, or the one that ran last. */
export interface JobRunFields {
  /** Jobs that already ended, oldest first; empty for a simulation run by
   *  one job. */
  previous_jobs: PreviousJob[];
  /** 1-based: the job running now, or the one that ran last; null for a
   *  draft. */
  job_number: number | null;
  /** How many jobs one simulation may use. */
  max_jobs: number;
  /** Non-null while the next job is being submitted. */
  continuation: Continuation | null;
  /** What the first submit asked SLURM for (SLURM `--time` syntax for the walltime); null for a
   *  draft and for a job stored before the script was kept. */
  asked_cores: number | null;
  asked_walltime: string | null;
  /** What each later job asks, when it is not `asked_walltime`. */
  asked_continuation_walltime: string | null;
}

// ─── Publishing a draft as a snapshot (ADR 0031) ─────────────────────────────

/** `publishing`: the publish job is submitted or running on Anvil. `published`:
 *  it proved the upload and the snapshot is in the catalogue. `failed`: it
 *  ended without one; `failure.retry` says what may be done about it. */
export type PublishState = "publishing" | "published" | "failed";

/** Why a publish failed. The backend's `app/services/publish.py` is the only
 *  place a cause is named (`PublishFailureCause` in app/models/job.py); the
 *  words a user reads for each live in lib/workspace/failure-copy.ts
 *  (`PUBLISH_FAILURE_COPY`). The first nine are the sweep's verdict on the
 *  publish job (the toolkit's exit codes 2 to 8, then no usable record, then a
 *  submit that was lost); the last four are the submit's own refusals, kept on
 *  the record because the draft was claimed before the submit failed. */
export type PublishFailureCause =
  | "publish_bad_input"
  | "publish_output_incomplete"
  | "publish_conflict"
  | "publish_setup"
  | "publish_upload_failed"
  | "publish_verify_failed"
  | "publish_input_changed"
  | "publish_job_failed"
  | "publish_submit_interrupted"
  | "anvil_not_configured"
  | "anvil_unreachable"
  | "sbatch_rejected"
  | "internal_error";

/** What may be done about a failed publish. `same`: submit again with the
 *  same `about` (the stored `metadata.json` is reused). `edit`: the `about`
 *  was refused, so the person edits it first. `none`: nothing the owner can
 *  do; an administrator has to look. */
export type PublishRetry = "same" | "edit" | "none";

export interface PublishFailure {
  cause: PublishFailureCause;
  /** A sentence for the owner. The stderr tail stays in the backend's log. */
  message: string;
  retry: PublishRetry;
  /** The publish job's exit code, when it left one. */
  exit_code: number | null;
}

/** `Job.publish`, on `JobResponse`, `JobStatusResponse` and the list items:
 *  null until a publish has been asked for. `snapshot_id` is minted before the
 *  first submit and never changes, so a retry publishes under the same id. */
export interface PublishRecord {
  state: PublishState;
  /** 256 random bits as lowercase hex (ADR 0014). */
  snapshot_id: string;
  /** The composed `metadata.json`, as stored at the first submit. */
  metadata: Record<string, unknown>;
  attempts: number;
  slurm_job_id: string | null;
  remote_job_dir: string | null;
  submitted_at: string | null;
  finished_at: string | null;
  failure: PublishFailure | null;
  /** The user id that pressed Publish. */
  submitted_by: string;
}

/** Where a draft's test run is (`TestRunState` in app/models/job.py, ADR 0057). `testing`: the job is
 *  queued or running on Anvil. */
export type TestRunState = "testing" | "passed" | "failed" | "cancelled";

/** What a finished test run says: a sentence, and for a failure the last lines WBM or the toolkit
 *  printed (at most 12). */
export interface TestRunResult {
  headline: string;
  lines: string[];
  exit_code: number | null;
}

/** `Job.test_run`: a snapshot draft's test run, WBM's `-test` (one time step, no output) as a short
 *  job beside the draft. It is not the draft's run. `draft_updated_at` is the draft's `updated_at` when
 *  the test started, so a draft saved since is known to differ from what was tested. */
export interface TestRunRecord {
  state: TestRunState;
  sim_id: string;
  attempts: number;
  slurm_job_id: string | null;
  cores: number;
  /** The fixed time limit, in SLURM's syntax. */
  walltime: string;
  submitted_at: string | null;
  finished_at: string | null;
  draft_updated_at: string | null;
  result: TestRunResult | null;
  /** The user id that pressed Test run. */
  submitted_by: string;
}

/** The `about` fields a person writes to publish (`POST /jobs/{id}/publish`):
 *  the generated citation block less what the gateway sets (`datePublished`,
 *  `url`, `isBasedOn`). Derived from `OpenGHMCitationBlock` (rule 4). */
export type PublishAbout = Omit<OpenGHMCitationBlock, "datePublished" | "url" | "isBasedOn">;

/** `POST /jobs/{id}/publish` body. */
export interface PublishRequest {
  about: PublishAbout;
}

/** What the publish route answers with (202): the draft as the backend now
 *  has it (`JobResponse`). Only `publish` is read, and it is never null here. */
export interface PublishResponse {
  publish: PublishRecord;
}

/** Why `POST /jobs/{id}/publish` answers 409 `not_publishable`. */
export type NotPublishableReason =
  | "not_completed"
  | "run_failed"
  | "answered_by_published"
  | "publishing"
  | "already_published";

// ─── Value objects ───────────────────────────────────────────────────────────

export interface SpatialDomain {
  north: number;
  south: number;
  east: number;
  west: number;
}

/** A dataset descriptor (a data `.init`) the draft edits as the run's own copy (ADR 0039): the
 *  field that reads it, the original, and the values the copy sets. `set` holds only
 *  `Var_Scale`, `Var_Offset` and `Units`, as text; empty, the copy only repairs the original. */
export interface DatasetFork {
  /** The init key path of the field: the key of `custom_params`. */
  path: string;
  /** The data init the field reads, as a run init writes it: `/wbm/data/climate/x.init`. */
  original: string;
  set: Record<string, string>;
}

export interface JobParameters {
  temporal_range_start: string;
  temporal_range_end: string;
  spatial_domain: SpatialDomain | null;
  variables: string[];
  custom_params: Record<string, string> | null;
  /** Datasets edited as the run's own copy, at most one per field. Absent or null: none. A draft
   *  with none never sends the key. */
  forks?: DatasetFork[] | null;
  /** Whether WBM's post-processing runs after the simulation: `climatology` runs
   *  it (the checkbox is checked), `standard` does not (daily, monthly and yearly
   *  output is written either way). `null` or absent is the snapshot's own; a draft nobody
   *  has chosen for never sends the key. */
  post_processing?: PostProcessingChoice | null;
}

/** A draft's choice of output (`JobParameters.post_processing`). */
export type PostProcessingChoice = "standard" | "climatology";

// ─── The published answer to a draft ─────────────────────────────────────────

/** Which folder of the published simulation a file is in. */
export type PublishedFileGroup = "daily" | "monthly" | "yearly";

/** One published output file that answers a draft. `variable` is null for a
 *  daily file, which holds every published variable. `url` is public. */
export interface PublishedFile {
  group: PublishedFileGroup;
  variable: string | null;
  year: number;
  key: string;
  url: string;
  /** Bytes. */
  size: number;
}

/** Why a draft is not answered by its snapshot: a stable `code` and a plain
 *  `message`. */
export interface PublishedAnswerReason {
  code: string;
  message: string;
}

/** `POST /repository/datasets/{id}/published-answer`: whether the snapshot's
 *  own published output answers a draft, and the files that do. `reasons` is
 *  empty when `answered`, and `files` is empty when not. */
export interface PublishedAnswer {
  answered: boolean;
  reasons: PublishedAnswerReason[];
  period: { start: string; end: string } | null;
  run_id: string | null;
  files: PublishedFile[];
}

/** One rule of the parameter tree that a draft fails (`cross_rules`). `level` is `error` (a
 *  submit refuses), `warn` or `info`; `paths` are the init key paths it concerns, so
 *  `MT_Code_Name.Run_End` is the run end date. `message` is plain sentences. */
export interface CheckFinding {
  rule: string;
  level: "error" | "warn" | "info";
  message: string;
  paths: string[];
}

/** `POST /repository/datasets/{id}/checks`: what a submit of a draft would refuse
 *  (`errors`) or warn about (`warnings`, which also holds the notes). `files_checked` is
 *  false when the dataset files could not be read, so coverage was not judged: a warning
 *  says so. */
export interface DraftChecks {
  errors: CheckFinding[];
  warnings: CheckFinding[];
  files_checked: boolean;
  /** What a submit would ask SLURM for, estimated from the snapshot's measured run (ADR 0048);
   *  null (or absent) when the snapshot has none, and its recommendation is asked for instead. */
  compute?: ComputeEstimate | null;
  /** The caller's run storage against this draft's estimate (ADR 0058); null when it could not be read. */
  storage?: StorageCheck | null;
}

/** One of the caller's runs that holds a lot of scratch (`StorageRunResponse`). */
export interface StorageRun {
  id: string;
  name: string;
  bytes: number;
  files: number;
  finished: boolean;
}

/** `StorageCheckResponse` (app/models/job.py): the caller's run storage against what a submit would add.
 *  `estimated_*` are null when the run cannot be sized; `message` is the backend's plain words when the run
 *  would not fit. `GET /jobs/storage` answers it with no estimate. */
export interface StorageCheck {
  estimated_bytes: number | null;
  estimated_files: number | null;
  used_bytes: number;
  used_files: number;
  quota_bytes: number;
  quota_files: number;
  custom_quota: boolean;
  runs: number;
  exceeds: boolean;
  /** admin and staff are measured, never refused. */
  exempt: boolean;
  message: string | null;
  largest_runs: StorageRun[];
}

/** One line of the init preview (`InitPreviewLine`, app/models/job.py). `no` is the line's number in the init the draft
 *  starts from (null for an added line); `gateway` marks a line the gateway or the toolkit writes when the run is staged. */
export interface InitPreviewLine {
  no: number | null;
  kind: "same" | "del" | "add";
  text: string;
  gateway: boolean;
}

/** `POST /repository/datasets/{id}/init-preview` and `/wbm-code/{version}/init-preview`: the init of a draft as it will
 *  run, as a line diff against the snapshot's init (`empty`: a code basis, every line is added). A preview: the toolkit
 *  writes the final file. `changed` counts the keys the draft replaces or adds. */
export interface InitPreview {
  version: string;
  base: "snapshot" | "empty";
  file: string | null;
  lines: InitPreviewLine[];
  changed: number;
}

/** `ComputeEstimateResponse` (app/models/job.py): the request of a draft and why. `walltime` is
 *  SLURM `--time` syntax with 80% headroom; `estimated_seconds` is the run without headroom.
 *  `basis`: `measured` is the snapshot's own run scaled to the draft's days, `scaled_network` also
 *  scaled to another river network, `network_not_larger` another network with no more cells, kept at the measured run, `network_not_estimated` another network whose cost is not in
 *  the numbers, `cells` a run no one has measured (a code-basis draft): estimated from the network's
 *  cells and the days, with constants measured on module-free runs. `capped`: the walltime was cut to one job's limit, the run continues in a next job. */
export interface ComputeEstimate {
  cores: number;
  /** The cores the memory estimate needs on its own; `cores` is the larger of this and the draft's own figure. */
  needed_cores?: number | null;
  walltime: string;
  walltime_seconds: number;
  estimated_seconds: number;
  /** The run's estimated time when the toolkit's spool cache already holds the draft's inputs
   *  (shorter than `estimated_seconds`); absent or null when unknown. Never what SLURM is asked. */
  estimated_seconds_again?: number | null;
  memory_bytes: number;
  basis: "measured" | "scaled_network" | "network_not_larger" | "network_not_estimated" | "cells";
  /** Only on the `cells` basis (a draft that starts from a WBM code version, ADR 0050): the river
   *  network's cells the run was costed on, and the modules that added to its cost. */
  cells?: number;
  modules?: string[];
  /** Only on the `cells` basis: what the memory estimate assumed where it could not know (a fallback, a module with no
   *  measurement yet); empty when every term rested on a known figure. */
  memory_notes?: string[];
  simulated_days: number;
  reference_days: number;
  capped: boolean;
  reference: Record<string, unknown>;
}

/** `SpoolCheckResponse` (app/models/job.py), `POST /repository/datasets/{id}/spool-check` (ADR 0049):
 *  whether the toolkit's spool cache on Anvil holds the days of the draft's run, as of `checked_at`.
 *  `cached`: all of them; `partial`: some; `none`: none; `unlisted`: some an earlier run built, with no
 *  published list to say whether that is all; `unknown`: Anvil could not say (never an
 *  error). A convenience of the display: it can change before the job starts. */
export type SpoolState = "cached" | "partial" | "none" | "unlisted" | "unknown";

export interface SpoolCheck {
  state: SpoolState;
  variant: string | null;
  /** Files the run needs, and how many of them the cache lacks. */
  needed: number | null;
  missing: number | null;
  /** The first and last year the run reads (the spin-up start included). */
  years: [number | null, number | null] | null;
  checked_at: string;
}

/** What a draft asks SLURM for: the cores, or null for the snapshot's own
 *  `simulation.recommendedCompute`. The walltime is never the user's, and the
 *  account and partition are the gateway's, not the user's (app/models/job.py). */
export interface SlurmConfig {
  cores: number | null;
}

/** The limits the backend enforces (`MAX_CORES`, `MAX_WALLTIME_SECONDS`,
 *  `MAX_RUN_SECONDS` in app/models/job.py). `MAX_WALLTIME_SECONDS` is what one
 *  job may run; `MAX_RUN_SECONDS`, the gateway's own limit decided 2026-10-19, is
 *  what one simulation may take altogether: a draft estimated to take longer is
 *  refused. */
export const MAX_CORES = 128;
export const MAX_WALLTIME_SECONDS = 96 * 3600;
export const MAX_RUN_SECONDS = 14 * 24 * 3600;

/** The toolkit install a submitted job runs (ADR 0025). */
export interface ToolkitRef {
  home: string;
  commit: string;
}

/** Why the last submit of a draft did not reach SLURM. The draft stayed a
 *  draft. */
export interface SubmitError {
  code: string;
  message: string;
  at: string;
  /** `storage_quota_exceeded` (409, ADR 0058) also carries these, from the refusal's detail. */
  estimated_bytes?: number | null;
  estimated_files?: number | null;
  used_bytes?: number;
  used_files?: number;
  quota_bytes?: number;
  quota_files?: number;
  largest_runs?: StorageRun[];
}

// ─── `about` — a snapshot draft's citation block, editable one field at a time
// while it is a DRAFT. Derived from the generated `OpenGHMCitationBlock`
// (rule 4) rather than restated — mirrors app/models/job.py's PartialAbout
// on the backend. ────────────────────────────────────────────────────────────

export type PartialAbout = Partial<OpenGHMCitationBlock>;

/** What a PATCH may send for `about`: the backend merges it key by key, and a
 *  key sent as `null` removes that key (app/api/v1/jobs.py, `update_simulation`). */
export type AboutUpdate = { [K in keyof PartialAbout]?: PartialAbout[K] | null };

// ─── API models ──────────────────────────────────────────────────────────────

/** GET /jobs/stats: one count per tab of the snapshot draft list, and the admin
 *  cards. `running` is every active status (pending, submitted, running,
 *  completing), so it is the Active tab's count. */
export interface JobStatsResponse {
  total: number;
  running: number;
  completed: number;
  failed: number;
  draft: number;
  cancelled: number;
}

/** What a draft starts from (`JobBasis` in app/models/job.py), fixed when it is created: a published
 *  snapshot, or a WBM code version and nothing else (ADR 0050). */
export type JobBasis = { kind: "snapshot"; id: string } | { kind: "code"; name: string; version: string };

/** `POST /jobs/derive-code` body. */
export interface CodeDeriveRequest {
  name: string;
  version: string;
  slug?: string | null;
}

export interface Job extends JobVerdictFields, JobRunFields {
  id: string;
  sim_id: string;
  user_id: string;
  /** The snapshot a snapshot-basis draft starts from; null for a code basis (read `basis`). */
  dataset_id: string | null;
  /** The base snapshot's title, or for a code basis the code version's ("WBM 23.9.0"). */
  dataset_title: string;
  /** Always set by the backend. Optional here only so a document or fixture that predates it still
   *  reads: `basisOf` (lib/jobs/basis.ts) gives a snapshot basis from `dataset_id`. */
  basis?: JobBasis;
  slug: string | null;
  about: PartialAbout | null;
  /** The draft's own list of model inputs, in order (ADR 0046), kept by the server: the inputs a
   *  chosen dataset adds, and a base input swapped for another of its category. Null means the
   *  base snapshot's list — see `effective_model_input_state` for which case applies. */
  model_input_ids: string[] | null;
  effective_model_input_ids: string[] | null;
  /** `inherited-missing` means the base snapshot links an input the
   *  catalogue does not hold, which is common in the shipped examples. */
  effective_model_input_state: "inherited" | "chosen" | "inherited-missing";
  slurm_job_id: string | null;
  slurm_job_name: string;
  status: JobStatus;
  status_reason: string | null;
  parameters: JobParameters;
  slurm_config: SlurmConfig;
  created_at: string;
  updated_at: string | null;
  submitted_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  output_s3_key: string | null;
  /** Set once submitted: the toolkit it runs, its work directory on scratch,
   *  and the directory holding the batch script and its logs. */
  toolkit: ToolkitRef | null;
  work_dir: string | null;
  remote_job_dir: string | null;
  last_submit_error: SubmitError | null;
  /** Null until the draft's owner has asked to publish it as a snapshot. */
  publish: PublishRecord | null;
  /** The draft's test run; absent or null until one was asked for. */
  test_run?: TestRunRecord | null;
}

export interface JobListResponse {
  items: Job[];
  total_count: number;
  page: number;
  total_pages: number;
}

/** POST /jobs/derive/{dataset_id} body. */
export interface DraftDeriveRequest {
  slug?: string | null;
}

/** PATCH /jobs/{job_id} body — only the fields supplied are changed.
 * Refused (409) once the snapshot draft has moved past DRAFT. */
export interface DraftUpdateRequest {
  slug?: string | null;
  /** Merged key by key into the stored block; `null` for the whole block
   *  clears it. */
  about?: AboutUpdate | null;
  parameters?: JobParameters | null;
  /** Cores. Only the fields sent change; `null` goes back to the snapshot's
   *  recommended compute. */
  slurm_config?: Partial<SlurmConfig> | null;
  /** The list of model inputs, or `null` to go back to the snapshot's own. The server keeps the list
   *  in step with the datasets chosen (it adds the input a choice reads and drops one nothing reads),
   *  so the wizard does not send one yet. Omitting the key leaves whatever was there untouched. */
  model_input_ids?: string[] | null;
}

/** Where a running WBM has got to, read from the last progress line of its
 *  log (ADR 0027). */
export interface JobProgress {
  phase: "spinup" | "run";
  /** Spin-up only: which loop of how many. */
  loop: number | null;
  loops: number | null;
  /** The simulated date WBM has reached, `YYYY-MM-DD`. */
  date: string;
  /** The job's own run range. */
  run_start: string | null;
  run_end: string | null;
  /** Run phase only, 0 to 1. A spin-up has none: its length is not known. */
  fraction: number | null;
  /** The WBM line it came from, at most 200 characters. */
  line: string;
  read_at: string;
}

/** What SLURM said about a live job at `checked_at` (ADR 0027). Not stored. */
export interface JobLive {
  checked_at: string;
  /** SLURM's reason a pending job waits, verbatim; null when it gave none. */
  queue_reason: string | null;
  /** Only when SLURM gives a real estimate. */
  estimated_start: string | null;
  /** The walltime SLURM enforces. */
  time_limit_seconds: number | null;
  progress: JobProgress | null;
}

/** The run fields are optional here: a partial answer (the cancel route's, the
 *  page's own copy of the job) may leave them out, and the view keeps what it
 *  holds. */
export interface JobStatusResponse extends JobVerdictFields, Partial<JobRunFields> {
  job_id: string;
  sim_id: string | null;
  status: JobStatus;
  slurm_job_id: string | null;
  submitted_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  status_reason: string | null;
  work_dir: string | null;
  basis?: JobBasis | null;
  /** The draft's publish, so the page can follow it after the simulation has
   *  ended; null until one was asked for. */
  publish?: PublishRecord | null;
  /** Null for a draft or ended job, and before SLURM has ever answered. */
  live?: JobLive | null;
}

/** The three logs a job has: what WBM writes, and what SLURM captured. */
export type LogStream = "stdout" | "stderr" | "wbm";

/** GET /jobs/{id}/logs: the bytes `[offset, next_offset)` of one log. */
export interface JobLogChunk {
  job_id: string;
  stream: LogStream;
  /** False: the file is not there (yet, purged, or no job directory). */
  exists: boolean;
  data: string;
  offset: number;
  next_offset: number;
  size: number;
  eof: boolean;
}

/**
 * What a Workspace server action returns instead of throwing on the failures
 * a screen must handle:
 * - `session_expired`: the backend answered 401. Show SessionExpiredBanner.
 * - `not_found`: the job is missing, or is not yours (the backend answers 404
 *   for both, ADR 0024).
 * - `error`: anything else; `message` is safe to show (the backend's `detail`
 *   when it sent one, or `detail.message` for the `{ code, message }` of the
 *   submit gates' 403 and 429, and of the submit route's own answers). `code`
 *   is that machine-readable code, if any.
 */
export type ActionFailure =
  | { ok: false; reason: "session_expired" }
  | { ok: false; reason: "not_found" }
  | {
      ok: false;
      reason: "error";
      message: string;
      status?: number;
      code?: string;
      /** The fields a refusal names: those of an `unsupported_fields` answer
       *  (`parameters.spatial_domain`), or the dotted paths of a validation
       *  error (`slurm_config.cores`). */
      fields?: string[];
      /** A `run_start_not_aligned` refusal's nearest allowed start. */
      suggestedStart?: string | null;
      /** A 409 `not_publishable` answer's `reason` (`NotPublishableReason`). */
      conflictReason?: string;
      /** A 422 `invalid_about` answer's `errors`, one per problem. `path` is
       *  the dotted path of the field (`about.tags.0`), null when it names none. */
      errors?: ActionFieldError[];
      /** A 422 `invalid_custom_params` answer's `errors`: one message per init
       *  key path (`wbmParam.alpha`). */
      fieldErrors?: Record<string, string>;
      /** A 409 `storage_quota_exceeded` answer's biggest runs (ADR 0058), where a person looks to delete. */
      largestRuns?: StorageRun[];
    };

/** One problem a refusal names about a field of what was sent. */
export interface ActionFieldError {
  path: string | null;
  message: string;
}

export type ActionResult<T> = { ok: true; data: T } | ActionFailure;
