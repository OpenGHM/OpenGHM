# ADR 0048 — A draft asks for the compute its run needs

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-11-24 |
| **Affects** | `schemas/snapshot-spec/metadata/1.0.0.json` (`simulation.recommendedCompute`); `schemas/model-input-spec/metadata/1.0.0.json` (`networks[]`); [`../reference/metadata-format.md`](../reference/metadata-format.md) ("`recommendedCompute`", "Walltime fields"); the gateway's `slurm.resolve_compute`, `job_script.with_headroom` and `publish.compose_metadata`; the wizard's run-time line and its compute note ([ADR 0047](0047-a-draft-chooses-the-files-its-file-fields-read-the-network-included.md) section 2) |

## Context

A gateway job asks SLURM for the snapshot's `recommendedCompute.cores` (or the draft's) and its
`walltime` plus 50%, capped at one job's 96 hours (`slurm.resolve_compute`). It asks for no
memory: on Anvil's `shared` partition memory comes with cores, at most 1896 MiB each, and
`cores` was set from the reference run's peak memory times 1.25 (metadata-format.md). So:

- The walltime is the whole reference period's, whatever the draft's period. A one-month
  Wyoming draft asks for 6:45:00 (SLURM 22364895); its WBM ran 3 min 14 s, after a wait of
  1 h 42 min on `Priority`.
- A draft on another network (ADR 0047) or with another dataset (ADR 0046) asks for the
  snapshot's numbers, though its run is another size.
- Publish copies the base's `recommendedCompute` (`publish.compose_metadata`), so a snapshot
  published from such a draft states numbers no run of it measured.

Measured on Anvil on toolkit `681cadb`, 2026-11-23, one month (2000-01, spin-up to 01-10, one
loop; 41 simulated days), `sacct` of the run's own step, WBM's "Time used", and the `wbm.pl`
process's resident memory sampled during the run:

| Network | Cells | Run | Step elapsed | Step MaxRSS | WBM time | `wbm.pl` peak | SLURM |
|---|---|---|---|---|---|---|---|
| Merrimack (Wyoming draft) | 154 | first | 0:58 | 0.95 GB | 54 s | — | 22367637.0 |
| Merrimack (Wyoming draft) | 154 | again | 0:12 | 0.28 GB | 8 s | — | 22367637.1 |
| Wyoming | 67,480 | first | 5:07 | 2.64 GB | 3 min 21 s | 2.0 GB | 22370486.0 |
| Wyoming | 67,480 | again | 2:55 | 2.13 GB | 2 min 34 s | 2.0 GB | 22370486.1 |
| Global | 2,302,331 | first | 1:04:48 | 35.1 GB | 58 min 20 s | 34.0 GB | 22367937.0 |

What they show:

- **A run has two costs.** The first run of a spool variant fetches or builds its days and
  WBM's glacier scaling; a run after it links them from the cache. The v2 snapshot showed the
  same: 9 min 49 s warm, 11 min 52 s with the published spool downloaded, 15 min 20 s with a
  spool WBM built itself (metadata-format.md).
- **Memory grows with the network, not in proportion to it.** From Wyoming to Global, `wbm.pl`
  grows about 14.3 KB a cell (2.0 GB to 34 GB). Merrimack lies below that line. Before
  `681cadb`, every Wyoming-configured run peaked at about 4.2 GB whatever its network, from
  GDAL's block cache in WBM's glacier scaling (fixed in `681cadb`, simulation-reuse.md); the published `cores` values
  were set before that fix.
- **Time grows with the network, not in proportion to it either.** From Wyoming to Global, WBM
  takes about 3.7e-5 s more a cell and simulated day (3,346 s over 41 days and 2,234,851
  cells). Merrimack again lies below the line.
- **Which spool variant a draft has is known only on the compute node.** It hashes the run's
  init as the toolkit evaluates it in the image (`spool.variant`), which `openghm spool prepare`
  does when the job starts. `openghm spool status` lists the cached variants, not the one a draft
  would have.
