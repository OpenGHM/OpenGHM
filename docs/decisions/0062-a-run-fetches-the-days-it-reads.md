# ADR 0062 — A run fetches the days it reads, not the whole model input

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-12-29 |
| **Affects** | `packages/openghm/src/openghm/needed.py`, `run_inputs.py`, `sim.py`, `publish.py`; `web-gateway/backend/app/services/job_script.py`; [`../architecture/gateway.md`](../architecture/gateway.md); amends [ADR 0025](0025-a-gateway-job-runs-the-pinned-toolkit.md) (step 1) and [ADR 0061](0061-a-cached-model-input-is-not-hashed-by-every-run.md) (point 3) |

## Context

A run got its model inputs whole. The climate input is 32,882 files and 27.6 GB, and 32,874 of the files (27.3 GB) are
two daily datasets, precipitation and air temperature, with one file a day for 1980 to 2024. A run reads the days of its
own period: the published Wyoming runs' spools hold exactly 2000-01-01 to 2009-12-31.

The danger is in the other direction: a file left out that WBM reads is a failed run, or a gap. So the reads were taken
from the WBM source (22.1.1, 23.9.0 and 26.10.0), not guessed.

## Decision

1. The gateway's job fetches the snapshot or code without model inputs, then runs **`openghm sim fetch-inputs`** with the
   arguments its `sim run` will get. That works out the run's init as `sim run` does and fetches what it needs into the
   same shared cache. `snapshot fetch` and `model-input fetch` on their own still bring everything.
2. **A file is left out only if all of this holds:** a dataset with `Time_Series` `daily` or `daily{N}` and a `_YEAR_` in
   its `File_Path` describes it, no other kind of dataset does, and its date is none of:

   | Date kept | Why WBM may read it |
   |---|---|
   | The run and its spin-up, as whole months, and a month more on each side | the days themselves; the spool and spin-up start at a month's first day; steps of several days look back |
   | Every dataset's `Start_Date` | WBM opens the first file for its grid, whatever the run's dates |
   | The year 2001 | the date an undated layer is read at, and the year leaf area is scaled over |
   | The month of any other date in the run's init | it is named, so it may be read |

   Without `Run_Start` a run starts at `Spinup.Start`, as in WBM.
3. **When in doubt, everything.** Dates that cannot be read, no `Run_End`, or an init that cannot be worked out: the
   inputs are fetched whole, and the job log says why.
4. The cache may now hold part of an input. `sim run` and `sim submit` look for the days the run needs before they start
   and refuse, naming `sim fetch-inputs`, when a published one is not there. Later fetches add; none removes.
5. `snapshot publish` checks the files the run needed, not the whole input.

## Consequences

Counted on the published snapshots and the bucket's listing, 2026-12-29:

| Run | Files | Size |
|---|---|---|
| `fc66a2cd…`, 2000 to 2001 | 1,624 of 32,910 | 1.85 of 27.73 GB |
| The three ten-year Wyoming and Global runs | about 7,560 of 33,009 | 24.85 of 45.68 GB |

- What is left of the ten-year runs is mostly crops (11.8 GB) and glaciers (6.1 GB), a few large files that hold every
  year and cannot be split by date.
- **The gateway and the toolkit go together.** This gateway calls a command that older toolkits do not have, so the
  toolkit has to be on Anvil, and `ANVIL_OPENGHM_HOME` has to name it, before a job is submitted.
- A dataset a run does not use is still fetched when it has no daily files.
- Whoever publishes a new kind of daily dataset, or a WBM version that reads outside these dates, has to look at
  `needed.py`.
- The first row was run on Anvil (SLURM 23112745, 2026-12-30, one parameter changed): 39 s from the job's start to WBM's,
  hashing the 1,624 files for the first time, against 11 min 46 s before (SLURM 23057844). WBM ran all its days and
  exited 0. That cache still held the whole climate input from earlier jobs, and the download was not timed there.
- That WBM needs none of the files left out was tested off Anvil on 2026-12-31, on a cache with only what is fetched and
  every path WBM asked for logged. `fc66a2cd…` (23.9.0, 2000 to 2001) asked for 1,462 daily files, and one month of the
  Wyoming setups for 62 each (22.1.1 without glaciers and irrigation, 26.10.0 without irrigation): none of them was one left out. The first
  run's monthly and yearly output equals the published one in every cell. With one needed day removed WBM stops with an
  error.

## Alternatives

| Alternative | Why not |
|---|---|
| Leave out the datasets a run's switches do not use | The daily files belong to precipitation and air temperature, which every run uses. The rest would need WBM's own logic about which switch reads what, for a few files |
| WBM's `build_spool` as the list of files | It needs the files to work |
| Fetch a day when WBM asks for it | WBM opens paths; there is nothing to hook without changing it or mounting a network file system |
| A lock per input | Still open. Shorter fetches make the wait shorter; it is worth it if jobs are seen waiting |
