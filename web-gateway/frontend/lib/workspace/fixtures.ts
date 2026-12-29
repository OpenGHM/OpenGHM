/**
 * Fake data for the design preview and the tests.
 *
 * Everything a real run would produce is invented here: SLURM ids, timings,
 * stdout/stderr, output files, progress. The dev-only route
 * (`app/dev/workspace/[state]`, lib/workspace/preview.ts) renders it so every
 * status and every verdict cause can be looked at without making Anvil
 * produce it, and component tests build their inputs from it. No real page
 * imports this module, and none may: a real page shows what the backend says.
 *
 * What is *not* invented is shape. Snapshot drafts are `Job`, logs are
 * one string per stream, and any snapshot or model-input metadata comes from the
 * generated spec types. A field name that does not exist in the spec does not
 * exist here either, so the preview cannot drift from the real page.
 */
import type {
  FailureCause,
  Job,
  JobFailure,
  JobLive,
  JobStatus,
  LogStream,
  OutputManifest,
  PublishFailureCause,
  PublishRecord,
  PublishRetry,
  PreviousJob,
} from "@/lib/jobs/types";
import type { Dataset } from "@/lib/repository/types";
import type { DatasetCandidate, ModelParameters, ParamField, ParamGroup } from "@/lib/workspace/model-parameters";

const HOUR = 3_600_000;

function iso(msAgo: number): string {
  return new Date(Date.now() - msAgo).toISOString();
}

/** The parameters every fixture starts from — a plausible one-year global run. */
const BASE_PARAMETERS: Job["parameters"] = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge", "runoff", "streamAge"],
  custom_params: null,
};

const BASE_SLURM: Job["slurm_config"] = {
  cores: 16,
};

/**
 * A snapshot draft in a given state, with the fields that state would actually
 * have — a queued simulation has no `started_at`, a failed one has a `status_reason`,
 * and only a finished one has an `output_s3_key`.
 */
export function fakeDraft(status: JobStatus, overrides: Partial<Job> = {}): Job {
  const submitted = status === "DRAFT" ? null : iso(3 * HOUR);
  const started =
    status === "DRAFT" || status === "PENDING" || status === "SUBMITTED"
      ? null
      : status === "RUNNING" || status === "COMPLETING"
        ? iso(258_000) // 4 min 18 s in, so the walltime bar has something to show
        : iso(2 * HOUR);
  const completed =
    status === "COMPLETED" || status === "FAILED" || status === "CANCELLED"
      ? iso(HOUR)
      : null;

  return {
    id: `fake-${status.toLowerCase()}`,
    sim_id: status === "DRAFT" ? "" : `sim-20260921-${status.slice(0, 4).toLowerCase()}`,
    user_id: "mock-user-001",
    dataset_id: "fc66a2cdeee9d456f83bc0b0a6f00cd447b0194c124a3bb4008a02990779ec89",
    dataset_title: "WBM v2.0.0 simulation as tutorial: [Global] [2001]",
    slug: null,
    about: null,
    model_input_ids: null,
    effective_model_input_ids: null,
    effective_model_input_state: "inherited",
    slurm_job_id: status === "DRAFT" ? null : "12345680",
    slurm_job_name: status === "DRAFT" ? "" : "wbm-sim",
    status,
    status_reason:
      status === "FAILED"
        ? "wbm.pl exited 1 — see stderr"
        : status === "CANCELLED"
          ? "Cancelled by the user"
          : null,
    parameters: BASE_PARAMETERS,
    slurm_config: BASE_SLURM,
    created_at: iso(4 * HOUR),
    submitted_at: submitted,
    started_at: started,
    completed_at: completed,
    updated_at: completed ?? started ?? submitted ?? iso(4 * HOUR),
    output_s3_key: status === "COMPLETED" ? "outputs/sim-20260921-comp/" : null,
    toolkit: null,
    work_dir: null,
    remote_job_dir: null,
    last_submit_error: null,
    slurm_state: null,
    slurm_exit_code: null,
    slurm_start: null,
    slurm_end: null,
    failure: null,
    cancel_requested_at: null,
    cancel_requested_by_email: null,
    files: null,
    output: null,
    files_expire_at: null,
    files_expired_at: null,
    retention_hold: false,
    storage_bytes: null,
    storage_files: null,
    publish: null,
    previous_jobs: [],
    job_number: 1,
    max_jobs: 5,
    continuation: null,
    asked_cores: null,
    asked_walltime: null,
    asked_continuation_walltime: null,
    ...overrides,
  };
}

// Placeholder paths: clearly not a real user's scratch.
const FAKE_WORK_DIR = "/scratch/example/openghm/out/sim-20260921-preview";
const FAKE_JOB_DIR = "/scratch/example/openghm/jobs/slurmly-0123456789ab";

const WBM_LOG_TAIL = [
  "Reading init: data_init/climate/merra2_prectotcorr_d.init",
  "Warping precipitation to the model grid",
  "Failed to warp /scratch/example/openghm/model_input/precip_2001.nc: out of memory",
].join("\n");

const STDERR_TAIL = [
  "openghm: cannot reach the model snapshot store: connection timed out",
  "openghm: 3 of 412 files failed",
].join("\n");

/** What each cause would leave on a job. Invented: the shape is `JobFailure`
 *  plus the SLURM fields that go with it, the words are not the real ones. */
const FAILURE_FIXTURES: Record<
  Exclude<FailureCause, "cancelled_by_user" | "cancelled_by_system">,
  { slurm_state: string; slurm_exit_code: string | null; failure: Omit<JobFailure, "cause"> }
