# ADR 0049 — Review tells whether the draft's spool is cached

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-11-24 |
| **Affects** | the toolkit's `openghm spool` (`has`, `--model-input` on `variant`); a gateway endpoint under `/repository` and `web-gateway/backend/app/services/anvil_scratch.py`; the wizard's Review step and confirmation; [`../architecture/gateway.md`](../architecture/gateway.md) (compute section) |

## Context

[ADR 0048](0048-a-draft-asks-for-the-compute-its-run-needs.md) estimates a draft's time from the
snapshot's `measured.first`, the run that fetches or builds the days of its spool variant, and
shows the `measured.again` time as the other end of a range: a run whose variant the toolkit's
cache already holds links its days and takes about half as long (Wyoming, one month: 5:07 against
2:55). The wizard cannot say which of the two a draft will be.

What was measured on Anvil, 2026-11-24 (toolkit `a36dbab`, login node):

- `openghm spool variant` evaluates the draft's init in the pinned image without running WBM:
  1.0 to 1.7 s, 67 MB, and the ids it prints equal the directory names of the cached variants.
- A period change keeps the variant id (`MT_Code_Name.Run_Start`, `Run_End` and `Spinup.Start` are
  stripped from it) and moves `years`, which starts at the earlier of `Run_Start` and
  `Spinup.Start`: moving `Run_Start` alone leaves a snapshot with a 2000 spin-up reading from 2000.
  A module switch, a dataset change and an `unset` each give another id.
- A variant directory existing does not mean it holds what a run reads: Wyoming's `192d4da7…` has a
  2000 unit of 128 files from a short run, and `3b4b038f…` holds 2000 and 2001 although its years are
  2000 to 2010. A calendar-day count per year is no test either: datasets are daily, monthly
  (`YYYY-MM-00`), yearly (`YYYY-00-00`), climatology (year `0000`) or undated (`0000-00-00`).
- `spool.first` is true when any day was downloaded or built, or a `glAreaFrac.tif` was built
  (`spool.prepare`, `spool.harvest`), so a variant that is on S3 but not in the cache is also a
  first run, a faster one than a run that builds its days.
- `prepare` already decides what a run needs: the names of the variant's S3 listing that end in
  `.dat`, have their `.hdr`, and pass `_wanted(rel, years)`, not yet in the cache.
- `sim run` takes `--model-input` (`SubmitOptions.model_inputs`); `spool variant` does not, and the
  input set is the first component of the variant's directory and of its S3 prefix.
- `spool status --json` lists only units, files and bytes per variant: not enough.

## Decision

### 1. The toolkit answers whether a variant is cached

`openghm spool has [PATH]` takes `spool variant`'s options (`--init`, `--changes`, `--config`,
`--runtime`, `--sif`) and gains `--model-input` (also added to `spool variant`, as `sim run` has
it). It computes the variant, lists the variant's S3 prefix, takes `needed` as `prepare` does, and
prints JSON: `variant`, `years`, `needed` and `missing` (counts of files), and `state`:

| `state` | When |
|---|---|
| `cached` | `needed` is non-empty, `missing` is 0, and the `glAreaFrac.tif` the run uses, if any, is present |
| `partial` | some of `needed` is in the cache, or all of it is and the run's `glAreaFrac.tif` (never on S3; the run builds it) is not: `missing` is then 0 |
| `none` | none of it is, or nothing the run needs is published and the cache has none of it either: the run builds its days |
| `unlisted` | nothing the run needs is published, and the cache holds some days an earlier run built; without a published list, whether that is all of them cannot be told |
| `unknown` | the S3 listing fails |

*Amended 2026-12-31:* an empty listing was `unknown` too, which the wizard showed as a check that had failed.

The gateway gives every toolkit command `--json`, so `spool variant` and `spool has` accept it (the output is JSON either way). It uses `prepare`'s own functions, so it cannot disagree with what the job will do. It writes
nothing and runs no WBM.

### 2. The gateway asks it at Review, once, and says so

A gateway endpoint takes the same body as the draft's checks, writes the draft's changes file on
Anvil (as a job does), runs `spool has` over SSH (`anvil_scratch`), and returns `state`, `variant`,
`missing` and the time it was checked. The wizard asks it after Review has rendered the estimate, so
the page never waits for it:

