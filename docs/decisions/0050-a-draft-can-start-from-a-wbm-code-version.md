# ADR 0050 — A draft can start from a WBM code version

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-11-25 |
| **Affects** | the toolkit's `sim run`, `spool`, `publish` and `code` commands; `wbm-code/manifest.json`; `JobDB` and the draft routes in `web-gateway/backend/app/api/v1/jobs.py`; the model-parameters, checks and spool endpoints under `/repository`; `compute_estimate.py`; the wizard's Start from and Data steps; [`../architecture/gateway.md`](../architecture/gateway.md), [`../architecture/model-parameters.md`](../architecture/model-parameters.md); supersedes the "always begins at a published snapshot" part of [ADR 0028](0028-a-new-simulation-is-stored-when-the-user-saves-it.md) and the "null is the base's list" reading of [ADR 0045](0045-a-model-input-holds-one-category-and-a-snapshot-links-the-inputs-it-reads.md) §8 and [ADR 0046](0046-a-draft-chooses-its-datasets-and-its-model-inputs-follow.md) §2 for such a draft |

## Context

The wizard has two uses. A researcher reproduces a published snapshot, or changes it and runs it
(built: Reproduce and the five editing steps, commit `d0eb299`). A WBM researcher may also want a
new snapshot that is not a variation of a published one: another region, other forcing, a module set
no snapshot has. Today every draft is derived from a published snapshot (`gateway.md`: "a draft always
begins at a published snapshot"; ADR 0028: "The starting point cannot change").

How WBM users start a run (wsag/WBM wiki and `instructions/`, read 2026-11-25):

- They copy a working init (`cp test.init test2.init` in the 2023 tutorial; the manual points at the
  example inits shipped at wbm.unh.edu). Nobody documents starting from an empty file.
- The river network is decided first: it fixes the grid, extent and resolution, and every other input
  is clipped and regridded to it.
- A run needs only `Network`, `MT_Precip`, `MT_airT`, soil water capacity (`soilAWCapacity`, or
  `FieldCap` and `WiltingPoint`) and `rootingDepth`; everything else has a WBM default or is a module
  that is off when its key is empty or absent (GMD 2022 §2.1; the input reference xlsx "Required"
  column). The param tree says the same (`param_tree.yaml`: `Network` required, `MT_Precip.Primary`
  required, `MT_airT` required in one of two forms, `soil_water` in one of two forms, `rootingDepth`).

Measured on Anvil, 2026-11-25 (toolkit `681cadb`, `ops/anvil/param-tests/code-basis/`): a folder shaped
like a snapshot (the pinned `model/`, `utilities/`, `gdal_test_files/` and `SHA256SUMS` linked, a copy of
the metadata, one init in `wbm_init/`) runs with the toolkit's own `sim run`, no published snapshot and no
changes file in between. An init of only the keys below, with no `''` module key, no `PostProcessing` and no
`wbmParam`, completed on both versions: WBM 23.9.0 (CONUS tutorial inputs, one spin-up month and one run
month, 52 s) and WBM 22.1.1 (Wyoming, one month, 28 s).

| Key | Without it WBM |
|---|---|
| `Routing`, `Projection`, `Output_vars`, `Network`, `MT_Precip`, `MT_airT` | stops: `Parameter "<key>" is required` |
| `rootingDepth` | stops: `Parameter "rootingDepth" is required` |
| `soilAWCapacity` | stops: `Empty dataset entry. Aborting...` |
| `Spinup` | runs (30 s on 23.9.0) |
| `MT_Code_Name.Run_End` | runs on to the end of the air-temperature dataset (past 2005 on the CONUS inputs; stopped at 25 min) |

WBM names only the first missing key, in its own order, so a form must check all of them. `Routing` is
required although the tree's own comment treats it as a group with a default: it must be written. An init
that starts a run on a day other than the first of its output file's period (`Run_Start` 1 February with
`File_Size => 'year'`) fails with "Not coded to create NetCDF file with BAND # gt 1", the limit `gateway.md`
already states for the period.

Two more results of the same check:

- WBM's startup self-test reads fixtures from `/wbm/gdal_test_files/` (`RIMS/WBM.pm:1689`: four NetCDF and
  GeoTIFF files, about 55 MB). Without the folder the container does not start; with an empty one WBM stops
  on `aqThick_05min_clip.tif`. The folder is not part of `wbm-code/`, which holds `model/` and `utilities/`
  only. The three published snapshots carry the same seven files (494 MB) byte for byte, so they belong to
  the code version, not to a snapshot.
