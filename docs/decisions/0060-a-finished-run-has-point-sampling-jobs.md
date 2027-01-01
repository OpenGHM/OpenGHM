# ADR 0060 — A finished run has point-sampling jobs

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-12-15 |
| **Affects** | `packages/openghm/src/openghm/sample.py`, `cli/main.py` (`openghm sample`); `web-gateway/backend/app/services/point_sampling.py`, `job_script.py`, `background_sync.py`, `retention.py`, `app/api/v1/point_sampling.py`, `app/models/point_sampling.py`, `app/core/config.py`; `web-gateway/frontend` (run page "Point sampling" section, `lib/point-sampling/`); [`../architecture/gateway.md`](../architecture/gateway.md); builds on [ADR 0023](0023-simulation-output-stays-on-scratch.md), [ADR 0025](0025-a-gateway-job-runs-the-pinned-toolkit.md), [ADR 0033](0033-wbm-output-is-read-on-anvil-by-the-toolkit.md), [ADR 0057](0057-a-draft-has-a-test-run.md), [ADR 0058](0058-a-user-has-a-run-storage-quota-and-a-run-has-a-retention-period.md) |

## Context

The workshop's tool list (`scratch/2026-12-01-workshop-gap/gateway_needs.txt`) asks for **point sampling**: a variable's
full series at chosen locations, with the location snapped to the river network, written into the run's output folder.
The gateway only has `output/series?point=lon,lat`: the nearest cell, no snapping, an answer on screen and nothing written.

UNH's method (Becker's "Re: Steps for Wyoming run", 2026-11-24, with the WBM 26.10.0 code) is `networkTools`, job
`wbm_site_data`, run **after** the run on its output with an init of its own. Measured on Anvil on 2026-12-15, on the
published Wyoming output (`scratch/2026-12-15-point-sampling-spike/`, SLURM 22764564, 22764999, 22765573):

* It needs the Perl stack with `RIMS` and networkTools 26.6.0 or later (the first with `wbm_site_data`). First measured
  in the run's own WBM image with the run's code mounted; the tools-lite image of that day had networkTools 23.8.0 and
  could not do it.
* Ten points, one year, one variable: about 10 s wall once compiled, 400 MB.
* `WBM_dir` is `/wbm/wbm_output/<sim_id>`, the directory's name, not the run's name in the init.
* `var_names` is the variable and resolution without the run's name: `runoff_d`. `Wyoming_tracking_Post_runoff_d` fails
  (`Error in get_datasetID`).
* The result is one **tab-separated** file per variable, `<file_base_out>_<var>.csv`: a `Date` header, then the point
  ids as columns, one row a day, values rounded as the MT says (`%.2f`).
* With `snap_distance` > 0 it also writes `<points file stem>_snap.csv` (`input_points_snap.csv`) in the directory of `file_base_out`, beside the series:
  tab-separated `Site_ID, Lon, Lat, Snap_Lon, Snap_Lat, Snap_Dist`. With 0 there is no such file and the value is the
  nearest cell's.
* **A point outside the network is dropped from the series without a word**, and then the snap table's `Lon`, `Lat` and
  `Snap_Dist` columns are shifted one row against `Site_ID`, `Snap_Lon` and `Snap_Lat` (the dropped point's coordinates
  come first). Only `Site_ID`, `Snap_Lon` and `Snap_Lat` can be trusted.
* **The values are as the MT shows them** (stored value x `Var_Scale`), so a monthly runoff is in mm/month and a yearly one
  in mm/year (30 and 365 times the stored mm/day). Their steps are stamped `2001-02-00` and `2001-00-00`, which the toolkit
  writes as `2001-02` and `2001`. Checked on 2026-12-31 against the NetCDF, about 1.5 million values, daily, monthly and
  yearly, of runs made with 22.1.1, 23.9.0 and 26.10.0-r1.
* `output_transp` and `output_append` empty the id column; they are not used.

## Decision

1. **A point-sampling job is its own short SLURM job, after the run, never in the backend and never on a login node.**
   The backend holds neither the output nor the Perl stack, and a pod keeps no state (rules 6 and 7). Sampling does not
   change the draft or the snapshot spec: it is a tool applied to a finished run's output (a draft cannot hold it and
   the published snapshot is not touched).