> = {
  fetch_failed: {
    slurm_state: "FAILED",
    slurm_exit_code: "1:0",
    failure: {
      phase: "fetch",
      message: "Could not download 3 of 412 model snapshot files: inputs/precip_2001.nc, inputs/precip_2002.nc, inputs/tair_2001.nc",
      excerpt: STDERR_TAIL,
    },
  },
  gateway_setup: {
    slurm_state: "FAILED",
    slurm_exit_code: "66:0",
    failure: {
      phase: "fetch",
      message:
        "The gateway's Anvil setup is broken: the snapshot download could not start (exit code 66), and the snapshot is not at fault. Tell an administrator; submitting again will not help.",
      excerpt: "flock: cannot open lock file /home/x-openghm/locks/fetch.lock: No such file or directory",
    },
  },
  run_refused: {
    slurm_state: "FAILED",
    slurm_exit_code: "2:0",
    failure: {
      phase: "run",
      message: "openghm: the model snapshot's init names a variable that is not in its output list",
      excerpt: "openghm: the model snapshot's init names a variable that is not in its output list\nopenghm: nothing was staged",
    },
  },
  wbm_error: {
    slurm_state: "FAILED",
    slurm_exit_code: "1:0",
    failure: {
      phase: "run",
      message: "WBM stopped with an error (exit code 1): cannot open data_init/climate/merra2_prectotcorr_d.init: No such file or directory",
      excerpt: [
        "Use of uninitialized value in numeric lt (<) at /wbm/model/wbm.pl line 2841.",
        "ERROR: cannot open data_init/climate/merra2_prectotcorr_d.init: No such file or directory",
        "  at /wbm/model/RIMS.pm line 1184.",
      ].join("\n"),
    },
  },
  post_processing_failed: {
    slurm_state: "FAILED",
    slurm_exit_code: "1:0",
    failure: {
      phase: "run",
      message:
        "WBM's run finished and its daily, monthly and yearly output is complete, but the post-processing this simulation's init asks for (climatology and other aggregations) failed or wrote incomplete output: 0 of 9 climatology files were written; 3 program(s) could not be started. The log below shows what the post-processing printed. Submitting again runs it again.",
      excerpt: [
        "Can't exec \"/wbm/utilities/temporal_aggregation.pl\": No such file or directory",
        "Can't exec \"/wbm/utilities/temporal_aggregation.pl\": No such file or directory",
        "All Done!",
      ].join("\n"),
    },
  },
  wbm_silent_failure: {
    slurm_state: "COMPLETED",
    slurm_exit_code: "0:0",
    failure: {
      phase: "check",
      message: "WBM exited 0 but its log has no \"All Done!\" line",
      excerpt: WBM_LOG_TAIL,
    },
  },
  timeout: {
    slurm_state: "TIMEOUT",
    slurm_exit_code: "0:0",
    failure: {
      phase: "run",
      message: "The simulation hit its walltime of 00:15:00 while WBM was still running",
      excerpt: "  2001-08 .. done\n  2001-09 .. done\n  2001-10 ..",
    },
  },
  out_of_memory: {
    slurm_state: "OUT_OF_MEMORY",
    slurm_exit_code: "0:125",
    failure: {
      phase: "run",
      message: "The simulation ran out of memory and Anvil stopped it. This simulation had 1 core, and memory comes with the cores on Anvil's shared partition (about 1.9 GB each), so about 1.9 GB in all. Start a new snapshot draft with more cores for more memory, or with a shorter run period.",
      excerpt: null,
    },
  },
  node_failure: {
    slurm_state: "NODE_FAIL",
    slurm_exit_code: "0:0",
    failure: {
      phase: null,
      message: "The node the simulation ran on failed",
      excerpt: null,
    },
  },
  lost: {
    slurm_state: "UNKNOWN",
    slurm_exit_code: null,
    failure: {
      phase: null,
      message: "SLURM has had no record of this simulation for 10 minutes and it left no result",
      excerpt: null,
    },
  },
  outcome_missing: {
    slurm_state: "COMPLETED",
    slurm_exit_code: "0:0",
    failure: {
      phase: null,
      message: "SLURM says the job completed, but the simulation wrote no result record",
      excerpt: "slurmstepd: error: could not write to the job directory",
    },
  },
  continuation_failed: {
    slurm_state: "TIMEOUT",
    slurm_exit_code: "0:0",
    failure: {
      phase: null,
      message:
        "SLURM stopped job 1 at its time limit after WBM saved its state, but job 2 could not be submitted: sbatch: error: Batch job submission failed: Socket timed out on send/recv operation. What WBM saved is still on Anvil.",
      excerpt: null,
    },
  },
  run_state_incomplete: {
    slurm_state: "FAILED",
    slurm_exit_code: "64:0",
    failure: {
      phase: "run",
      message:
        "The run state left by the earlier job was not written by one save, so WBM did not start. Submit this snapshot draft again as a new one to run it from the start.",
      excerpt: "openghm: the run state in WBM_run_state/ was written by more than one save",
    },
  },
  run_incomplete: {
    slurm_state: "FAILED",
    slurm_exit_code: "65:0",
    failure: {
      phase: "check",
      message: "WBM stopped on 2001-03-04, before the run's end 2001-12-31",
      excerpt: WBM_LOG_TAIL,
    },
  },
};

/** A small, plausible manifest: three variables at three time steps. */
function fakeOutput(): OutputManifest {
  const files: OutputManifest["files"] = [];
  for (const v of ["discharge", "runoff", "streamAge"]) {
    files.push({ path: `yearly/${v}_2001.nc`, bytes: 15_360_000 });
    files.push({ path: `monthly/${v}_2001.nc`, bytes: 184_320_000 });
    for (let d = 1; d <= 3; d++) {
      files.push({ path: `daily/${v}_2001_${String(d).padStart(3, "0")}.nc`, bytes: 61_440_000 });
    }
  }
  files.push({ path: "init.ini", bytes: 4_096 });
  return {
    nc_count: files.length - 1,
    file_count: files.length,
    total_bytes: files.reduce((n, f) => n + f.bytes, 0),
    files,
    truncated: false,
  };
}

/** An ended job of a continued simulation: it ran its 15 min walltime to the
 *  limit, saved its state 2 min before, and ended 2 h 5 min ago, just before the
 *  fixtures' own job started (2 h ago). */
function fakePreviousJob(number: number, slurmJobId: string): PreviousJob {
  return {
    number,
    slurm_job_id: slurmJobId,
    slurm_state: "TIMEOUT",
    slurm_start: iso(125 * 60_000 + 15 * 60_000),
    slurm_end: iso(125 * 60_000),
    state_saved_at: iso(127 * 60_000),
  };
}

/** The id a fake publish mints: 256 bits as lowercase hex, like a real one. */
const FAKE_SNAPSHOT_ID = "9f2c41d07be6a35c8e10d4f7a2b96c3e5d08a1f47c6b29e3d5a07b8c1e4f6a92";

/** What a failed publish looks like, per cause: the retry the backend gives it
 *  (`app/services/publish.py`), and a message in its style. Invented words,
 *  real shape (`PublishFailure`). */
const PUBLISH_FAILURE_FIXTURES: Record<
  PublishFailureCause,
  { retry: PublishRetry; exit_code: number | null; message: string }
> = {
  publish_bad_input: {
    retry: "edit",
    exit_code: 2,
    message: "The checks run before the upload refused the snapshot's description: its license must be a bare SPDX identifier. Nothing was uploaded.",
  },
  publish_output_incomplete: {
    retry: "none",
    exit_code: 3,
    message: "The simulation's output is missing the 2001 file of streamAge, so nothing was uploaded.",
  },
  publish_conflict: {
    retry: "none",
    exit_code: 4,
    message: "A file of this snapshot is already in the repository with different contents. A published file is never overwritten, so the publish stopped before it replaced anything.",
  },
  publish_setup: {
    retry: "none",
    exit_code: 5,
    message: "The gateway's storage credentials or the s3cmd tool are missing on Anvil, so nothing was uploaded.",
  },
  publish_upload_failed: {
    retry: "same",
    exit_code: 6,
    message: "3 of 412 files could not be uploaded. The files already uploaded are kept.",
  },
  publish_verify_failed: {
    retry: "same",
    exit_code: 7,
    message: "Every file was uploaded, but the check afterwards found 2 that are not public, so the snapshot is not published.",
  },
  publish_input_changed: {
    retry: "none",
    exit_code: 8,
    message: "The files of the model inputs in the cache on Anvil are not all the published ones, so this simulation may have read a changed file. Nothing was uploaded. A new simulation downloads the published files again.",
  },
  publish_job_failed: {
    retry: "same",
    exit_code: null,
    message: "The publish job ended without reporting a result. What it had already uploaded is kept.",
  },
  publish_submit_interrupted: {
    retry: "same",
    exit_code: null,
    message: "The gateway never learned what Anvil answered when it submitted the publish job, so it does not know whether the job started. One that did start is harmless: it skips what is already uploaded.",
  },
  anvil_not_configured: {
    retry: "same",
    exit_code: null,
    message: "The gateway's connection to Anvil is not configured, so the publish job was never submitted and nothing was uploaded.",
  },
  anvil_unreachable: {
    retry: "same",
    exit_code: null,
    message: "The gateway could not reach Anvil while it submitted the publish job, so it does not know whether the job started. One that did start is harmless: it skips what is already uploaded.",
  },
  sbatch_rejected: {
    retry: "same",
    exit_code: null,
    message: "SLURM refused the job: invalid account or partition. Nothing was uploaded.",
  },
  internal_error: {
    retry: "same",
    exit_code: null,
    message: "The gateway hit an unexpected problem while it submitted the publish job, so it does not know whether the job started. One that did start is harmless: it skips what is already uploaded.",
  },
};

/** The `about` a fake publish was composed from, as it sits in the stored
 *  `metadata.json` (with the fields the gateway sets). */
const FAKE_PUBLISH_ABOUT = {
  name: "WBM v2 tutorial, 2001, rerun",
  description: "A one-year global run of the v2 tutorial snapshot, published from a snapshot draft.",
  datePublished: "2026-10-07",
  tags: ["tutorial"],
  creator: [{ name: "Test Author", email: "author@example.test" }],
  license: "GPL-3.0-only",
  keywords: ["wbm", "tutorial"],
  url: `https://openghm.org/snapshots/${FAKE_SNAPSHOT_ID}`,
  isBasedOn: [{ kind: "snapshot", id: "fc66a2cdeee9d456f83bc0b0a6f00cd447b0194c124a3bb4008a02990779ec89" }],
};