- What sets the cost is split between the two documents a run reads. The network's cell count is
  a fact of the model input, the same for every run. The modules that are on, the datasets
  chosen, the output variables and the period are the snapshot's or the draft's.

## Decision

### 1. The snapshot records what its runs measured, first and again

`recommendedCompute` keeps `cores` and `walltime`, and gains `measured`: what runs of the
snapshot's own configuration took on Anvil, one entry per kind of run:

```json
"measured": {
  "first": { "period": {"start": "2000-01-01", "end": "2000-01-31"}, "simulatedDays": 41,
             "cores": 4, "elapsedWalltime": "5:07", "maxRss": "2638092K",
             "slurmJobId": "22370486.0" },
  "again": { "period": {"start": "2000-01-01", "end": "2000-01-31"}, "simulatedDays": 41,
             "cores": 4, "elapsedWalltime": "2:55", "maxRss": "2130064K",
             "slurmJobId": "22370486.1" }
}
```

*first* is a run whose spool variant the toolkit's cache did not hold (its days downloaded or
built, its `glAreaFrac.tif` built); *again* is one that linked them all. `simulatedDays` counts
spin-up days times loops plus the run period, the days WBM steps through. Either entry may be
absent. They are observations with the job that gave them; `cores` and `walltime` stay the
recommendation they are today. This is the development phase (ADR 0044): the spec is edited in
place at 1.0.0, and the three published snapshots are measured on `681cadb` and rewritten.

### 2. The model input records each network's cells

A `networks[]` entry gains `cells`: the number of cells WBM simulates on that network, as WBM
logs it ("WBM Network cells"), recorded once per network file.

### 3. A draft's request is estimated from the snapshot's `first` entry

The gateway estimates from `measured.first`, the larger cost, since the draft's variant is not
known before the job starts. Shown and asked for:

- **Time.** The entry's elapsed time `E` for a draft of its days `D` or fewer (never scaled
  down: part of a run is fixed). Beyond `D`, a line through two points: the entry, and the
  snapshot's own reference run (`runtime.execution.elapsedWalltime`, `E_ref`, over the days
  `D_ref` its own init simulates), when `D_ref > D` and `E_ref > E`: rate `p = (E_ref - E) /
  (D_ref - D)`, at most the entry's own `E / D` (two runs a few days apart give no steep line), fixed cost `F = max(0, E - p D)`, time `F + p d`. A one-month run carries a large
  fixed start-up cost, so scaling it in proportion over-asks: Wyoming's entry is 5:07 over 41
  days, its full reference run 4:01:06 over 7,307, and proportional scaling asked 15 h 11 min for
  the 10-year period (Global's would have refused a 20-year draft against the two-week limit).
  Without that second point the time is proportional to the days.
  *Amended 2026-12-16:* that line is a cached rate. The reference run spun up 2000-2004 twice
  before 2000-2009, so more than half its days read spool days its first pass built; a one-year
  first run of Wyoming on 4 cores stepped 7.5 to 9.8 s a day (SLURM 22763237, 22764146, 22764939,
  22765760, 22766489) and all five were killed at the 23:31 the line asked for. The same 41-day
  run as the entries measured 405 s first and 192 s again on one node (SLURM 22767544.0, .1):
  nothing had grown slower, a first run builds each new date's spool days. So when the snapshot
  has an `again` entry of the same period, a first run is at least the `again` line plus
  `(E − E_again) / u_e` for each date the draft steps through for the first time (the union of its
  spin-up and its run; `u_e` the entries' period): a later spin-up loop and a run day inside the
  spin-up add nothing.
  *Amended 2026-12-31:* a `first` entry may be a run that downloaded a published spool, which costs far less than
  building one. The v2 snapshot's is 10:26 (9:14 again), and a draft of it that had to build took 17:32 (SLURM
  23112745, about 470 s for 731 dates, on a one-coefficient change). WBM's coefficients no longer change the spool
  variant (they never change its files), and a draft that changes what the files are made from counts at least
  0.65 s a new date. That floor is measured on one network with two daily datasets; an entry whose own difference
  is larger keeps it. On another network it adds
  3.7e-5 s per cell of difference per simulated day, and never goes below the snapshot's own.
- **Memory.** The entry's `maxRss`; on another network plus 14.3 KB per cell of difference,
  and never below the snapshot's own.
- **The request.** Cores enough for the memory with 25% headroom at 1896 MiB a core, never fewer
  than one; walltime the time with 50% headroom, at most one job's 96 hours (80% since 2026-12-16: the same run steps up to about 1.6 times slower on a busy `shared` node, 7.5 to 9.8 s a day across five nodes, and the 41-day entry run took 6:45 against its 5:07; plus 15 minutes since 2026-12-29 for the fetch that runs in the same job before WBM: it took 11 min 46 s of SLURM 23057844, more than the 9 min 13 s a one-month draft asked for in all) (a longer run
  continues, ADR 0037).