2. **The toolkit gets `openghm sample SIM_DIR`.** `SIM_DIR` is the run's work directory. networkTools runs in the
   **tools-lite image**, which always carries the latest published WBM utilities (26.10.0-r1, networkTools 26.6.0), not in
   the run's own image: the only mounts are the run's `wbm_output` (read-only) and the sampling folder at `/work`, and
   `result.json` names the image (`container`). From the run's `simulation.json` it takes the run's name; it checks the request
   (the variable is in the run's MT, the period lies inside the run's, at most `SAMPLE_MAX_POINTS` = 200 points, ids unique,
   coordinates numbers in range); it drops the points that are not inside the grid, says so, and passes the rest to
   networkTools with `var_names`, `file_base_out`, `points_*`, `start_date`, `end_date`, `snap_distance` and nothing else
   (no `output_transp`, no `output_append`). It writes into `SIM_DIR/tools/point_sampling/<id>/`:
   `request.json` (the request as made), `networktools.init` and `networktools.log` (what ran and what it said),
   `series.csv` (comma-separated, `date,<id>,…`, values as networkTools wrote them), `points.csv`
   (`id,lon,lat,status,snap_lon,snap_lat,snap_km`; `status` is `ok`, `outside` or `no_data`; the snap distance is computed
   by the toolkit from the point asked for and `Snap_Lon`/`Snap_Lat`, not read from `Snap_Dist`), and `result.json`
   (the record the gateway reads: `ok`, the request, the points as in `points.csv`, `seconds`, `problems`, the last log
   lines). Exit 0: done; 2: the request was refused (nothing ran); 3: the run's output is not there; 1: anything else.
   `--json` prints `result.json`. `--dry-run` prints the init and the container command and runs nothing.
3. **The gateway keeps one record per sampling in its own collection, `point_samplings`**, not on the job document: a
   run has many. It follows ADR 0057's life (`sampling` → `done`, `failed` or `cancelled`, a conditional write on the
   attempt, a sweep in `background_sync`, a reconcile for a submit whose answer was lost, a verdict in plain words with the
   last log lines). Its job is `1` core and `POINT_SAMPLING_WALLTIME` (30 minutes) on `ANVIL_PARTITION`, and its body is
   small: it runs `openghm sample` from the pinned toolkit install and writes an `outcome.json`. A user may have
   `POINT_SAMPLING_MAX_ACTIVE_PER_USER` (2) going and a run keeps at most `POINT_SAMPLING_MAX_PER_RUN` (20) records; an
   admin is not held to the first.
4. **Only the owner of a finished run with its files can sample it.** `POST /jobs/{id}/point-sampling` is refused for a
   run that has not completed, whose files are `purged` or `expired`, or that is not the caller's (the 404 a missing id
   gets). The record and its folder go with the run's files: the retention sweep and the run's delete remove them (ADR 0058).
   Their bytes are small (one series is a few hundred KB a year for tens of points) and are not counted again in the run's
   storage footprint; they are inside its work directory, which is what the footprint measures.
5. **The routes** are under `/jobs/{job_id}/point-sampling`: `POST` (start), `GET` (the run's list, newest first),
   `GET /{id}`, `POST /{id}/cancel`, `DELETE /{id}` (a finished one: record and folder), `GET /{id}/logs?stream=stdout|stderr`,
   `GET /{id}/result` (`result.json` and `series.csv` as one JSON for the chart: dates, one array of numbers per point
   id, `null` where networkTools wrote nothing), and `GET /{id}/download?file=series.csv|points.csv|result.json` (the file
   over SFTP, as a run's file). The points of a request are typed, pasted or picked on a map: they are parameters, not an
   upload (no user upload of data, `project-no-user-uploads`). A published point dataset (HydConDams) as a source is not
   in this decision.
6. **The run page shows it** in a "Point sampling" section under Output: the run's samplings with their state, a drawer to
   start one (variable and resolution from the run's output inventory, period defaulting to the run's, snap distance in
   km, the points), and for a finished one a table of the points (what was asked, where it snapped, how far, `outside`
   named as such), a chart of the series and the CSV downloads. The instant "nearest cell" series of the Output card stays,
   and the section says the two differ.
7. **What this does not do.** It does not sample a published snapshot (its output would have to be fetched from the bucket
   first; not designed here), a published point dataset as the
   source of the points, a map click that picks the point, or climatology files. The snap rule is networkTools' and is
   read from its code (`utilities/networkTools`, `wbm_site_data` and `search_3x3`, 26.10.0-r1): the point's cell, then
   N = floor(snap_km / sqrt(cell area in km2)) cells each way, a square of (2N+1)x(2N+1) cells, and the cell in it whose
   upstream area is largest (it matches 1e8 km2 on a log scale, which no basin reaches). A corner of the square is up to
   sqrt(2) times the distance asked for, so a point can move further than `snap_km` (26.4 km for 20 km on the Wyoming 5'
   grid, measured). The section shows where each point moved and how far. The same code explains the shifted columns
   above: it writes `Site_ID` and the snap from the list without the removed points and `Lon`/`Lat` from the list with them.

## Consequences

- A gateway that offers sampling needs a toolkit install that has `openghm sample` (`ANVIL_OPENGHM_HOME`) whose
  `gateway.toml` names the tools-lite SIF (`sif = …`); without either the job ends `failed` with the toolkit's message.
- Any finished run can be sampled whatever WBM made it: measured on Anvil on 2026-12-31 (SLURM 23127544), the latest
  networkTools reads the output of runs made with 22.1.1, 23.9.0 and 26.10.0-r1, and the values match what
  `openghm output subset` reads from the same NetCDF. A new WBM output layout would need a new tools-lite image.
- A sampling waits in the queue like any job; the work is seconds, the wait is not.
- The result's numbers are networkTools': rounded as the MT says, with the quirks above handled in the toolkit and not
  in the gateway.