/** A publish record in a given state. The `variant` of a failed one is its cause. */
export function fakePublish(
  variant: "publishing" | "published" | PublishFailureCause,
  overrides: Partial<PublishRecord> = {}
): PublishRecord {
  const base: PublishRecord = {
    state: "publishing",
    snapshot_id: FAKE_SNAPSHOT_ID,
    metadata: { about: FAKE_PUBLISH_ABOUT },
    attempts: 1,
    slurm_job_id: "12345911",
    remote_job_dir: FAKE_JOB_DIR,
    submitted_at: iso(4 * 60_000),
    finished_at: null,
    failure: null,
    submitted_by: "mock-user-001",
  };
  if (variant === "publishing") return { ...base, ...overrides };
  if (variant === "published") {
    return { ...base, state: "published", finished_at: iso(60_000), ...overrides };
  }
  const f = PUBLISH_FAILURE_FIXTURES[variant];
  return {
    ...base,
    state: "failed",
    finished_at: iso(60_000),
    failure: { cause: variant, ...f },
    ...overrides,
  };
}

/**
 * The fixture behind a preview state key (lib/workspace/preview.ts): a job with
 * the fields that state would really have — a failed one its verdict, a
 * finished one its directories on Anvil. `viewerEmail` is who is looking, so
 * "cancelled by you" can be shown as such.
 */
export function previewDraftJob(
  key: string,
  { overrides = {}, viewerEmail = null }: { overrides?: Partial<Job>; viewerEmail?: string | null } = {}
): Job {
  const [kind, variant] = key.split(":");
  const onAnvil = { work_dir: FAKE_WORK_DIR, remote_job_dir: FAKE_JOB_DIR, files: "present" as const };
  const you = viewerEmail ?? "you@example.test";

  const build = (): Job => {
    if (kind === "cancelling") {
      return fakeDraft("RUNNING", {
        work_dir: FAKE_WORK_DIR,
        remote_job_dir: FAKE_JOB_DIR,
        cancel_requested_at: iso(2 * 60_000),
        cancel_requested_by_email: you,
      });
    }

    // Just submitted: the gateway is still running sbatch, so SLURM has not
    // given the job an id.
    if (kind === "submitted" && variant === "sending") {
      return fakeDraft("SUBMITTED", { slurm_job_id: null });
    }

    // A simulation continued in a second job (ADR 0037): the first ended at its
    // time limit with a saved state. `submitted:continuing` is the gap between
    // the two, with no SLURM id; the others run or ended as job 2.
    if (variant === "continued" || variant === "continuing") {
      const status = kind.toUpperCase() as JobStatus;
      const previous_jobs = [fakePreviousJob(1, "12345601")];
      if (variant === "continuing") {
        return fakeDraft(status, {
          slurm_job_id: null,
          previous_jobs,
          job_number: 1,
          continuation: { number: 2, requested_at: iso(30_000), tries: 0 },
        });
      }
      return fakeDraft(status, {
        ...(status === "COMPLETED" ? { ...onAnvil, slurm_state: "COMPLETED", slurm_exit_code: "0:0", output: fakeOutput() } : {}),
        previous_jobs,
        job_number: 2,
      });
    }

    if (kind === "completed") {
      const base = fakeDraft("COMPLETED", {
        ...onAnvil,
        slurm_state: "COMPLETED",
        slurm_exit_code: "0:0",
        output: fakeOutput(),
      });
      if (variant === "purged") return { ...base, files: "purged" };
      if (variant === "expired") return { ...base, files: "expired", files_expired_at: "2026-11-20T00:00:00Z" };
      if (variant === "expiring") {
        return { ...base, files_expire_at: "2026-12-12T00:00:00Z", storage_bytes: 312e9, storage_files: 1100 };
      }
      if (variant === "legacy") {
        return { ...base, work_dir: null, remote_job_dir: null, files: null, output: null };
      }
      return base;
    }

    if (kind === "publish") {
      // A completed, publishable-or-published draft: `publish:<variant>`, a
      // variant being `publishing`, `published` or the cause of a failure.
      const completed = fakeDraft("COMPLETED", {
        ...onAnvil,
        slurm_state: "COMPLETED",
        slurm_exit_code: "0:0",
        output: fakeOutput(),
        about: FAKE_PUBLISH_ABOUT as unknown as Job["about"],
      });
      const which = (variant ?? "publishing") as Parameters<typeof fakePublish>[0];
      return { ...completed, publish: fakePublish(which) };
    }

    if (kind === "failed") {
      const cause = (variant ?? "wbm_error") as keyof typeof FAILURE_FIXTURES;
      const f = FAILURE_FIXTURES[cause] ?? FAILURE_FIXTURES.wbm_error;
      // The next job could not be submitted, so a job had already ended; the
      // refused state is the next job's own.
      const continued =
        cause === "continuation_failed" || cause === "run_state_incomplete"
          ? { previous_jobs: [fakePreviousJob(1, "12345601")], job_number: cause === "run_state_incomplete" ? 2 : 1 }
          : {};
      return fakeDraft("FAILED", {
        ...onAnvil,
        slurm_state: f.slurm_state,
        slurm_exit_code: f.slurm_exit_code,
        failure: { cause, ...f.failure },
        status_reason: f.failure.message,
        ...continued,
      });
    }

    if (kind === "cancelled") {
      const bySystem = variant === "system";
      return fakeDraft("CANCELLED", {
        ...onAnvil,
        slurm_state: bySystem ? "CANCELLED by 8013088" : "CANCELLED by 2100",
        slurm_exit_code: "0:0",
        failure: {
          cause: bySystem ? "cancelled_by_system" : "cancelled_by_user",
          phase: "run",
          message: bySystem
            ? "SLURM cancelled the job and the gateway had no cancel request for it"
            : "Cancelled at the owner's request",
          excerpt: null,
        },
        cancel_requested_at: bySystem ? null : iso(90 * 60_000),
        cancel_requested_by_email: bySystem ? null : variant === "other" ? "colleague@example.test" : you,
      });
    }

    return fakeDraft(kind.toUpperCase() as JobStatus);
  };

  // A submitted job has what the submit asked SLURM for (`submit_script`).
  const built = build();
  const asked = built.status === "DRAFT" ? {} : { asked_cores: 16, asked_walltime: "22:30" };
  return { ...built, ...asked, ...overrides };
}

/** A WBM log as a v2 run writes it (ADR 0027): one progress line per simulated
 *  day, `Spinup` then `File`, and "All Done!" at the end of a good run. */
function wbmLog({ days, done }: { days: number; done: boolean }): string {
  const lines = ["Reading init: wbm_init/wbm_test.init", "Loading network: hyd_5m_global.asc"];
  const balance = "Balance=(0.00,0.00,0.00,   8.20,  109.09,   0.81,  0.00, 0.00,0.00) Spool+=2";
  lines.push(`Spinup 1/1 (2000-12-31) ${balance}`);
  const start = Date.UTC(2001, 0, 1);
  for (let d = 0; d < days; d++) {
    const date = new Date(start + d * 86_400_000).toISOString().slice(0, 10);
    lines.push(`File wbm_2001.nc (${date}) ${balance}`);
  }
  if (done) lines.push("All Done!");
  return lines.join("\n");
}

/** The three logs a job in this state would have: `undefined` is a stream that
 *  was never written. */
export function fakeLogs(status: JobStatus): Partial<Record<LogStream, string>> {
  if (status === "FAILED") {
    return {
      wbm: wbmLog({ days: 62, done: false }),
      stdout: "openghm: staged 412 files\nopenghm: running wbm.pl",
      stderr: [
        "Use of uninitialized value in numeric lt (<) at /wbm/model/wbm.pl line 2841.",
        "ERROR: cannot open data_init/climate/merra2_prectotcorr_d.init: No such file or directory",
        "  at /wbm/model/RIMS.pm line 1184.",
        "wbm.pl exited with status 1",
      ].join("\n"),
    };
  }
  if (status === "COMPLETED") {
    return {
      wbm: wbmLog({ days: 365, done: true }),
      stdout: "openghm: staged 412 files\nopenghm: running wbm.pl\nopenghm: wrote 16 output files",
      stderr: undefined,
    };
  }
  if (status === "RUNNING" || status === "COMPLETING") {
    return {
      wbm: wbmLog({ days: 131, done: false }),
      stdout: "openghm: staged 412 files\nopenghm: running wbm.pl",
      stderr: undefined,
    };
  }
  return {};
}