The two per-cell figures are the gateway's, stated with the runs they came from, and hold for
the WBM 22.1.1 water-tracking configuration they were measured on. A snapshot with no `first`
entry keeps today's request. The tracking outputs add no term: measured on 2026-12-15 on the
Wyoming water-tracking snapshot (WBM 22.1.1, 4 cores, a one-year first run cut at its 24-minute
walltime after 137 to 168 days, SLURM 22763237, 22764146, 22764939, 22765760, 22766489), water
age added 0.03 GB, runoff-source tracking 0.075 GB and both 0.105 GB (+4%) to 2.65 GB at the same
day, inside the 25% memory headroom; their time (8.1 to 9.5 s a day) lay inside the spread of the
same untracked run on two nodes (7.5 and 9.8 s a day). The wizard shows the time and the cores, and says whether they were
measured for this snapshot or scaled to another network. The wizard shows the time as a range, the *again* estimate (same rule on `measured.again`) up to the *first*
one; the request stays the *first* one. Asking for the *again* cost when the cache holds the
draft's variant is done by a submit that checks the cache itself
([ADR 0049](0049-review-tells-whether-the-drafts-spool-is-cached.md) section 4).

### 4. Publish records the run's own measurement

A snapshot published from a draft gets the entry of the kind its run was (from the run's
`simulation.json`: whether any day or `glAreaFrac.tif` was fetched or built), with the run's
`sacct` elapsed and MaxRSS, and `cores` and `walltime` derived from it by section 3's rule. It no
longer copies the base's.

## Alternatives considered

| Option | Why it lost |
|---|---|
| Keep the measurement on the model input, per network | A run's cost depends on its modules and datasets too: before the GDAL fix, two networks 400 times apart cost the same 4.2 GB |
| Scale time and memory by the ratio of cells | Wyoming to Global is 34 times the cells, 17 times the memory and 17 to 23 times the WBM time; Merrimack to Wyoming is 438 times the cells and 3 times the memory. A ratio under-asks going down |
| A probe job before every draft's run | Costs a queue wait (1 h 42 min that day) for a number a stored measurement already gives |
| Ask for the *again* cost by default | Under-asks every first run, and a run killed at its walltime costs more than a longer wait |
| Ask SLURM for `--mem` instead of cores | On Anvil's `shared` partition memory comes with cores, at most 1896 MiB each (metadata-format.md); how a larger `--mem` is granted and charged was not checked |

## Consequences

- The spec, `just codegen`, the three snapshots' `metadata.json` (measured again), and the
  Digital river network input's `networks[]` (cells for its four networks) change. The S3
  writes need the user's approval.
- A draft's walltime follows its period, so a short draft asks for minutes, not the reference
  period's hours.
- The per-cell figures are measurements of one configuration; another model version or
  configuration needs its own.
- metadata-format.md's `recommendedCompute` text is rewritten around `measured`.