- an answer is kept for a few minutes, keyed by the body, and the endpoint is rate limited per user;
- a failed, timed out or unreachable check is `unknown` to the wizard, never an error, and never
  blocks Submit;
- the check is a convenience of the display, not a decision: the answer can change before the job
  starts (a prune at 80% of the file quota, scratch purged after 30 days), so the line says when it
  was checked.

### 3. What the wizard shows

The period it sends includes the draft's spin-up start. With the answer in: `cached` shows the
*again* time alone ("this draft's days are in the cache"), `none` and `partial` the *first* time
alone ("the first run of these inputs builds its days", with the missing years for `partial`),
`unlisted`, `unknown` or no answer the range of ADR 0048, each with its reason. Review's own request to SLURM
stays the *first* walltime; only a submit that finds the cache holding the days asks less (section 4).

### 4. Submit asks the again time when the cache holds the draft's days

A run killed at its walltime costs more than a longer wait (ADR 0048, alternatives), and the cache can
change between Review and the job, so the answer Review showed is not trusted. A submit whose snapshot
has a usable `measured.again` (the estimate has `time_seconds_again`) asks the toolkit again, with the
Review check's own function (`spool_check.check(..., fresh=True)`: the kept answer is skipped), for the
changes file and model-input list the job is about to write:

- `cached` -> `--time` and `sim run --walltime` (one string, `resolve_compute(..., again=True)`) are
  `ceil(1.8 x time_seconds_again)` plus the 15 minutes every job has for its fetch (ADR 0048), at most one job's limit (`ComputeEstimate.walltime_again`). Any
  other state (`partial`, `none`, `unlisted`, `unknown`) keeps the *first* walltime.
- It fails soft and waits at most 20 s (the toolkit's own limit): a failure, a timeout or any
  exception is read as not cached, logged as a warning, and never fails or delays the submit beyond
  that. A snapshot with no `again` figure makes no check at all.
- Cores and memory are the *first* estimate's: nothing is derived from the *again* run.
- The 2-week run limit (ADR 0037, `MAX_RUN_SECONDS`) is held against the *first* estimate, before the
  check: the check can only shorten the request, never admit a run the first estimate refuses.
- The job records `compute_asked` (`first` or `again`); nothing in the UI shows it.
- If the cache is pruned between the check and the job, the run is slower than asked for, and is
  killed at its walltime like any other. A TIMEOUT of a job that asked the *again* time takes the
  same path as any TIMEOUT: when WBM saved a newer state, the simulation continues in a next job
  (ADR 0037), which submits the stored `submit_script` with its `continuation_walltime`: the full
  first-estimate walltime, since the cache the first job counted on may be gone. The job's spool lease
  is rendered for that full time too. Otherwise it ends `timeout`.

## Alternatives considered

| Option | Why it lost |
|---|---|
| Check at every wizard load | An SSH round trip of seconds on a page that works without Anvil today; most loads are not Review |
| Check only inside Submit, and ask for the *again* walltime on a hit | The user sees nothing before committing (section 4 does the submit check as well, and keeps Review's check for the display) |
| Predict from past jobs' `outcome.spool_first` | Knows that a variant ran, not which years it read, and is blind to prunes and to runs outside the gateway |
| `spool status` plus calendar-day arithmetic in the gateway | Datasets are daily, monthly, yearly, climatology and undated; and it could disagree with `prepare` |

## Consequences

- A toolkit release, then a gateway change; both are tested on Anvil (the check on a cached and an
  uncached variant, a period change, a swapped input).
- The gateway reaches Anvil at Review: the endpoint needs an SSH-less mode in development like
  `anvil_scratch` has, and fails soft.
- The estimate's *again* end (ADR 0048) remains the figure for `cached`; its accuracy for long drafts
  is not measured.
- A submit asks the *again* walltime on a fresh `cached` answer (section 4). The cost of a wrong
  answer is a TIMEOUT and a continuation, whose jobs ask the full
  first-estimate walltime (`continuation_walltime`).