- A run with no module on a Global network (2.3 million cells, one month, 26 cores asked, cold spool):
  WBM 22.1.1 5 min 55 s and 10.0 GB (MaxRSS), WBM 23.9.0 5 min 29 s and 9.9 GB. The tracking snapshot on
  the same network took 58 min and 34 GB (`reference-anvil-limits`, 2026-11-24), so the per-cell constants
  of ADR 0048 over-ask a module-free run about tenfold in time and threefold in memory.

A published snapshot used as a template is the path the wizard already has, so "template" adds nothing
the repository does not. The new start is therefore an empty one: a code version and the required
inputs, nothing inherited. Users cannot upload data; every dataset comes from a published model input.

What a run takes from its base snapshot today (code read 2026-11-25):

- `sim run` takes the snapshot folder: `metadata.json`, the init `<snap>/wbm_init/<simulation.init>`
  that `--changes` is applied to, `uses.container` (the image), the WBM code mounted from
  `<snap>/model`, `<snap>/utilities`, `<snap>/gdal_test_files`, `recommendedCompute.cores` and
  `walltime` (required, no fallback), and `uses.modelInputs` unless `--model-input` is given
  (`sim.py:751-905`). The spool variant hashes the image digest and the snapshot's `SHA256SUMS`
  (`spool.py:249-257`).
- There is no per-version image: `wbm-code/manifest.json` holds `treeHash`, `status` and `published`
  per version, and `containers/manifest.json` lists images; nothing maps one to the other.
- There is no complete-init writer. The gateway reads inits; the toolkit's `InitEditor` edits one and
  can add a key at the end of its block (`wbm_init.py:20-24`).
- The gateway reads the snapshot in `_derived_draft`, `_settle`, the model-parameters, checks and
  dataset-init endpoints, the spool check (`spool has $CACHE/snapshots/<id>`), the published answer,
  the compute estimate (`measured.first` scaled by network cells, `compute_estimate.py:213-268`) and
  publish (`compose_metadata` deep-copies the base; the toolkit copies the base tree server-side and
  requires `isBasedOn` to name it).
- The metadata schema already allows no basis: `about.isBasedOn` is "absent for an artifact that was
  not derived from another published one".

## Decision

### 1. A draft's basis is a snapshot or a code version

`JobDB` gets `basis: {kind: "snapshot", id} | {kind: "code", name, version}`. `dataset_id` stays for a
snapshot basis and is null for a code basis. A code basis names a version whose manifest status is
`current`; like a snapshot basis, it cannot change after the draft is created.

For a code-basis draft, `model_input_ids` is always a list (never null): there is no base list. The
inputs it holds are the ones its chosen datasets and files are read from (ADR 0046 §3 and ADR 0047 §3
already derive the list from the choices; here nothing is kept that no choice reads).

### 2. A code version pins its image

Each version in `wbm-code/manifest.json` gains `container: {image, version, digest}`, the image a run
on that code uses. `openghm code set-container <version> <image>:<version>` writes it, checking that
the image is in `containers/manifest.json`. A version without one cannot be a draft's basis. The pin is
a digest (rule 2), not a tag.

### 3. The gateway writes the whole init; the toolkit runs it on the code tree

The gateway composes a code-basis draft's init from the param tree: the locked values, `Routing` and
`Output_vars` at the tree's defaults (WBM requires both), every key the draft set, and nothing else (WBM
supplies its defaults; an absent module key is a module that is off, as measured above). `Run_End` is
always written: without it the run goes on to the end of the air-temperature data.
It is sent as a changes file with `base: "empty"` and `code_version`, so ADR 0038's one contract
stays: the toolkit applies it to an empty init with the same editor and the same checks.

`sim run --code wbm/<version>` replaces the snapshot folder for such a run: the toolkit fetches the
published tree `wbm-code/wbm/<version>/` (a new `openghm code fetch`, verified against its
`treeHash`), mounts its `model/` and `utilities/`, takes the image from the manifest's `container`,
and takes `--model-input`, `--cores` and `--walltime` from the command line. The spool variant hashes
the code's `treeHash` in place of `SHA256SUMS`. `gdal_test_files/` is published with the code
version: `openghm code publish` takes it as a third directory beside `model/` and `utilities/` and the
tree hash covers it, so `code fetch` brings it and the run mounts it as a snapshot's run does.

