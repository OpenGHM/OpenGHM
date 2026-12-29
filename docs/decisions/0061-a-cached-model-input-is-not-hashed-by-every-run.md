# ADR 0061 — A cached model input is not hashed by every run

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-12-29 |
| **Affects** | `packages/openghm/src/openghm/fetch.py`, `publish.py`; `web-gateway/backend/app/services/publish.py` (exit 8); [`../architecture/gateway.md`](../architecture/gateway.md); amends [ADR 0025](0025-a-gateway-job-runs-the-pinned-toolkit.md)'s "re-verified by the next job" for model inputs |

## Context

A job does not download its model inputs. They are in one cache on scratch that every run shares, and the fetch step
downloads what is missing. To find out what is missing or wrong it hashed every cached file, every time: for the climate
input 32,882 files and 27.6 GB, 11 min 46 s of a job whose WBM ran 40 s (SLURM 23057844, 2026-12-28), under the lock all
jobs' fetches share.

What can be wrong with a cached file, and what finds it:

| Case | Found by |
|---|---|
| Deleted by scratch's 30-day purge | it is not there |
| Half written by a killed fetch | cannot happen: a download is hashed, then renamed into place |
| Overwritten by a run | cannot happen: a run has the cache mounted read-only |
| Overwritten by a person or a script on the account | its size or times |
| Published again with other bytes under the same id (allowed until the project is in operation) | its `SHA256SUMS` line |
| Changed on disk with the same size and times | only a hash |

So the hash of everything served the last case alone. It had one side effect that mattered: it read every file, and the
purge deletes files not read or written for 30 days. Without it, a file that a long run needs late could be purged
before the run gets to it.

## Decision

1. The fetch notes what it hashed beside the tree (`<model_input_dir>/.<id>.verified.json`: size, modification and change
   time, sha256, when). A file that still has them, and whose `SHA256SUMS` line is the noted one, is not hashed again.
2. A noted hash stands for 14 days. Then the file is read again, which also keeps an input in use from the purge: a job
   lasts at most 4 days, so no file it needs reaches 30.
3. `snapshot publish` hashes every cached file the run needed of its inputs ([ADR 0062](0062-a-run-fetches-the-days-it-reads.md)), whatever is noted. One that differs stops the
   publish (exit 8) and deletes the note, so the next fetch replaces the file. Files no longer there are reported, not
   refused.
4. Snapshots, WBM code (it is executed, and small) and images are hashed every time, as before, and so is a tree fetched
   to a `--dest`.

## Consequences

- The first job after this is installed, and one job about every 14 days, still hashes the whole input. The walltime has
  15 minutes for the fetch (ADR 0048).
- Publish shows that the cached files are the published ones when it runs. A file purged and downloaded again since the
  run is right by then, whatever the run read.
- Not measured: how long a fetch takes on Anvil when nothing has to be hashed.

## Alternatives

| Alternative | Why not |
|---|---|
| Each job downloads its own copy | 27.6 GB and 32,882 files per run against the scratch quota, to replace a check with a download that takes longer |
| Check only that files are there | Misses an overwritten file, and lets the purge take files a run still needs |
| Fetch only the files the run reads | Not instead of this but as well: [ADR 0062](0062-a-run-fetches-the-days-it-reads.md). A ten-year run still has 25 GB to check |
| A lock per input instead of one for all | Open: jobs with different inputs would not wait for each other. The check and the whole download were what made the wait long |