/**
 * What SLURM would say about a job in this state (`live` of the status
 * answer, ADR 0027), for the dev preview: a queue reason while waiting, and the
 * walltime and WBM's simulated date while running. Times are relative to now,
 * so "checked 5 s ago" holds whenever the preview is opened.
 */
export function fakeLive(job: Job): JobLive | null {
  const checked_at = iso(5_000);
  if (job.status === "PENDING" || job.status === "SUBMITTED") {
    return {
      checked_at,
      queue_reason: job.status === "PENDING" ? "Priority" : null,
      estimated_start: null,
      time_limit_seconds: 1380,
      progress: null,
    };
  }
  if (job.status === "RUNNING" || job.status === "COMPLETING") {
    const { temporal_range_start: run_start, temporal_range_end: run_end } = job.parameters;
    const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
    const date = "2001-05-12";
    const fraction = (day(date) - day(run_start) + 1) / (day(run_end) - day(run_start) + 1);
    return {
      checked_at,
      queue_reason: null,
      estimated_start: null,
      time_limit_seconds: 1380,
      progress: {
        phase: "run",
        loop: null,
        loops: null,
        date,
        run_start,
        run_end,
        fraction,
        line: "File wbm_2001.nc (2001-05-12) Balance=(0.00,0.00,0.00,   8.20,  109.09,   0.81,  0.00, 0.00,0.00) Spool+=2",
        read_at: iso(5_000),
      },
    };
  }
  return null;
}

/**
 * A `Dataset` (published snapshot) for component tests — e.g.
 * `snapshot-grid.test.tsx`, `snapshot-picker.test.tsx`. This is the one
 * place fake data lives in this frontend (spec.md, `2026-09-23-pick-a-snapshot`),
 * so a test fixture belongs here too rather than as a second hand-built
 * literal that drifts from the spec the next time `just codegen` runs.
 * Every field is real spec shape (`OpenGHMSnapshotMetadata` via `Dataset`),
 * not invented — same rule as the rest of this module.
 */