### 4. The wizard asks for the required inputs first

Start from offers "New snapshot" beside the snapshot search: choose a current code version, then the
editing steps, with Data before Period because the network decides the grid:

1. **Data** — the river network first, then the required slots: precipitation, air temperature (mean,
   or min and max), soil water capacity (AWC: no field capacity or wilting-point dataset is published, so the second form WBM
allows is not offered) and rooting depth,
   each a choice among published datasets of that kind (the dataset picker of ADR 0046). An empty slot
   is a problem that blocks Next and submit.
2. **Period & spin-up** — no default period: the run period is offered within the chosen forcing's
   common coverage; spin-up defaults to 10 loops over the first year (GMD's "at least 10 years"
   recommendation, read as loops), editable.
3. **Model**, **Output**, **Review & submit** — as for a snapshot draft. Every module starts off;
   `Output_vars` starts at the tree's default (`runoff`, `discharge`). Reproduce does not exist for
   this draft.

The checklist is new code: the gateway's validation judges no root key as required today (`required_if`
is evaluated nowhere; `tree.py` uses `required: true` only to decide whether a module can be switched on).
A code-basis draft is checked for `Network`, `MT_Precip`, `MT_airT` (in its form), the soil and the rooting
depth, and for a run period inside the forcing's coverage, before Next and before submit.

The model-parameters, checks and dataset-init endpoints take a draft's basis instead of a snapshot
id; for a code basis they read the composed init.

### 5. Compute is estimated from cells, with constants measured on a module-free run

There is no measured run to scale. The request is cells × seconds per cell-day × days plus a fixed
start-up cost, and memory from a per-cell figure plus a base, with the walltime margin of ADR 0048. The
constants of ADR 0048 come from module-heavy runs and over-ask a module-free one (Context), so this draft
uses its own, measured on module-free runs: from the Anvil check, Global gave 5.0 µs per cell-day and
4.3 KB per cell, Wyoming (67,480 cells) 28 s and about 2 GB for a month. A module the draft switches on
adds the cost of the tracking snapshot's difference, taken from ADR 0048's constants, until a measurement
of each says otherwise. Review says the estimate is unmeasured. The first real run of a draft is its
measurement, and publish records it (ADR 0048 §4).

### 6. Publish without a base

A code-basis draft publishes a snapshot with no `isBasedOn`. The toolkit's publish copies the code tree
from `wbm-code/` instead of a base snapshot and writes the run's own init; the gateway composes
`inputVariables` and `activeProcesses` from the chosen datasets and modules, `outputVariables` from the
variable dictionary, `spatialCoverage` and `resolution` from the network (as ADR 0047 already does),
and `recommendedCompute` from the run's own measurement (ADR 0048 §4). Publish of a code-basis draft is
built after its run (see "Built and run").

### Built and run (2026-11-26)

The toolkit, the gateway backend and the wizard are built (commits `882d0ab` to `18d0524`). Because the tree
hash covers `gdal_test_files/`, no published version could take them, and a snapshot pins the hash of the
version it ran on, so the two versions were published again under a revision: `22.1.1-r1` (`dcff04fb…`,
`wbm-v1-lite:1.0.0`) and `23.9.0-r1` (`1731d5e9…`, `wbm-v2-lite:2.0.0`), each with its pin. The old
`22.1.1` and `23.9.0` stay `current` for the snapshots that pin them and carry no pin, so they cannot start a
draft (`openghm code set-container <version> --clear`). A revision reads the parameter tree and the WBM-version
rules of its base version.

The first run through the local gateway on Anvil (SLURM 22423480, Wyoming, `22.1.1-r1`, 2000-01-01 to
2000-01-31, 2 cores) completed: 2 min 9 s for the whole job, 967 MB MaxRSS on the batch step, a daily NetCDF
written, `simulation.json` carrying `code`. The estimate was 29 s of WBM time and 1.99 GB; the walltime asks
for 15 minutes more than 1.5 times the time because a cold job fetches the 485 MB code tree first (the first
try, SLURM 22423362, was killed inside the fetch at its 1 minute limit).

