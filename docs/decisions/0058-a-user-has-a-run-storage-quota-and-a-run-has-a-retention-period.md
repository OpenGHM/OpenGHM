# ADR 0058 — A user has a run storage quota and a run has a retention period

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-12-05 |
| **Affects** | `web-gateway/backend/app/services/run_storage.py`, `retention.py`, `job_script.py`, `slurm.py`, `background_sync.py`, `app/api/v1/jobs.py`, `repository.py`, `users.py`, `app/core/config.py`, `app/models/job.py`, `user.py`; `web-gateway/frontend` (Review card, run page, runs list, admin user page); [`../architecture/gateway.md`](../architecture/gateway.md); builds on [ADR 0023](0023-simulation-output-stays-on-scratch.md), [ADR 0024](0024-who-may-run-a-simulation.md), [ADR 0026](0026-how-a-job-verdict-is-reached.md), [ADR 0037](0037-a-run-longer-than-one-job-continues-in-the-next-job.md), [ADR 0048](0048-a-draft-asks-slurm-for-what-its-snapshots-measured-run-needed.md) |

**Temporary change, 2026-12-24:** `RUN_RETENTION_DAYS` is 30, not the 14 decided below. It goes back to 14 in January 2027.\
While it is 30, Anvil's per-file purge can remove a run's oldest files before the gateway removes the run.

## Context

Every run executes as the one shared account `x-openghm` and writes to `ANVIL_OUTPUT_BASE/<sim_id>` on Anvil scratch
(quota 100 TB and 1 million files, shared by everyone). The only limit on a person was `JOB_MAX_ACTIVE_PER_USER` (2),
which bounds allocation, not disk. Measured on 2026-12-05: a CONUS 2-year snapshot run 2.1 GB; Wyoming 10 years of
tracking 43 GB; Global 10 years of tracking 531 GB (about 52 GB a year for its variable set, one variable-year of daily
output about 1 GB, run state 9 GB, about 1,100 files); Global one month with 2 variables 233 MB of output and 1.2 GB of run
state. A handful of Global runs fill a share of scratch that nobody can answer for.

Anvil purges files untouched for 30 days, per file, which can leave half a run: a run's oldest files go while its newest
stay, and the run page cannot tell.

## Decision

1. **A default limit per user: 1 TB of run storage and 10,000 files** (`RUN_STORAGE_QUOTA_BYTES`,
   `RUN_STORAGE_QUOTA_FILES`), summed over that user's runs still on scratch. admin and staff are measured and never
   refused, as they are exempt from `JOB_MAX_ACTIVE_PER_USER`. A test run (ADR 0057) writes no output and is not counted.
2. **An administrator can set another limit for one user** (`storage_quota_bytes`, `storage_quota_files` on the user
   document, `PATCH /users/{id}`; `null` is the default). The admin's user page shows the user's usage against the limit
   in force and edits both. No email is sent: the gateway has none to send, and everything is said on the pages.
3. **A run's size is measured by its own job.** The outcome writer the job body runs when the job ends
   (`job_script.OUTCOME_PY`) walks the work directory and records `work: {bytes, files}` in `outcome.json` (regular files,
   a hard link once, symbolic links not followed). The gateway keeps it on the job as `files_usage`. The toolkit is
   unchanged. A run still going counts the estimate stored at its submit (`storage_estimate`); a finished run with no
   measure (an older job) counts that estimate too; a run whose directories are gone (`files: purged | expired`), a
   cancelled run that never staged and a draft count nothing. (`files` already holds the string `present | purged`,
   so the numbers are beside it, not under it.)
4. **A submit is refused when its estimate does not fit.** For a draft of `d` days of output on a river network of `c`
   cells, with `v` daily and `m` monthly-only output variables (`Output_vars`, `Output_vars_m`):

   ```
   bytes = 1.6 * c * (v * d + m * ceil(d / 30.4375)) + 4000 * c
   files = 60 + (2 * v + m) * ceil(d / 365)
   ```

   `d` is the run period (`Run_Start` to `Run_End`); spin-up writes state only. `c` is the network's `cells` from
   `networks[]` of the model input the draft runs with (the same figure the compute estimate reads, ADR 0048/0050).
   1.6 bytes per cell, variable and day is Global's dearest measure (its month; its decade is 1.2), 4,000 bytes of run
   state per cell is Global's 9 GB rounded up, and the files fit Global's 1,100 exactly. A Global decade of 52
   variables is estimated at about 0.7 TB against 531 GB measured. A small network that fills more of its grid's
   rectangle costs more per cell and is under-estimated (Wyoming's decade: about 22 GB against 43 GB measured); the
   large runs are the ones that fill the disk, and a finished run counts what it measured, not the estimate.
   If `used + estimate` passes either limit the submit is `409 storage_quota_exceeded` with the plain-words reason,
   the numbers and the user's largest runs; nothing is claimed or sent. A draft whose network's cells are not known
   cannot be sized and is not refused. The Review card (`POST .../checks`, `storage` in its answer) says the same before
   the click and keeps the Run button off.
5. **Retention.** `RUN_RETENTION_DAYS` (14) after a run ended, the daily check in the background sweep
   (`retention.expire_run_files`) deletes its directories with the removal `DELETE` uses (`slurm.remove_job_files`: the
   job's own directories only, the work directory only if it is exactly `ANVIL_OUTPUT_BASE/<sim_id>` and not a symlink,
   never a shared cache) and keeps the job document with `files: expired` and `files_expired_at`. Fourteen days is short of
   Anvil's 30, so even the oldest file of a two-week continued run goes by the gateway's hand, whole. It never removes a
   run that is not finished or has a `continuation`, one being published (`publish.state: publishing`; a failed publish
   gets its own window from when it failed), or one an administrator holds (`retention_hold`,
   `PUT /jobs/{id}/retention-hold`, admin only). A failed removal is tried again after `RUN_RETENTION_RETRY_SECONDS`; an
   unreachable Anvil ends the pass; at most `RUN_RETENTION_BATCH` runs go in one pass.
6. **The pages say it.** The run page: "Files are deleted on <date> (in N days). Download or publish what you want to
   keep.", then after the deletion that they were. The runs list: "312 GB of 1 TB used". The Review card: the run's
   estimated size against what is left.

## Alternatives considered

| Option | Why it lost |
|---|---|
| A quota enforced by Anvil | Every run is the one account; Anvil sees a single user. |
| Measure on the gateway over SSH (`du`) | A `du` of a Global run on GPFS is minutes of metadata traffic per run per look. The job measures once, when it ends, on the compute node that just wrote it. |
| Let Anvil's 30-day purge do the retention | It works per file and leaves half a run. |
| Make `files` an object | Every reader of `files == "purged"` would change. |

## Consequences

- A run submitted before this keeps no `work` measure and counts its estimate if it has one, else nothing, until it is
  deleted or expires. A job stored before this was never given a `storage_estimate`.
- The estimate over-states Global by about 2.8 times and Wyoming by about 1; it is a limit, not a prediction.
- The users' list shows no usage column; a person's usage is on their page.
- The job body's outcome writer changed, so jobs submitted after the next deploy carry `work`; no toolkit install is needed.
