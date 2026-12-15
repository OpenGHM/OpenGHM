# ADR 0057 — A draft has a test run

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-12-05 |
| **Affects** | `packages/openghm/src/openghm/sim.py` and `cli/main.py` (`sim run --test`); `web-gateway/backend/app/services/test_run.py`, `job_script.py`, `background_sync.py`, `app/api/v1/jobs.py`, `app/models/job.py`; `web-gateway/frontend/components/workspace/draft-test-run.tsx` and `lib/jobs/`; [`../architecture/gateway.md`](../architecture/gateway.md); builds on [ADR 0025](0025-a-gateway-job-runs-the-pinned-toolkit.md), [ADR 0031](0031-a-snapshot-draft-is-published-by-a-job.md) |

## Context

A draft's run can take hours to days of allocation, and what stops it at the start is cheap to find: a dataset that does
not cover the first day, a key WBM refuses, an input that is not where the init says. WBM has `-test` for it (one time
step, no output; `param_tree.yaml` `run_options.test`, "a cheap first check, not a complete dry run"), but nothing in the
toolkit or the gateway passed it. A person learned that their init did not start only after the queue and the first
minutes of the run.

## Decision

1. **The toolkit gets `sim run --test`.** It adds `-test` to WBM's command line and makes the run a check and not a run:
   the spool is always `fresh` (nothing is linked from the spool cache and nothing is harvested into it, whatever
   `--spool` says), no post-processing is staged or run, and a clean exit is not read as "stopped short"
   (`continuation.stopped_short`). `simulation.json` records `"test": true`. `sim submit` has no `--test`: the gateway
   runs the toolkit inside its own job.
2. **A test run is a second job on the draft's document, in `test_run`,** as a publish is (ADR 0031) and not a second
   job document. The draft stays a `DRAFT` and its `updated_at` is never touched by the test's writes, so a submit's
   claim is not spuriously refused. It has no `sim_id`, `work_dir` or `submit_script` of the draft, so it is never counted
   as the draft's run, published, continued or answered from the spool. It is `testing`, then `passed`, `failed` or
   `cancelled`. `POST /jobs/{id}/test-run` starts it (owner only, a draft only, the same account checks as a submit);
   `POST /jobs/{id}/test-run/cancel` cancels it; `GET /jobs/{id}/test-run/logs?stream=stdout|stderr` reads its log live;
   the record comes with the job on `GET /jobs/{id}`.
3. **It runs the draft's own job body,** `render_job_body(test=True)`: the same fetch under the same lock, the same
   changes file and forks, the same toolkit install, with `sim run --spool fresh --test`. A test therefore tests what the
   run will start with. Its own record of how it ended (`TEST_OUTCOME_PY`) holds the steps' exit codes and WBM's markers
   and not what a run's holds (`All Done!`, `.nc` files), because `-test` writes none. Its work directory is removed by
   the job itself after that record is written, so a test leaves nothing on scratch but slurmly's job directory (the
   logs), which the next test, a delete or the draft's delete removes.
4. **Its size is fixed, not estimated.** Walltime is `TEST_RUN_WALLTIME` (30 minutes, which holds the fetch of a snapshot
   that is not cached yet); the partition is `ANVIL_PARTITION` unless `TEST_RUN_PARTITION` names another. Cores are the
   ones the draft's memory needs (`needed_cores` of the estimate, ADR 0048), not a higher count the user chose for the run:
   memory comes with cores on the shared partition and `-test` reads the whole domain, so a Global test needs the memory of
   a Global run, but extra cores add nothing to one time step and only lengthen the queue. A snapshot with no estimate keeps
   the draft's own cores. The refusals of a submit that are about the run's size (the time limit,
   the published answer) do not apply; the ones about whether it starts (the snapshot, its code, unsupported fields, the
   parameters, the period, the cross-rules) do. A user may have `TEST_RUN_MAX_ACTIVE_PER_USER` tests going; an admin is not
   held to it.
5. **The result is in plain words.** A pass says WBM started and ran one time step. A failure is read as a run's is
   (`job_verdict.classify`, which words a timeout, an out-of-memory kill, a failed fetch, a refused run) with the last
   12 lines of what WBM or the toolkit printed. The sweep (`test_run.sync_test_runs`) and its companion for a submit whose
   answer was lost (`reconcile_interrupted_test_runs`) run with the others in `background_sync`; every write is
   conditional on the attempt read.
6. **What a pass does not say.** `-test` is not a complete dry run: it passes a dataset that ends before the run does, a
   Msk output without a `Runoff_mask` block, and anything WBM reads only after the first step
   ([`wbm-init.md`](../reference/wbm-init.md) section 12). The card says "the setup starts", not "the run will finish".

## Consequences

- The toolkit changed, so a gateway that offers the test needs an install of the commit that has `sim run --test`
  (`ANVIL_OPENGHM_HOME`). Until then the job's `sim run` refuses the unknown option and the test ends `failed` with the
  toolkit's usage message.
- A test run waits in the same queue as any job. Queue time, not WBM, is most of what a researcher waits for.
- The test's own work directory is deleted at the end of the job; a job that is killed before its trap runs leaves it,
  and `remove_files` takes it with the slurmly directory when the draft is deleted or tested again.