Publish without a base is built (2026-11-26). `openghm snapshot publish` reads the run's `simulation.json`: with `code` and
no `snapshot` it copies `model/`, `utilities/` and `gdal_test_files/` server-side from `wbm-code/wbm/<version>/` (after
checking that the run's `treeHash`, the manifest's, `TREEHASH` and the one computed from `SHA256SUMS` agree), uploads the
run's own `wbm_init/`, output and run state, and writes a `SHA256SUMS` and a `metadata.json` with no `about.isBasedOn`. The
gateway composes that document whole (`publish.compose_code_metadata`) and sends the same publish job as for a snapshot.
One consequence of the tree hash covering `gdal_test_files/`: a snapshot's `uses.modelCode.treeHash` must stay the hash
without it (the three published snapshots and every snapshot check), so it is not the manifest's `treeHash` for a revision;
the gateway computes it from the version's `SHA256SUMS` and `codeState` accepts it. The spec is unchanged.

## Alternatives considered

- **Templates: a published snapshot per region with only the required inputs.** That is the existing
  snapshot start with curated snapshots; it needs a run and a publish per template and inherits their
  period and outputs. Rejected as a separate path; an admin may still publish such snapshots.
- **Unpublished template inits held by the gateway.** A new kind of artifact with its own lifecycle,
  storage and owner, for what an empty start with a required-input checklist already gives. Rejected.
- **The gateway writes a whole snapshot folder for the toolkit.** It would duplicate the code tree per
  draft and make the gateway build a `metadata.json` the toolkit then trusts. Rejected: the code is
  already published and pinned (ADR 0032); the run should read it from there.
- **A default image for all code versions.** Breaks rule 2 and hides that 22.1.1 and 23.9.0 run in
  different images today. Rejected.

## Consequences

- The toolkit gains `sim run --code`, `code fetch`, `code set-container`, an empty-base changes file,
  and a publish without a base; the manifest format gains `container` (a toolkit release, then the
  gateway, ADR 0025).
- Every gateway place that reads "the snapshot" of a draft reads its basis instead; a code basis has
  no published answer and no spool cache to share until a run on the same variant exists.
- ADR 0028's "the starting point is a snapshot" and the null-list reading of ADRs 0045/0046 hold only
  for snapshot-basis drafts; `gateway.md` changes with the build.
- A new snapshot can be made from published model inputs without an admin publishing a template.

## Verified, and what stays open

Settled by the Anvil checks of 2026-11-25 (`ops/anvil/param-tests/code-basis/`): a code-basis init with only
the required keys runs on 22.1.1 and 23.9.0, at one month and at Global size; which keys are required;
that the toolkit runs a hand-made snapshot-shaped folder; and that `gdal_test_files/` is needed.

Settled on 2026-11-26 through the local gateway on Anvil, each a real SLURM job:

- Wyoming, `22.1.1-r1`, one month, 2 cores: COMPLETED (SLURM 22423480).
- Global (2,302,331 cells), `23.9.0-r1`, one month, module-free, 8 cores: COMPLETED in 8 min 54 s for the whole
  job, 9.89 GB MaxRSS on the batch step (SLURM 22424233), against an estimate of 6 min 15 s of WBM time and
  11.6 GB (the memory constants were then refitted to the two measurements: 0.70 GB + 3.99 KB per cell).
- The base-less snapshot published from the first run (`snapshots/48d46454…`, tag `test`, may be deleted) was
  derived as a draft and rerun through the ordinary snapshot path (SLURM 22424145, 1 core, 2 min 25 s,
  478 MB, COMPLETED): the catalogue, the published-answer check and the submit all treat it as any snapshot.
- The wizard was walked in the browser through Start from, Data (region, precipitation, air temperature, AWC
  and rooting-depth pickers, with the AWC datasets in mm/m), Period and its spin-up default. Review and the
  submit were exercised through the API and in tests.

Known limits, none blocking:

- The time constants of §5 come from one month on two networks, cold spool; the fixed cost is not separated
  from the fetch and spool build, which the walltime's 15-minute allowance covers.
- The cost a module adds is taken from ADR 0048's constants, not measured per module.
- A run with a module on, a warm spool and a mid-size network have not been run through the gateway.
- `snapshot publish` for a base-less run was run once (SLURM 22424040): no `isBasedOn`, 30 files whose
  `SHA256SUMS` check out, `snapshot validate` passes.