export function fakeDataset(overrides: Partial<Dataset> = {}): Dataset {
  return {
    $schema: "https://schemas.openghm.org/snapshot-spec/metadata/1.0.0.json",
    id: "fake-dataset-id",
    slug: "fake-dataset",
    about: {
      name: "Fake Snapshot",
      description: "A model snapshot used only in tests.",
      datePublished: "2026-01-01T00:00:00Z",
      tags: ["test"],
      creator: [{ name: "Test Author" }],
      license: "GPL-3.0-only",
      keywords: ["test"],
      url: "https://openghm.org/repository/fake-dataset-id",
    },
    simulation: {
      init: "test.init",
      spatialCoverage: {
        northlimit: 10,
        southlimit: -10,
        eastlimit: 10,
        westlimit: -10,
        units: "Decimal degrees",
        projection: "EPSG:4326",
      },
      resolution: { value: 0.5, unit: "degree" },
      temporalCoverage: { start: "2001-01-01", end: "2001-12-31" },
      inputVariables: [{ role: "precipitation", dataset: "test_precip" }],
      activeProcesses: [],
      outputVariables: [{ name: "discharge", fullName: "Discharge", unit: "m3/s" }],
      recommendedCompute: { cores: 16, walltime: "15:00" },
    },
    uses: {
      container: { image: "wbm", version: "2.0.0", digest: "sha256:fake", oras: "", https: "" },
      modelCode: { name: "wbm", version: "23.9.0", treeHash: "664c291d7a5b98d5587d63b20f0e288fffa7f175d1e389068bfae2f445515190" },
      modelInputs: [{ id: "fake-model-input-id" }],
    },
    runtime: {
      generatedAt: "2026-01-01T00:00:00Z",
      execution: {
        cluster: "anvil",
        cores: 16,
        elapsedWalltime: "12:00",
        startedAt: "2026-01-01T00:00:00Z",
        finishedAt: "2026-01-01T00:12:00Z",
        slurmJobId: "12345",
      },
    },
    codeState: "current",
    spatialResolutionDegrees: 0.5,
    licenseUrl: "https://spdx.org/licenses/GPL-3.0-only.html",
    generatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

// ─── Model parameters ────────────────────────────────────────────────────────

/** A scalar field of the parameter tree, with the defaults a basic, editable
 *  one has. Only what a test names is set. */
export function fakeParamField(
  path: string,
  overrides: Partial<ParamField> = {}
): ParamField {
  return {
    kind: "field",
    key: path.split(".").pop()!.toLowerCase(),
    label: path,
    doc: null,
    tier: "basic",
    path,
    type: "number",
    editable: true,
    current: null,
    default: null,
    unit: null,
    options: null,
    min: null,
    max: null,
    calibration: null,
    calibration_source: null,
    show_if: null,
    ...overrides,
  };
}

/**
 * The resolved parameter tree of a Wyoming-like snapshot (WBM 22.1.1), cut down
 * to a handful of nodes: the wire shape of
 * `GET /api/v1/repository/datasets/{id}/model-parameters`, with a field of each
 * editable type, a read-only dataset, a module that can be switched off, and an
 * advanced field and group.
 */
export function fakeModelParameters(): ModelParameters {
  return {
    code_version: "22.1.1",
    groups: [
      {
        kind: "group",
        key: "region_period",
        label: "Region and period",
        doc: null,
        tier: "basic",
        children: [
          {
            kind: "group",
            key: "spinup",
            label: "Spin-up",
            doc: null,
            tier: "basic",
            children: [
              fakeParamField("Spinup.Loops", {
                key: "loops",
                label: "Spin-up loops",
                type: "int",
                current: "0",
                default: 0,
                min: 0,
              }),
              fakeParamField("Spinup.Start", {
                key: "start",
                label: "Spin-up start",
                type: "date",
                current: "2001-01-01",
                show_if: "loops > 0",
              }),
            ],
          },
        ],
      },
      {
        kind: "group",
        key: "land",
        label: "Land surface and soil",
        doc: null,
        tier: "basic",
        children: [
          {
            kind: "group",
            key: "soil_runoff",
            label: "Soil moisture and runoff",
            doc: null,
            tier: "basic",
            children: [
              fakeParamField("wbmParam.alpha", {
                key: "alpha",
                label: "Soil moisture drying coefficient",
                current: "5",
                default: 5,
                calibration: [1, 20],
                calibration_source: "Grogan et al. 2022, Table 1",
                doc: "1 wet, 10 drier, 20 dry. A larger alpha makes AET less water-limited.",
              }),
              fakeParamField("wbmParam.Infiltration", {
                key: "infiltration",
                label: "Infiltration method",
                type: "enum",
                current: "FrAMES",
                default: "FrAMES",
                options: [
                  { value: "FrAMES", label: "FrAMES" },
                  { value: "HBV", label: "HBV" },
                ],
              }),
              fakeParamField("wbmParam.endorheicDir", {
                key: "endorheic_dir",
                label: "Endorheic directions",
                type: "bool01",
                current: "0",
                default: 0,
              }),
              fakeParamField("wbmParam.RhRt2", {
                key: "rhrt2",
                label: "Runoff storage release coefficient",
                type: "dataset",
                editable: false,
                current: "0.56",
                default: 0.56,
              }),
              fakeParamField("wbmParam.groundWatBETA", {
                key: "gw_beta",
                label: "Groundwater baseflow coefficient",
                type: "dataset",
                edit_as: "number",
                current: "/wbm/data_init/groundwater/beta.init",
                default: 0.0167,
                unit: "1/day",
              }),
              fakeParamField("wbmParam.HBV_Beta", {
                key: "hbv_beta",
                label: "HBV direct infiltration recharge factor",
                tier: "advanced",
                current: null,
                default: 60,
                show_if: "infiltration == HBV",
              }),
              fakeParamField("wbmParam.maxRffStorage", {
                key: "max_rff_storage",
                label: "Runoff storage limit",
                tier: "advanced",
                current: "1000",
                default: 1000,
                unit: "mm",
                min: 0,
              }),
            ],
          },
          {
            kind: "group",
            key: "glaciers",
            label: "Glaciers",
            doc: null,
            tier: "basic",
            children: [
              {
                kind: "module",
                key: "glaciated_area_runoff",
                name: "Runoff from Glaciated Areas",
                doc: "WBM reads rasterized glacier area and glacier runoff.",
                tier: "basic",
                path: "Glaciers",
                state: "on",
                switch_off: true,
                children: [
                  fakeParamField("Glaciers.glMelt", {
                    key: "melt",
                    label: "Glacier melt",
                    type: "dataset",
                    editable: false,
                    current: "/wbm/data_init/glacier_melt.init",
                  }),
                  fakeParamField("Glaciers.glRatio", {
                    key: "ratio",
                    label: "Glacier melt ratio",
                    current: "1",
                    default: 1,
                  }),
                ],
              },
            ],
          },
        ],
      },
      {
        kind: "group",
        key: "review",
        label: "Review",
        doc: null,
        tier: "basic",
        children: [
          {
            kind: "group",
            key: "run_details",
            label: "Run details",
            doc: null,
            tier: "basic",
            children: [
              fakeParamField("Comment", {
                key: "title",
                label: "Run description",
                type: "string",
                current: "Wyoming baseline",
                doc: "Free text kept in the init.",
              }),
            ],
          },
        ],
      },
    ],
  };
}

/**
 * `fakeModelParameters` in the shape the backend really serves for a 23.9.0 snapshot: the spin-up group of
 * `region_period` also has its end and Save_Vars.
 */
export function fakeStepTree(): ModelParameters {
  const tree = fakeModelParameters();
  const region = tree.groups[0] as ParamGroup;
  const spinup = region.children[0] as ParamGroup;
  spinup.children.push(
    fakeParamField("Spinup.End", {
      key: "end",
      label: "Spin-up end",
      type: "date",
      current: null,
      show_if: "loops > 0",
    }),
    fakeParamField("Spinup.Save_Vars", {
      key: "save_vars",
      label: "Save spin-up aggregates",
      type: "enum",
      tier: "advanced",
      current: null,
      default: 0,
      options: [
        { value: "0", label: "0" },
        { value: "1", label: "1" },
        { value: "2", label: "2" },
      ],
    })
  );
  return tree;
}

/** An entry of a field's `candidates`: a dataset of the model input, one WBM can read unless
 *  `disabled` says why not. */
export function fakeCandidate(path: string, overrides: Partial<DatasetCandidate> = {}): DatasetCandidate {
  const code = path.split("/").pop()!.replace(/\.init$/, "");
  return {
    value: path,
    name: code,
    code,
    time_series: "yearly_clim",
    unit: "fraction",
    disabled: null,
    ...overrides,
  };
}

/** The precipitation dataset of the fork tests: a field that reads a data `.init`, which the draft
 *  can edit as its own copy. */
export const FORK_PRECIP_INIT = "/wbm/data/climate/precip/merra2_prectotcorr_d.init";
/** A dataset of the model input that WBM 23.9.0 refuses for its `Code_Name`, which a copy repairs. */
export const FORK_REPAIRED_INIT = "/wbm/data_init/irrigation/irrEfficiency.init";

/**
 * A v2-like tree (WBM 23.9.0) for the tests of dataset forks (ADR 0039): a precipitation dataset
 * field that reads a data `.init` and can be copied, a number field that cannot, and Glaciers
 * switched on with datasets, one of which needs a copy to be used (`repair`).
 */
export function fakeForkTree(): ModelParameters {
  const area = fakeCandidate("/wbm/data_init/glaciers/area_1km.init", { name: "Glacier area fraction, 1 km" });
  const repaired = fakeCandidate(FORK_REPAIRED_INIT, {
    name: "Irrigation efficiency",
    repair: "Its Code_Name (fao_irrEfficiency) differs from its file name, which WBM 23.9.0 refuses. A copy made for the run repairs it.",
  });
  return {
    code_version: "23.9.0",
    groups: [
      {
        kind: "group",
        key: "climate",
        label: "Climate",
        doc: null,
        tier: "basic",
        children: [
          fakeParamField("MT_Precip.Primary", {
            key: "primary",
            label: "Primary dataset",
            type: "dataset",
            editable: false,
            forkable: true,
            current: FORK_PRECIP_INIT,
          }),
          fakeParamField("MT_Precip.Scale", {
            key: "scale",
            label: "Precipitation scale factor",
            current: "1",
            default: 1,
          }),
        ],
      },
      {
        kind: "group",
        key: "land",
        label: "Land surface and soil",
        doc: null,
        tier: "basic",
        children: [
          {
            kind: "module",
            key: "glaciated_area_runoff",
            name: "Runoff from Glaciated Areas",
            doc: null,
            tier: "basic",
            path: "Glaciers",
            state: "off",
            switch_off: false,
            switch_on: true,
            switch_on_reason: null,
            candidates: null,
            children: [
              fakeParamField("Glaciers.glMelt", {
                key: "melt", label: "Glacier melt discharge", type: "dataset", required: true,
                candidates: [fakeCandidate("/wbm/data_init/glaciers/discharge_m.init", { name: "Glacier discharge, monthly", unit: "m3/sec" })],
                forkable: true, unit: "m3/s",
              }),
              fakeParamField("Glaciers.glArea", {
                key: "area", label: "Glacier area fraction", type: "dataset", required: true,
                candidates: [area, repaired], forkable: true, unit: "fraction",
              }),
            ],
          },
        ],
      },
    ],
  };
}

/**
 * The resolved tree of a v2-like snapshot (WBM 23.9.0) that has its modules off, cut down to
 * four of them: Glaciers, which can be switched on (each field is offered the dataset of its own
 * unit, and the area fraction has one that WBM 23.9.0 cannot read); Irrigation, which cannot (it
 * requires a file); Impervious, a module that is itself a dataset and takes a constant too; and
 * DIN, whose dataset fields have no unit, so they take constants alone, with a required scalar
 * that has a default.
 */
export function fakeSwitchOnTree(): ModelParameters {
  const melt = fakeCandidate("/wbm/data_init/glaciers/discharge_m.init", {
    name: "Glacier discharge, monthly", time_series: "monthly", unit: "m3/sec",
  });
  const volume = fakeCandidate("/wbm/data_init/glaciers/volume_y.init", {
    name: "Glacier volume, yearly", time_series: "yearly", unit: "m3",
  });
  const area = fakeCandidate("/wbm/data_init/glaciers/area_1km.init", {
    name: "Glacier area fraction, 1 km",
  });
  const renamed = fakeCandidate("/wbm/data_init/irrigation/efficiency.init", {
    name: "Irrigation efficiency",
    disabled: "Its Code_Name (fao_irrEfficiency) differs from its file name, which WBM 23.9.0 refuses.",
  });
  const areaChoices = [area, renamed];
  return {
    code_version: "23.9.0",
    groups: [
      {
        kind: "group",
        key: "land",
        label: "Land surface and soil",
        doc: null,
        tier: "basic",
        children: [
          {
            kind: "module",
            key: "glaciated_area_runoff",
            name: "Runoff from Glaciated Areas",
            doc: "WBM reads rasterized glacier area and glacier runoff.",
            tier: "basic",
            path: "Glaciers",
            state: "off",
            switch_off: false,
            switch_on: true,
            switch_on_reason: null,
            candidates: null,
            children: [
              fakeParamField("Glaciers.glMelt", {
                key: "melt", label: "Glacier melt discharge", type: "dataset", required: true, candidates: [melt],
                unit: "m3/s",
              }),
              fakeParamField("Glaciers.glArea", {
                key: "area", label: "Glacier area fraction", type: "dataset", required: true, candidates: areaChoices,
                unit: "fraction",
              }),
              fakeParamField("Glaciers.glVolume", {
                key: "volume", label: "Glacier water volume", type: "dataset", required: false,
                candidates: [volume], unit: "m3/pixel",
              }),
            ],
          },
          {
            kind: "module",
            key: "irrigated_crops",
            name: "Irrigated crops",
            doc: null,
            tier: "basic",
            path: "Irrigation",
            state: "off",
            switch_off: false,
            switch_on: false,
            switch_on_reason: "It needs a file, which cannot be chosen here yet: Crop parameter file (Irrigation.CropParFile).",
            candidates: null,
            children: [fakeParamField("Irrigation.ReturnCoeff", { label: "Return coefficient", editable: false })],
          },
          {
            kind: "module",
            key: "impervious_surface_runoff",
            name: "Impervious surface runoff",
            doc: null,
            tier: "basic",
            path: "Impervious",
            state: "off",
            switch_off: false,
            switch_on: true,
            switch_on_reason: null,
            edit_as: "number",
            candidates: [area, renamed],
            children: [],
          },
          {
            kind: "module",
            key: "nitrogen",
            name: "Nitrogen tracking",
            doc: null,
            tier: "basic",
            path: "DIN",
            state: "off",
            switch_off: false,
            switch_on: true,
            switch_on_reason: null,
            candidates: null,
            children: [
              fakeParamField("DIN.luSub", {
                key: "lu_sub", label: "Developed land fraction", type: "dataset", required: true, edit_as: "number",
              }),
              fakeParamField("DIN.scale", {
                key: "scale", label: "Loading scale", required: true, default: 2, min: 0,
              }),
            ],
          },
        ],
      },
    ],
  };
}

// ─── A module the snapshot has on, given another dataset ─────────────────────

export const EVAP_INPUT = { id: "e".repeat(64), name: "Climate E", category: "Climate" };
export const EVAP_OTHER_INPUT = { id: "f".repeat(64), name: "Evaporation F", category: "Climate" };
/** The dataset `openWaterEvap` reads in the snapshot, one of the draft's own model inputs. */
export const EVAP_OWN = "/wbm/data/climate/evwater/merra2_evwater_dc.init";
/** Another evaporation dataset, of an input the draft does not list: choosing it adds the input. */
export const EVAP_ALT = "/wbm/data/climate/evwater/other_evwater_d.init";

/**
 * A snapshot that has open-water evaporation and impervious runoff on (each is itself a dataset), and Reservoirs, a
 * module whose key holds a block: the backend serves the dataset the module reads now (`current`) and the datasets
 * it can read instead (`candidates`) for the first two, and none for the block module.
 */
export function fakeOnModuleDatasetTree(): ModelParameters {
  const own = fakeChoice(EVAP_OWN, EVAP_INPUT, "", {
    name: "MERRA-2 open-water evaporation", unit: "mm/day", current: true, linked: true,
  });
  const other = fakeChoice(EVAP_ALT, EVAP_OTHER_INPUT, "", {
    name: "Other open-water evaporation", unit: "mm/day", current: false, linked: false,
  });
  return {
    code_version: "23.9.0",
    groups: [
      {
        kind: "group",
        key: "climate",
        label: "Climate",
        doc: null,
        tier: "basic",
        children: [
          {
            kind: "module",
            key: "open_water_evaporation",
            name: "Evaporation from Open Water",
            doc: null,
            tier: "basic",
            path: "openWaterEvap",
            state: "on",
            switch_off: true,
            switch_on: false,
            switch_on_reason: null,
            edit_as: null,
            current: EVAP_OWN,
            candidates: [own, other],
            children: [],
          },
          {
            kind: "module",
            key: "impervious_surface_runoff",
            name: "Impervious Surface Runoff",
            doc: null,
            tier: "basic",
            path: "Impervious",
            state: "on",
            switch_off: true,
            switch_on: false,
            switch_on_reason: null,
            edit_as: "number",
            current: "0.25",
            candidates: [
              fakeChoice("/wbm/data_init/landcover/impervious_a.init", EVAP_INPUT, "Impervious surfaces", {
                name: "Impervious A", unit: "fraction", linked: false,
              }),
            ],
            children: [],
          },
          {
            kind: "module",
            key: "reservoirs",
            name: "Reservoirs",
            doc: null,
            tier: "basic",
            path: "Reservoirs",
            state: "on",
            switch_off: true,
            switch_on: false,
            switch_on_reason: null,
            candidates: null,
            current: null,
            children: [],
          },
        ],
      },
    ],
  };
}

// ─── Dataset choices (ADR 0046) ──────────────────────────────────────────────

export const CLIMATE_A = { id: "a".repeat(64), name: "Climate A", category: "Climate" };
export const CLIMATE_B = { id: "b".repeat(64), name: "Climate B", category: "Climate" };
export const SOIL_S = { id: "5".repeat(64), name: "Soil S", category: "Soil" };
export const GLACIERS_G = { id: "9".repeat(64), name: "Glaciers G", category: "Glaciers" };
export const PRECIP_A = "/wbm/data/climate/precip/a_precip.init";
export const PRECIP_A_WIDE = "/wbm/data_init/climate/a_precip.init";
export const PRECIP_B = "/wbm/data/climate/precip/b_precip.init";
export const TEMP_A = "/wbm/data/climate/airTemp/a_temp.init";
export const TEMP_B = "/wbm/data/climate/airTemp/b_temp.init";
export const AWC_S = "/wbm/data_init/soil/awc_30min.init";
export const AWC_S_FINE = "/wbm/data_init/soil/awc_5min.init";

/** A catalogue-wide choice: `fakeCandidate` with the input, subcategory and coverage ADR 0046 adds. */
export function fakeChoice(
  value: string,
  input: { id: string; name: string; category: string },
  subcategory: string,
  overrides: Partial<DatasetCandidate> = {}
): DatasetCandidate {
  return fakeCandidate(value, {
    name: `${input.name}: ${value.split("/").pop()!.replace(/\.init$/, "")}`,
    time_series: "daily",
    unit: "mm/day",
    model_input: input,
    subcategory,
    temporal_coverage: { start: "2000-01-01", end: "2015-12-31" },
    current: false,
    linked: true,
    ...overrides,
  });
}

/**
 * A v2-like tree (WBM 23.9.0) whose data fields are marked (ADR 0046): precipitation and air
 * temperature read Climate A and are offered Climate B's too (an input the snapshot does not link),
 * two descriptors of Climate A's precipitation differ only in their dates, and the soil's available
 * water capacity reads a file the catalogue does not list.
 */
export function fakeChoiceTree(): ModelParameters {
  const precip = [
    fakeChoice(PRECIP_A, CLIMATE_A, "Precipitation", { current: true, name: "A precipitation" }),
    fakeChoice(PRECIP_A_WIDE, CLIMATE_A, "Precipitation", {
      name: "A precipitation",
      temporal_coverage: { start: "1980-01-01", end: "2018-12-31" },
    }),
    fakeChoice(PRECIP_B, CLIMATE_B, "Precipitation", { name: "B precipitation", linked: false }),
  ];
  const temp = [
    fakeChoice(TEMP_A, CLIMATE_A, "Mean daily air temperature", { current: true, name: "A air temperature", unit: "C" }),
    fakeChoice(TEMP_B, CLIMATE_B, "Mean daily air temperature", { name: "B air temperature", unit: "C", linked: false }),
  ];
  const awc = [
    fakeChoice(AWC_S, SOIL_S, "Soil available water capacity", { name: "Soil AWC 30 arc-minute", time_series: "", unit: "", temporal_coverage: null }),
    fakeChoice(AWC_S_FINE, SOIL_S, "Soil available water capacity", { name: "Soil AWC 5 arc-minute", time_series: "", unit: "", temporal_coverage: null }),
  ];
  return {
    code_version: "23.9.0",
    groups: [
      {
        kind: "group",
        key: "climate",
        label: "Climate forcing",
        doc: null,
        tier: "basic",
        children: [
          fakeParamField("MT_Precip.Primary", { key: "primary", label: "Precipitation", type: "dataset", editable: true, candidates: precip, current: PRECIP_A, unit: null }),
          fakeParamField("MT_airT.Primary", { key: "primary", label: "Mean daily air temperature", type: "dataset", editable: true, candidates: temp, current: TEMP_A, unit: null }),
        ],
      },
      {
        kind: "group",
        key: "land",
        label: "Land",
        doc: null,
        tier: "basic",
        children: [
          fakeParamField("soilAWCapacity", {
            key: "awc",
            label: "Soil available water capacity",
            type: "dataset",
            editable: true,
            candidates: awc,
            current: "NETCDF:/wbm/data/soil/AWC.nc:layer",
            unit: "mm/m",
          }),
        ],
      },
    ],
  };
}

// ─── File choices (ADR 0047) ─────────────────────────────────────────────────

export const NETWORKS_N = { id: "4".repeat(64), name: "Networks N", category: "Digital river network" };
export const MASKS_M = { id: "6".repeat(64), name: "Masks M", category: "Masks" };
export const NET_WYOMING = "/wbm/data/network/Wyoming_05min_flwdir.asc";
export const NET_MERRIMACK = "/wbm/data/network/Merrimack_stn210_Subset.tif";
export const MASK_STATE = "/wbm/data/masks/state_6min.ascii";
export const TABLE_STATE = "/wbm/data/masks/state.txt";
export const MASK_OTHER = "/wbm/data/masks/other.asc";
export const TABLE_OTHER = "/wbm/data/masks/other.csv";

/** A file candidate: `fakeChoice` with the kind and the partner file ADR 0047 adds. */
export function fakeFileChoice(
  value: string,
  input: { id: string; name: string; category: string },
  subcategory: string,
  kind: "raster" | "table" | "block",
  overrides: Partial<DatasetCandidate> = {}
): DatasetCandidate {
  return fakeChoice(value, input, subcategory, {
    name: value.split("/").pop()!,
    time_series: "",
    unit: "",
    temporal_coverage: null,
    kind,
    with: null,
    ...overrides,
  });
}

/** The marked file fields of a Wyoming-like snapshot: the river network (two files to choose from) and the
 *  mask's raster and table, which are chosen together. */
export function fakeFileTree(): ModelParameters {
  const network = [
    fakeFileChoice(NET_WYOMING, NETWORKS_N, "Digital river network flow direction", "raster", { current: true, name: "Wyoming 5 arc-minute" }),
    fakeFileChoice(NET_MERRIMACK, NETWORKS_N, "Digital river network flow direction", "raster", { name: "Merrimack subset" }),
  ];
  const masks = [
    fakeFileChoice(MASK_STATE, MASKS_M, "", "raster", { current: true, name: "State mask", with: { "Runoff_mask.attFile": TABLE_STATE } }),
    fakeFileChoice(MASK_OTHER, MASKS_M, "", "raster", { name: "Other mask", with: { "Runoff_mask.attFile": TABLE_OTHER } }),
  ];
  const tables = [
    fakeFileChoice(TABLE_STATE, MASKS_M, "", "table", { current: true, name: "State mask", with: { "Runoff_mask.maskFile": MASK_STATE } }),
    fakeFileChoice(TABLE_OTHER, MASKS_M, "", "table", { name: "Other mask", with: { "Runoff_mask.maskFile": MASK_OTHER } }),
  ];
  return {
    code_version: "22.1.1",
    groups: [
      {
        kind: "group",
        key: "region_period",
        label: "Region and period",
        doc: null,
        tier: "basic",
        children: [
          fakeParamField("Network", { key: "network", label: "River network", type: "dataset", editable: true, candidates: network, current: NET_WYOMING, unit: null }),
          fakeParamField("Runoff_mask.maskFile", { key: "mask_file", label: "Polygon ID raster", type: "dataset", editable: true, candidates: masks, current: MASK_STATE, unit: null }),
          fakeParamField("Runoff_mask.attFile", { key: "att_file", label: "Polygon attribute file", type: "file", editable: true, candidates: tables, current: TABLE_STATE, unit: null }),
        ],
      },
    ],
  };
}

// ─── Dataset rows: region, basin IDs, polygons, crops, climate, soil ──

export const CROPS_C = { id: "7".repeat(64), name: "Crops C", category: "Crops" };
export const NET_GLOBAL = "/wbm/data/network/Global_05min_flwdir.asc";
export const BASIN_WYOMING = "/wbm/data/network/Wyoming_05min_basinID.asc";
export const BASIN_GLOBAL = "/wbm/data/network/Global_05min_basinID.asc";
export const CROP_CSV = "/wbm/data_init/irrigation/CropPar_v1.csv";
export const CROP_CSV_OTHER = "/wbm/data_init/irrigation/CropPar_v2.csv";

/**
 * `fakeChoiceTree` (climate from Climate A, soil) with the file fields of a Wyoming-like snapshot added:
 * the river network named as networks are ("... flow direction"), the basin IDs, the polygon raster and
 * its table, and a crop parameter file from a Crops input. Every row a Region & data step can sort.
 */
export function fakeDataTree(): ModelParameters {
  const tree = fakeChoiceTree();
  const network = [
    fakeFileChoice(NET_WYOMING, NETWORKS_N, "Digital river network flow direction", "raster", { current: true, name: "Wyoming 5 arc-minute flow direction", network: { resolution: { value: 5, unit: "arc-minute" }, cells: 67480 } }),
    fakeFileChoice(NET_GLOBAL, NETWORKS_N, "Digital river network flow direction", "raster", { name: "Global 5 arc-minute flow direction", network: { resolution: { value: 5, unit: "arc-minute" }, cells: null } }),
  ];
  const basins = [
    fakeFileChoice(BASIN_WYOMING, NETWORKS_N, "Digital river network basin ID", "raster", { current: true, name: "Wyoming 5 arc-minute basin IDs" }),
    fakeFileChoice(BASIN_GLOBAL, NETWORKS_N, "Digital river network basin ID", "raster", { name: "Global 5 arc-minute basin IDs" }),
  ];
  const masks = [
    fakeFileChoice(MASK_STATE, MASKS_M, "", "raster", { current: true, name: "State mask", with: { "Runoff_mask.attFile": TABLE_STATE } }),
    fakeFileChoice(MASK_OTHER, MASKS_M, "", "raster", { name: "Other mask", with: { "Runoff_mask.attFile": TABLE_OTHER } }),
  ];
  const tables = [
    fakeFileChoice(TABLE_STATE, MASKS_M, "", "table", { current: true, name: "State mask", with: { "Runoff_mask.maskFile": MASK_STATE } }),
    fakeFileChoice(TABLE_OTHER, MASKS_M, "", "table", { name: "Other mask", with: { "Runoff_mask.maskFile": MASK_OTHER } }),
  ];
  const crops = [
    fakeFileChoice(CROP_CSV, CROPS_C, "Crop parameter file", "table", { current: true, name: "Crop parameters v1" }),
    fakeFileChoice(CROP_CSV_OTHER, CROPS_C, "Crop parameter file", "table", { name: "Crop parameters v2" }),
  ];
  const field = (path: string, label: string, candidates: DatasetCandidate[], current: string) =>
    fakeParamField(path, { key: path, label, type: "dataset", editable: true, candidates, current, unit: null });
  tree.groups.push({
    kind: "group",
    key: "region_period",
    label: "Region and period",
    doc: null,
    tier: "basic",
    children: [
      field("Network", "River network", network, NET_WYOMING),
      field("Runoff_mask.maskFile", "Polygon ID raster", masks, MASK_STATE),
      field("Runoff_mask.attFile", "Polygon attribute file", tables, TABLE_STATE),
      field("Runoff_mask.basinIDFile", "Basin ID raster", basins, BASIN_WYOMING),
      field("Irrigation.CropParFile", "Crop parameter file", crops, CROP_CSV),
    ],
  });
  return tree;
}

// ─── Source water tracking by land area: the polygon pair and its columns ────

/** The columns of `TABLE_STATE` and `TABLE_OTHER`, as the gateway reads their header lines. */
export const STATE_COLUMNS = ["Min", "Max", "red", "green", "blue", "name"];
export const OTHER_COLUMNS = ["ID", "label"];

/**
 * A new snapshot draft's tree (WBM 23.9.0) with `Runoff_mask` off and switchable: the polygon pair is chosen
 * from two polygon sets on the row, and the ID and name columns from the header of the table chosen (nothing
 * is chosen yet, so `column_table` is null), as the gateway serves a module that can be switched on.
 */
export function fakeRunoffMaskTree(): ModelParameters {
  const masks = [
    fakeFileChoice(MASK_STATE, MASKS_M, "", "raster", { name: "State mask", linked: false, with: { "Runoff_mask.attFile": TABLE_STATE } }),
    fakeFileChoice(MASK_OTHER, MASKS_M, "", "raster", { name: "Other mask", linked: false, with: { "Runoff_mask.attFile": TABLE_OTHER } }),
  ];
  const tables = [
    fakeFileChoice(TABLE_STATE, MASKS_M, "", "table", { name: "State mask", linked: false, with: { "Runoff_mask.maskFile": MASK_STATE } }),
    fakeFileChoice(TABLE_OTHER, MASKS_M, "", "table", { name: "Other mask", linked: false, with: { "Runoff_mask.maskFile": MASK_OTHER } }),
  ];
  const tableColumns = {
    [TABLE_STATE]: { names: STATE_COLUMNS, note: null },
    [TABLE_OTHER]: { names: OTHER_COLUMNS, note: null },
  };
  const column = (path: string, label: string) =>
    fakeParamField(path, {
      key: path.split(".").pop(),
      label,
      type: "column",
      editable: true,
      required: true,
      column_of: "Runoff_mask.attFile",
      table_columns: tableColumns,
      column_table: null,
    });
  return {
    code_version: "23.9.0",
    groups: [
      {
        kind: "group",
        key: "outputs",
        label: "Outputs",
        doc: null,
        tier: "basic",
        children: [
          {
            kind: "module",
            key: "source_water_by_land_area",
            name: "Source water tracking by land area",
            doc: null,
            tier: "basic",
            path: "Runoff_mask",
            state: "off",
            switch_off: false,
            switch_on: true,
            switch_on_reason: null,
            candidates: null,
            children: [
              {
                kind: "group",
                key: "polygon",
                label: "Polygon masks",
                doc: null,
                tier: "basic",
                children: [
                  fakeParamField("Runoff_mask.maskFile", {
                    key: "mask_file", label: "Polygon ID raster", type: "dataset", required: true, candidates: masks, unit: null,
                  }),
                  fakeParamField("Runoff_mask.attFile", {
                    key: "att_file", label: "Polygon attribute file", type: "file", required: true, candidates: tables, unit: null,
                  }),
                ],
              },
              column("Runoff_mask.colID", "ID column"),
              column("Runoff_mask.colName", "Name column"),
            ],
          },
        ],
      },
    ],
  };
}

// ─── Irrigated Crops: the crop area, the crop parameter file and the efficiency from the Crops input ────

export const CROP_AREA_INIT = "/wbm/data_init/crops/mirca_cropAreaFraction.init";
export const CROP_AREA_OTHER_INIT = "/wbm/data_init/crops/crop_area_fraction.init";
export const CROP_TABLE_INIT = "/wbm/data_init/crops/MIRCA2000_average_landCoverParameters.csv";
export const IRR_EFFICIENCY_INIT = "/wbm/data_init/irrigation/irrEfficiency.init";

/**
 * A new snapshot draft's tree (WBM 26.10.0) with `Irrigation` off and switchable, as the gateway serves a code
 * basis that links no Crops input: the crop area (which also takes a constant), the irrigation efficiency and the
 * crop parameter file are each chosen from the Crops input's datasets of their subcategory, none of them linked.
 */
export function fakeIrrigationTree(): ModelParameters {
  const area = [
    fakeChoice(CROP_AREA_INIT, CROPS_C, "Total cropland area", { name: "MIRCA2000 crop area as fraction of cell area", linked: false, time_series: "", temporal_coverage: null, unit: "fraction" }),
    fakeChoice(CROP_AREA_OTHER_INIT, CROPS_C, "Total cropland area", { name: "Crop area fraction (MIRCA2000)", linked: false, time_series: "", temporal_coverage: null, unit: "fraction" }),
  ];
  const efficiency = [
    fakeChoice(IRR_EFFICIENCY_INIT, CROPS_C, "Irrigation efficiency", { name: "Irrigation efficiency", linked: false, time_series: "yearly_clim", temporal_coverage: null, unit: "fraction" }),
  ];
  // its groups are Irrigated_av and Rainfed_av, so WBM reads it only with the land collapse "average": the choice sets that
  const table = [
    fakeFileChoice(CROP_TABLE_INIT, CROPS_C, "Crop parameter file", "table", {
      name: "MIRCA2000 average land cover (crop) parameters", linked: false, with: { landCollapse: "average" },
    }),
  ];
  return {
    code_version: "26.10.0",
    groups: [
      {
        kind: "group",
        key: "water_use",
        label: "Water use",
        doc: null,
        tier: "basic",
        children: [
          {
            kind: "module",
            key: "irrigated_crops",
            name: "Irrigated Crops",
            doc: null,
            tier: "basic",
            path: "Irrigation",
            state: "off",
            switch_off: false,
            switch_on: true,
            switch_on_reason: null,
            candidates: null,
            children: [
              fakeParamField("Irrigation.CropAreaFrac", {
                key: "crop_area_frac", label: "Crop area fraction", type: "dataset", required: true, edit_as: "number", candidates: area, unit: "fraction",
              }),
              fakeParamField("Irrigation.CropParFile", {
                key: "crop_par_file", label: "Crop parameter file", type: "file", required: true, candidates: table, unit: null,
                doc: "A table whose groups are Irrigated_av and Rainfed_av is read only with Land cover aggregation average: choosing it sets Land cover aggregation to average.",
              }),
              fakeParamField("Irrigation.IrrEfficiency", {
                key: "efficiency", label: "Irrigation efficiency", type: "dataset", required: false, candidates: efficiency, unit: null,
              }),
            ],
          },
        ],
      },
      {
        kind: "group",
        key: "land",
        label: "Land",
        doc: null,
        tier: "basic",
        children: [
          fakeParamField("landCollapse", {
            key: "land_collapse", label: "Land cover aggregation", type: "enum", editable: true,
            options: [{ value: "", label: "" }, { value: "average", label: "average" }, { value: "dominant", label: "dominant" }],
            show_if: "land.land_cover.land_cover_et@enabled or water_use.use.irrigated_crops@enabled",
          }),
        ],
      },
    ],
  };
}

// ─── Reservoirs: the dam descriptor of the Hydroinfrastructure input ────

export const HYDRO_H = { id: "8".repeat(64), name: "Hydro H", category: "Hydroinfrastructure" };
export const DAMS_INIT = "/wbm/data_init/dams/HydConDams_Global_v2.0.init";

/**
 * A new snapshot draft's tree (WBM 26.10.0) with `Reservoirs` off and switchable: its key holds the path of a
 * descriptor that holds the block, chosen from the Hydroinfrastructure input's (not linked); its settings are the
 * descriptor's, so they are neither editable nor required.
 */
export function fakeReservoirsTree(): ModelParameters {
  const dams = [
    fakeFileChoice(DAMS_INIT, HYDRO_H, "Reservoirs", "block", { name: "Hydrologically Consistent Dams Database v2.0", linked: false }),
  ];
  return {
    code_version: "26.10.0",
    groups: [
      {
        kind: "group",
        key: "water_use",
        label: "Water use",
        doc: null,
        tier: "basic",
        children: [
          {
            kind: "module",
            key: "reservoirs",
            name: "Reservoirs",
            doc: null,
            tier: "basic",
            path: "Reservoirs",
            state: "off",
            switch_off: false,
            switch_on: true,
            switch_on_reason: null,
            candidates: dams,
            children: [
              fakeParamField("Reservoirs.File", { key: "file", label: "Reservoir file", type: "file", editable: false, required: false }),
              fakeParamField("Reservoirs.SkipLines", { key: "skip_lines", label: "Header lines to skip", type: "int", editable: false, required: false, default: 0 }),
            ],
          },
        ],
      },
    ],
  };
}
