# openghm

A Python **library + CLI** that wraps the three WBM **processing tools** behind one
entry point, calling them inside the lightweight WBM container
(`wbm-tools-lite`) via `singularity`/`apptainer` (or `docker` locally).

The core is UI-agnostic: it builds a `BuiltCommand` (the exact container invocation
plus any generated `.init`/Magic-Table files) and either runs it or shows it. The CLI
and the interactive wizard are thin frontends; `import openghm` exposes the same core
for notebooks, batch scripts, and a future GUI.

> Scope: the three synchronous processing commands — `network`, `spatial`,
> `temporal` — plus `sim`, WBM model runs either **locally** (`run`, foreground) or
> on **SLURM** (`submit` / `status` / `list` / `logs` / `cancel`), setup
> commands (`init`, `sif`), `snapshot` (`fetch` a published snapshot,
> `publish` a finished run as one, `validate` a folder), `code` (`hash` the WBM code a snapshot pins, `publish` a version of it), and `model-input` (`fetch`, `validate`, `derive`, `publish`). Snapshots are **self-describing folders** (a root
> `metadata.json`), and `sim` runs the folder you point it at.

**Status:** `sim submit` has run a real WBM job to completion on Anvil (Python 3.9.5)
and `sim status` reads live `sacct` records. The test suite covers the
processing-tool goldens, the dry-run contract, `sim` build/run + management, image
assets, `snapshot fetch` and `model-input fetch` (against a local HTTP fixture), `init`, the library API
and the wizard. On Anvil, a published snapshot fetched with `snapshot fetch` and run with
`sim submit`, with and without a prebuilt spool, reproduced its published output bit-for-bit. **Full library/API reference:**
[`docs/library.md`](docs/library.md).

## Install

`pip install` deliberately downloads **no container image** — it installs only the
pure-Python package. `openghm init` then sets you up (downloads the image(s) after
asking, and configures SLURM if you need it):

```sh
pip install openghm          # once published to PyPI (or: pip install packages/openghm from a checkout)
openghm init                 # interactive: pick runtime, download image, configure
```

The one exception to "pure-Python" is the optional extra `output`
(`pip install 'openghm[output]'`): `h5py`, `numpy` and `h5netcdf` are native wheels, and
only `openghm output ...` ([below](#reading-output-openghm-output)) needs them. They
install on Anvil's `module load python/3.9.5` (h5py 3.14.0 and numpy 2.0.2, checked
2026-10-09); without the extra every other command works and `output` exits 1 saying so.

**Installing from a checkout needs pip 21.3 or newer.** The package reaches the
spec schemas through a relative symlink (`src/openghm/schemas` -> the repository's
top-level `schemas/`), and pip older than 21.3 copies the source tree to a temporary
directory before building, where the symlink dangles: the build stops with
`openghm: ... does not resolve to the spec schemas`. No build setting can fix that
from inside the copy. Anvil's `module load python/3.9.5` venv has pip 21.1, so there
(from the repository root):

```sh
module load python/3.9.5 && python -m venv venv
venv/bin/python -m pip install --upgrade pip              # 21.1 -> current, into the venv
env -u PYTHONPATH venv/bin/python -m pip install packages/openghm
```

The `env -u PYTHONPATH` is needed on Anvil: the module puts its own pip 21.1.2 on
`PYTHONPATH`, which shadows the venv's upgraded pip, so a plain `venv/bin/python -m
pip` still runs 21.1 and fails the same way. (`openghm` itself runs fine with the
module loaded.) The alternative that keeps the old pip is one flag, accepted only by
pip 21.1 to 21.x:

```sh
venv/bin/python -m pip install --use-feature=in-tree-build packages/openghm
```

A wheel or sdist built once (`python -m build`) carries the schemas as real files
and installs under any pip.

`init` announces each image's size (about 300–330 MB each) and asks before
downloading. Non-interactive setup for CI/provisioning:

```sh
openghm init --non-interactive --preset local   # or --preset anvil
openghm sif list                                 # what's published / already cached
openghm sif pull wbm-tools-lite                  # fetch an image on demand
openghm sif pull wbm-v2-lite:2.0.0               # one exact version
```

Images are named `<image>:<version>` (`openghm sif list` shows them; a bare
`<image>` or `<image>:latest` follows the manifest's `latest` alias). They come
from `containers/manifest.json` in the public bucket, are checked against its
sha256, and are cached at `<sif_dir>/<image>/<version>/<filename>`. The old names
`lite`, `1.0.0` and `2.0.0` still work as `wbm-tools-lite`, `wbm-v1-lite:1.0.0`
and `wbm-v2-lite:2.0.0`. `sif` in the config (the tools image, for `network`,
`spatial`, `temporal`) defaults to where `sif pull wbm-tools-lite` puts it.

Requires Python ≥ 3.9. All dependencies are pure-Python (`click`, `rich`,
`questionary`, and `tomli` on < 3.11), so installation needs no compiler — important
for HPC. Images are cached under `sif_dir` (default `~/.openghm/sif`) and model
inputs under `model_input_dir` (default `~/.openghm/model-inputs`); fetched WBM code versions under
`code_dir` (default `~/.openghm/code`); spool files shared
between runs under `spool_cache` (default `~/.openghm/spools`; keep it on the filesystem
of `output_base`, see [Simulations](#simulations-openghm-sim)); an existing
Anvil shared install keeps working without `init`.

## Use as a library

```python
import openghm

# Run spatial aggregation
res = openghm.spatial(
    mt="/work/test.MT.csv",
    data_code="Global_tracking_runoff_y",
    mask_code="US_states_6min",
    work="/scratch/work",
    mounts={"gt_output": "/.../gtout", "masks": "/.../masks"},
    output="/work/out.nc",
)
print(res.exit_code, res.display)

# Dry-run: build the command without executing it
res = openghm.preclip(
    net="/.../05min_flwdir.tif", output="/work/preclip.asc",
    work="/scratch/work", mounts={"network": "/.../network"},
    lon_min=-110, lon_max=-100, lat_min=40, lat_max=48,
    dry_run=True,
)
print(res.display)        # the singularity exec line

# Switch runtime
res = openghm.temporal(
    mt="/work/test.MT.csv", src_code="RUNOFF_M", dst_code="RUNOFF_Y",
    work="/scratch/work", mounts={"gt_output": "/.../gtout"},
    runtime="docker", dry_run=True,
)

# Run a WBM model simulation locally (foreground, no SLURM)
res = openghm.run(snapshot_dir="/path/to/wbm_storage_v2.0.0", simulation_id="smoke")
print(res.exit_code)
# …or submit it to SLURM instead
res = openghm.submit(snapshot_dir="/path/to/wbm_storage_v2.0.0", simulation_id="run-001")
```

The processing functions (`preclip`, `subset`, `spatial`, `temporal`) and the model
runners (`run` = local, `submit` = SLURM) all load `~/.openghm/config.toml`
automatically and return a `RunResult` (with `display`, `argv`, `exit_code`,
`stdout`). Pass `dry_run=True` to inspect without running; `capture=True` to capture
stdout/stderr. Raise `openghm.OpenghmError` on bad options.

For the complete API — every option field, all data types, mounts/path-translation
rules, config, runtime selection, error handling, and recipes — see
**[`docs/library.md`](docs/library.md)**.

## Use as a CLI

| Command | Wraps | Notes |
|---|---|---|
| `openghm network preclip` | `networkTools` (preclip) | CLI **generates the `.init`** from flags |
| `openghm network subset` | `networkTools` (subset) | rectangle or `--shapefile` polygon modes |
| `openghm spatial` | `spatial_aggregation.pl` | `--mt` required; `--key-file` auto-defaults under `/work` |
| `openghm temporal` | `temporal_aggregation.pl` | `--mt` required |
| `openghm init` | — | one-time setup: download image(s), configure runtime/SLURM |
| `openghm sif list` / `pull <image[:version]>` | — | list published images / download one into `sif_dir` |
| `openghm snapshot fetch <id>` | anonymous HTTPS | download `snapshots/<id>/`, every model input it links and the image it pins, verified; `--dest`, `--no-model-input`, `--no-image`, `--jobs` |
| `openghm snapshot publish <run dir> --metadata FILE` | `s3cmd`, anonymous HTTPS | publish a finished run's work directory as `snapshots/<id>/`; `--id`, `--dry-run`, `--s3cfg`, `--s3cmd`, `--base-url`, `--jobs`; see below |
| `openghm snapshot validate [PATH]` | — | check a folder's `metadata.json` and layout against the snapshot spec, its WBM code against the tree hash `uses.modelCode.treeHash` pins (ADR 0032), and the cached model inputs it links (`uses.modelInputs`) against the run init (ADR 0045): every `/wbm/data/` and `/wbm/data_init/` path the init names is in one of them, and inputs overlap only with the same bytes; an input not in `model_input_dir` means the check is not run (not a failure); `--config`, `--json` (`modelInputs`) |
| `openghm code hash [DIR]` | — | print the tree hash of the WBM code in `DIR` (`model/`, `utilities/` and `lib_dir/` where present, `_Inline` left out; ADR 0032, ADR 0051), the value `uses.modelCode.treeHash` pins; `--with-gdal-test-files` also covers `gdal_test_files/`, the hash of a code version (ADR 0050) |
| `openghm code publish SOURCE` | `s3cmd`, anonymous HTTPS | publish WBM code from a directory or `.tar`/`.tar.gz`/`.tgz`/`.zip` as `wbm-code/wbm/<version>/`; `--revision`, `--gdal-test-files DIR`, `--dry-run`, `--s3cfg`, `--s3cmd`, `--base-url`, `--jobs`; see below |
| `openghm code fetch wbm/<version>` | anonymous HTTPS | download `wbm-code/wbm/<version>/` (`model/`, `utilities/`, `lib_dir/` and `gdal_test_files/` where the version has them) into `code_dir`, verified against the manifest's `treeHash`; refuses a `withdrawn` version; `--dest`, `--jobs`, `--config`; exit 0 done, 1 a file or the hash failed, 2 cannot go on |
| `openghm code set-container <version> <image>:<version>` | `s3cmd`, anonymous HTTPS | pin the image a run on that code version uses, copying its digest from `containers/manifest.json`; `--clear` removes the pin; `--dry-run`, `--s3cfg`, `--s3cmd`, `--base-url`; exit codes as `set-status` |
| `openghm code manifest` | anonymous HTTPS | print `wbm-code/manifest.json`, the index of published WBM code versions and their status; `--base-url` |
| `openghm code manifest sync` | `s3cmd`, anonymous HTTPS | build or refresh that manifest from the bucket's `wbm-code/wbm/` trees; `--dry-run`, `--s3cfg`, `--s3cmd`, `--base-url` |
| `openghm code set-status <version> current\|legacy\|withdrawn` | `s3cmd`, anonymous HTTPS | change a version's status in the manifest; `--reason` (required for `withdrawn`), `--dry-run`, `--s3cfg`, `--s3cmd`, `--base-url`; see below |
| `openghm model-input fetch <id>` | anonymous HTTPS | download `model-inputs/<id>/` into `model_input_dir`, verified; `--dest`, `--jobs` |
| `openghm model-input validate [PATH]` | — | check a folder's `metadata.json` and layout against the model-input spec, and its tree against ADR 0045: every `.init` ASCII with `Code_Name`, `category`, a valid `subcategory` and a citation, one category throughout, every file described by at least one `.init` |
| `openghm model-input derive <folder> --manifest FILE [-o FILE]` | — | write the folder's `metadata.json` (category, datasets, temporal coverage) from its `.init` files and a manifest (`id`, `slug`, `about`, `coverage.spatialCoverage`, optional `networks`); refuses a tree `validate` refuses; stdout by default |
| `openghm model-input publish <folder> --manifest FILE` | `s3cmd`, anonymous HTTPS | publish a folder as `model-inputs/<id>/` (ADR 0045): the folder's files uploaded, `--copy FILE` (`[{path, from, sha256}]`) files copied server-side from published inputs after checking their `SHA256SUMS`, then `SHA256SUMS` and the derived `metadata.json` last; refuses what `validate` refuses before the first write; `--id`, `--dry-run`, `--s3cfg`, `--s3cmd`, `--base-url`, `--jobs`. Exit codes as `snapshot publish` (no 3); module docstring of `openghm.model_input_publish` |
| `openghm sim fetch-inputs [PATH]` | anonymous HTTPS | download what one run needs of its model inputs into `model_input_dir`; `--code`, `--changes`, `--model-input`, `--jobs`; see [below](#fetching-what-one-run-needs-openghm-sim-fetch-inputs) |
| `openghm sim run [PATH]` | `singularity`/`docker` WBM run | **local, foreground, no SLURM**; same snapshot mechanism as `submit`; `--model-input ID` (repeatable, ordered) runs with those model inputs instead of the snapshot's; `--cores N`; `--test` is WBM's `-test` (one time step, no output) on a fresh spool, a check that the init starts (ADR 0057); `--code wbm/<version>` runs a fetched code version with no snapshot (ADR 0050, see [Simulations](#simulations-openghm-sim)) |
| `openghm sim submit [PATH]` | `sbatch` + `singularity` WBM run | snapshot folder (default cwd) w/ `metadata.json`; split-mount; `--spool cache\|fresh` (default `cache`); writes `simulation.json` |
| `openghm spool variant [PATH]` | `perl` in the pinned image | print a snapshot's spool variant and what it is made of, as JSON (`--init`, `--changes`, `--model-input ID`) |
| `openghm spool has [PATH]` | `perl` in the pinned image, anonymous HTTPS | print whether the spool cache holds what the run would read (`spool variant`'s options): `variant`, `years`, `needed` and `missing` (files) and `state` `cached`, `partial`, `none`, `unlisted` (nothing published, some days left by an earlier run) or `unknown` (the S3 listing fails); uses `prepare`'s own selection, writes nothing and runs no WBM (ADR 0049) |
| `openghm spool prune [--dry-run]` | `myquota` | delete the least recently used years of the spool cache when scratch is nearly full (`--high`, `--low`, `--json`); `--all` deletes every unit no running simulation holds, whatever the quota says |
| `openghm spool status [--json]` | `myquota` | print the scratch quota (files and bytes) and what the spool cache holds per variant, with the unexpired leases; deletes nothing |
| `openghm output inventory <work dir>\|--snapshot <id>` | h5py (extra `output`) | describe a run's WBM output: the files and years that exist, each variable with its units and display settings, the grid; see [Reading output](#reading-output-openghm-output) |
| `openghm output subset <work dir>\|--snapshot <id> --var V --resolution R --format nc\|png\|webp\|json` | h5py (extra `output`; Pillow for `webp`) | cut one variable by period and area: a NetCDF file, a north-up map, or a pixel's series; refuses a call over its limits |
| `openghm sample <work dir> --id ID --var V --start D --end D (--point ID,LON,LAT ... \| --points-file F --id-col C --x-col C --y-col C)` | `networkTools` in the tools-lite image | sample a finished run's variable at points, snapped to the river network (`--snap-km`); writes `<work dir>/tools/point_sampling/<id>/`; `--force`, `--dry-run`, `--json`, `--config`, `--runtime`, `--sif`; see [Point sampling](#point-sampling-openghm-sample) |
| `openghm sim status <id\|jobid>` | `sacct` | State / ExitCode / Elapsed |
| `openghm sim state <work dir> [--json]` | — | whether a work directory holds a resumable WBM state (`none`, `resumable` with `saved_at`, `inconsistent`) |
| `openghm sim list` | — | table of runs under `output_base` (reads `simulation.json` sidecars) |
| `openghm sim logs <id> [-f]` | slurm `.out`/`.err` | print or `--follow` (tail) the SLURM log |
| `openghm sim cancel <id>` | `scancel` | cancel the run's SLURM job (`-y` to skip confirm) |
| `openghm wizard` | — | interactive, prompt-driven; one-line hint per step |

### Mounts (mirrors `images/wbm-tools-lite/run/wbm-tools`)
- `--mount NAME=DIR` (repeatable) → binds `DIR` to `/data/NAME`
- `--work DIR` → binds `DIR` to `/work` (outputs + generated init/MT)

Host paths you pass (`--net`, `--output`, …) are translated to container paths
automatically; a path already container-absolute (`/data/...`, `/work/...`) is passed
through. For `spatial`/`temporal` the `--mt` Magic Table must already use container
paths (v1 does not rewrite it).

### Global flags
`--runtime singularity|apptainer|docker` · `--sif <path>` (or docker image) ·
`--dry-run` · `-v/--verbose` · `--json` · `--config <path>` · `--version`.
Config is read from `~/.openghm/config.toml` (written by `openghm init`, or
auto-created with defaults on first use).

### Examples

```sh
# Preclip a network to a rectangle (generates the init for you)
openghm network preclip \
  --mount network=$NET --net $NET/05min_flwdir.tif \
  --work $WORK --output /work/preclip.asc \
  --lon-min -110 --lon-max -100 --lat-min 40 --lat-max 48

# See the exact container command without running it
openghm spatial --mt /work/test.MT.csv --data RUNOFF_Y --mask US_states_6min \
  --mount gt_output=$GTOUT --mount masks=$MASKS --work $WORK \
  --output /work/out.nc --dry-run

# Monthly → yearly aggregation
openghm temporal --mt /work/test.MT.csv --no-datacube-check \
  --start 2000-01-01 --end 2002-12-31 \
  --mount gt_output=$GTOUT --work $WORK \
  --src RUNOFF_M --dst RUNOFF_Y
```

### Fetching a snapshot (`openghm snapshot fetch`)

```sh
openghm snapshot fetch <id>                    # -> ./<id>, plus its model inputs in model_input_dir and the pinned image in sif_dir
openghm snapshot fetch <id> --dest /scratch/me/snap --jobs 16 --no-image --no-model-input
```

Reads `snapshots/<id>/` from the public bucket with anonymous HTTPS (no
credentials). It downloads everything **except** `wbm_output/` (a snapshot carries
its output, it does not consume it; ADR 0009 — the fetched tree gets an empty
`wbm_output/`, which the layout requires), `WBM_run_state/` (a new run
starts its own), `data/` and `data_init/` (a snapshot holds no input data; it
links model inputs, ADR 0015, 0045), and `spool/` (a spool belongs to the set of model inputs
and runs share it through the spool cache, see [Simulations](#simulations-openghm-sim);
an old tree whose listing still has a `spool/` is fetched without it).

- Every file with a `SHA256SUMS` line is checked against it. `SHA256SUMS` itself
  has no line, so it is checked by size and, when its ETag is a plain MD5 (not
  multipart), by MD5. A file in the bucket with no line, or a line with no object,
  is a failure.
- Modes come from each object's `x-amz-meta-s3cmd-attrs` header (ADR 0022); an
  object without one is a failure rather than a guessed mode (setuid/setgid/sticky
  bits are never applied).
- The model inputs are `uses.modelInputs` from `metadata.json`, each fetched into
  `<model_input_dir>/<id>/` and checked like the snapshot, one `model input: <path>` line each. A
  model input that several snapshots link (Wyoming and Global share six) is downloaded once: the
  second fetch finds every file valid and skips it. `--no-model-input` leaves them all out.
- The image is `uses.container.https` from `metadata.json`, cached under `sif_dir`
  and checked against `uses.container.digest`.
- Once the tree is down, its WBM code (`model/`, `utilities/` and `lib_dir/` where present) must hash to
  `uses.modelCode.treeHash` (ADR 0032; `openghm code hash` prints it). A code tree that does
  not is a failure listed as `WBM code`, naming both hashes, and the model inputs and the image
  are then not downloaded. A `metadata.json` that pins no code stops the fetch with exit 2.
  A `<file>.part` left by an interrupted run is removed before the check, so it cannot change the hash.
- A model input file in the cache is hashed when it is downloaded, when its size or times changed, and when it
  was last hashed 14 days ago; not by every fetch (ADR 0061). The note of it is `<model_input_dir>/.<id>.verified.json`:
  delete it to have the next fetch hash everything.
- It resumes: a file already at its path with the right size and hash is skipped
  (re-run it after an interruption; the last line is `downloaded N, skipped M,
  failed K`). Exit status is 1 if anything failed (a file, the image, the code), with the paths
  listed, and 2 when the fetch cannot go on (an unknown id, an unreadable `metadata.json`, no
  `uses.modelCode`).
- A transient error is tried again, three attempts with a growing pause: for a file,
  and for each page of the listing. Unreachable, a dropped connection and a 5xx are
  transient; a 403 or 404 is an answer and is not.

### Fetching a model input (`openghm model-input fetch`)

```sh
openghm model-input fetch <id>                 # -> <model_input_dir>/<id>, where `sim` looks
openghm model-input fetch <id> --dest /scratch/me/input --jobs 16
```

Reads `model-inputs/<id>/` (all of it, `metadata.json` and `SHA256SUMS` included)
with the same anonymous HTTPS, `SHA256SUMS` check, modes and resume as
`snapshot fetch`, and prints `model input: <dir>` and the `downloaded N, skipped M,
failed K` line. `snapshot fetch` does this for every model input a snapshot links; use
`model-input fetch` to get one alone.

### Fetching what one run needs (`openghm sim fetch-inputs`)

```sh
openghm snapshot fetch <id> --dest snap --no-model-input
openghm sim fetch-inputs snap --changes changes.json      # the arguments of the `sim run` to come
openghm sim fetch-inputs --code wbm/<version> --changes changes.json --model-input <id> [--model-input <id> ...]
```

Fetches into the same cache as `model-input fetch`, without the days of daily datasets that the run cannot read
(ADR 0062): it keeps the run and its spin-up with a month to spare on each side, each dataset's first day, and the year
2001. Every other file is fetched, and so is everything when the run's dates cannot be worked out (stderr says why). The
last line ends in `N not needed by the run`. It never removes a file, and a later `model-input fetch` completes the
input. `sim run` and `sim submit` refuse a run whose days are not all in the cache. Exit status: 0; 1 if a file failed;
2 when it cannot start.

### Publishing a run (`openghm snapshot publish`)

```sh
openghm snapshot publish <run dir> --metadata metadata.json --dry-run     # the plan; writes nothing, needs no credentials
openghm snapshot publish <run dir> --metadata metadata.json               # prints "snapshot id: <id>", then publishes
openghm snapshot publish <run dir> --metadata metadata.json --id <id>     # a retry under the same id
```

`<run dir>` is a simulation's work directory, the one `sim submit` / `sim run` leave
under `output_base`: its `simulation.json` names the base snapshot, and `wbm_init/`,
`wbm_output/<sim id>/` and `WBM_run_state/` hold the run. `--metadata` is the new
snapshot's `metadata.json`, which the caller composes; the command checks it and sets
its `id`. Run it in a SLURM job on Anvil (a large output takes hours); it uses
`s3cmd` with `--s3cfg` (default `~/.s3cfg`), whose contents it never reads or prints.
ADR 0031 has the reasoning.

The new `snapshots/<id>/` holds:

- the base's files **copied server-side** (same bytes, same `x-amz-meta-*` and so the same
  file modes, ADR 0022), except `metadata.json`, `SHA256SUMS`, `wbm_init/`, `wbm_output/`,
  `WBM_run_state/` and `spool/`, and `data/` and `data_init/` as `snapshot fetch` leaves them;
- the run's `wbm_init/`, `wbm_output/<sim id>/` and `WBM_run_state/`, **uploaded** public-read
  with their file modes and each file's sha256 as `x-amz-meta-sha256`. The run's `spool/` and
  `spool-cache` are not uploaded;
- a new `SHA256SUMS` by the recipe in
  [`snapshot-layout.md`](../../docs/reference/snapshot-layout.md#generate-sha256sums): the base's
  own line for a copied file, a hash for an uploaded one, no line for `wbm_output/`;
- `metadata.json`, **last**. A `snapshots/<id>/` without one is an unfinished publish.

**A run on a code version** (`sim run --code`, ADR 0050) has no base snapshot. Its snapshot is made the
same way from the published code instead: `model/`, `utilities/` and `gdal_test_files/` of
`wbm-code/wbm/<version>/` are copied server-side (the version's `SHA256SUMS` lines become the new
`SHA256SUMS`'s lines), and `metadata.json` has **no `about.isBasedOn`**. The checks differ in these:
`wbm-code/manifest.json` lists the version (not withdrawn, container pinned), its tree hash, the version's
`TREEHASH` and the one computed from its `SHA256SUMS` are the `treeHash` of the run's `simulation.json`;
`uses.modelCode` is that version with the tree hash a snapshot pins, which is the same code **without**
`gdal_test_files/` (so it differs from the manifest's); and `uses.container` is the pinned image with the
`oras` and `https` that `containers/manifest.json` gives it.

What it checks **before the first write** (a failure writes nothing):

- the given `metadata.json` passes the snapshot spec once its `id` is set (whatever `id` it
  carried is replaced, so a copy of the base's document cannot publish onto the base), and
  agrees with the run: `simulation.init` is the run's init, `uses.modelInputs` lists the run's
  model inputs (compared as sets), `uses.container` is the base's, and `about.isBasedOn` names the base;
- its `uses.modelCode.treeHash` is the tree hash of the code the publish copies from the base
  (ADR 0032), computed from the base's `SHA256SUMS` lines, which is how the copied bytes are
  known. A document that pins other code is bad input (exit 2), the same kind of failure as
  `uses.container` not being the base's, with nothing written;
- the run succeeded (`exit_code` is not non-zero), `wbm_output/<sim id>/` holds no empty file, a
  `daily/wbm_<year>.nc` for every year from the init's first year (`Run_Start`, else the spinup's
  `Start`) to its `Run_End`, and, when the init sets `Temporal_Aggregation => 1`, a
  `monthly/<variable>/wbm_<year>.nc` for every `Output_vars` entry and year. Other files are fine.
  What the init does not state (no run dates, a monthly or sub-daily file size, no
  `Output_vars`) is not checked, and a `note:` line says so;
- the tree passes the layout spec.

What it does **per key**: it reads the key first. Absent, it writes it. Present with the same
bytes, it skips it. Present with other bytes, it stops, and nothing is replaced. So a retry
with the same `--id` continues where the last attempt stopped. "Same bytes" is decided by:

| Key | Same bytes when |
|---|---|
| uploaded (`wbm_init/`, `wbm_output/`, `WBM_run_state/`, `SHA256SUMS`, `metadata.json`) | the size is equal, and `x-amz-meta-sha256` is equal; an object with no such header is the same when its ETag equals the local file's MD5 |
| copied | the size and the ETag equal the source's |

Before writing anything it also reads `metadata.json`: one with other bytes under this id
stops the publish with nothing changed. Order: copies, uploads, `SHA256SUMS`, `metadata.json`
(`--jobs` parallelises within the copies and within the uploads). The exit code of every
`s3cmd` call is checked. Afterwards it re-reads `SHA256SUMS` anonymously and HEADs every key
anonymously: present, public-read, the size it wrote, and for an upload the mode and sha256 it
sent.

`--dry-run` prints every key with its action, `copy`, `upload` or `skip`, decided from
anonymous reads, so it needs no credentials. It exits with the code a real run would stop at.

Exit codes:

| Code | Meaning |
|---|---|
| 0 | done (with `--dry-run`: a plan that would go through) |
| 2 | bad input: an unreadable run, base or `metadata.json`; `metadata.json` fails the spec or disagrees with the run, including a `uses.modelCode.treeHash` that is not the tree hash of the code to be copied; a bad `--id` |
| 3 | output incomplete: the run failed, or lacks a year or variable the init asked for, or holds an empty file; the tree fails the layout |
| 4 | a key already holds other bytes (nothing is replaced) |
| 5 | no credentials: `--s3cfg` missing or unreadable, or no `s3cmd` |
| 6 | an `s3cmd` call failed (a read, a copy or an upload) |
| 7 | verification failed: a key is missing, not public-read, or the wrong size, mode or hash |
| 8 | a cached file of a model input the run read is not the published one: run it again, the next fetch replaces the file |

A line `snapshot id: <id>` is printed, to stdout, before the first write.

### Publishing WBM code (`openghm code publish`)

```sh
openghm code publish <dir or archive> --dry-run     # version, tree hash, keys, mode fixes; writes nothing, needs no credentials
openghm code publish <dir or archive>               # publish wbm-code/wbm/<version>/
openghm code publish <dir or archive> --revision 1  # other bytes under a published version: wbm-code/wbm/<version>-r1/
openghm code publish <dir or archive> --gdal-test-files <dir>   # when the source has no gdal_test_files/ beside model/
```

`SOURCE` is a directory or a `.tar`, `.tar.gz`, `.tgz` or `.zip`. The code root is the folder
holding `model/` and `utilities/` (and `lib_dir/`, from WBM 26.10.0): the source itself or its single top-level folder; anything
else is refused, listing what was found. An archive is extracted into a temporary directory
member by member, and an absolute path, a `..` component, a link, a device or a fifo is refused.
`<version>` is the `WBM_VERSION` constant in `model/wbm.pl` (ADR 0032). `gdal_test_files/` (the fixtures
WBM's start-up self-test reads, ADR 0050) is taken from the source when it has the folder beside `model/`
and `utilities/`, or from `--gdal-test-files DIR` when it does not (both is an error, and so is an empty
folder); it is published as given, and the tree hash covers it, so a source without it hashes as before
(a snapshot's `uses.modelCode.treeHash` never covers it). Like `snapshot publish`
it uses `s3cmd` with `--s3cfg` (default `~/.s3cfg`, never read or printed) and writes only keys
that are absent.

The tree is `model/`, `utilities/` and `lib_dir/` when there is one (`_Inline` included, although the tree hash leaves it
out) and `gdal_test_files/` when there is one, each file public-read with its mode and sha256 (`x-amz-meta-s3cmd-attrs`,
`x-amz-meta-sha256`; ADR 0022), then `SHA256SUMS`, then `TREEHASH` (one line), **last**: a prefix
without `TREEHASH` is an unfinished publish, and a retry continues where it stopped. Modes are
the source's own, except that `model/wbm.pl` and `utilities/build_spool.pl`, which WBM runs
directly, are published `0755` when the source has them non-executable; a `mode fix:` line says
so. A symlink in the tree is refused.

If `wbm-code/wbm/<version>/TREEHASH` already holds this tree hash, it prints
`already published` and changes nothing. If it holds another, the command stops (exit 4) and names
the next free `<version>-r<N>`; republish with `--revision N`, which is never chosen for you.
Afterwards it HEADs every key anonymously, re-reads `SHA256SUMS` and `TREEHASH`, and recomputes
the tree hash from the published `SHA256SUMS`.

Exit codes:

| Code | Meaning |
|---|---|
| 0 | done, or already published (with `--dry-run`: a plan that would go through) |
| 2 | bad input: an unreadable or unsafe source, no code root, no `WBM_VERSION`, a link or special file in the tree, a bad `--revision`, an empty or doubly given `gdal_test_files/` |
| 4 | the version, or a key under it, already holds other bytes (nothing is replaced) |
| 5 | no credentials: `--s3cfg` missing or unreadable, or no `s3cmd` |
| 6 | an `s3cmd` call failed (a read or an upload) |
| 7 | verification failed: a key is missing, not public-read, or the wrong size, mode or hash |
| 8 | the code is published and verified, but `wbm-code/manifest.json` could not be updated (repair: `openghm code manifest sync`) |

Last, `code publish` lists the version in `wbm-code/manifest.json` (below): added as `current` with
today's UTC date, unless it is already listed with this tree hash (then nothing is written). A listing
with another tree hash, or a manifest that is not valid, stops the publish before the first write
(exit 4); a manifest write that fails afterwards is exit 8, not a failed publish. `--dry-run` shows the
manifest action.

### The code manifest (`wbm-code/manifest.json`)

The one mutable object under `wbm-code/`, written only by the toolkit (the trees stay immutable):

```json
{
  "manifestVersion": 1,
  "code": {
    "wbm": {
      "aliases": { "latest": "23.9.0" },
      "versions": {
        "22.1.1": { "treeHash": "<64 hex>", "status": "current", "published": "2026-10-07" },
        "23.9.0": { "treeHash": "<64 hex>", "status": "legacy", "published": "2026-10-07",
                    "container": { "image": "wbm-v2-lite", "version": "2.0.0", "digest": "sha256:<64 hex>" } },
        "23.9.0-r1": { "treeHash": "<64 hex>", "status": "withdrawn", "published": "2026-10-08", "reason": "<text>" }
      }
    }
  }
}
```

- Versions are `WBM_VERSION` values, optionally `-r<N>`. They are ordered by splitting the base on `.`
  and comparing numeric parts as integers, a non-numeric part as a string after the numeric ones, and
  `-r<N>` after the same base without it (`23.9.0 < 23.9.0-r1 < 23.9.0-r2 < 23.9.1`, `23.9.0 < 23.10.0`).
  `aliases.latest` is the highest, informational only. `published` is an ISO date (UTC).
- `status`: `current` (new snapshot drafts may start from a snapshot on this code; several versions
  may be current), `legacy` (existing snapshots on it keep working and stay visible, no new draft
  starts from them), `withdrawn` (known bad; the entry also has `reason`, and only it does).
- `container` (optional, ADR 0050) is the image a run on that version uses: `image` and `version` of an
  entry of `containers/manifest.json`, `digest` its `sha256` as `sha256:<64 hex>`. Entry key order:
  `treeHash`, `status`, `published`, `container`, `reason`; a parse is strict.
- `openghm code set-container <version> <image>:<version> [--dry-run]` pins it (the version must be
  listed, the image must be an exact `<image>:<version>` of `containers/manifest.json`, not an alias),
  prints the before and after, and says so when nothing changes. `sync` and `set-status` keep an
  existing pin.
- `openghm code fetch wbm/<version> [--dest DIR]` downloads `wbm-code/wbm/<version>/` (without `TREEHASH`)
  into `<code_dir>/wbm/<version>` (config `code_dir`, default `~/.openghm/code`), checks each file
  against the published `SHA256SUMS`, then the whole tree against the manifest's `treeHash`
  (`gdal_test_files/` included). A version that is not listed or is `withdrawn` is refused (exit 2); a
  file or hash that fails is exit 1.
- `openghm code manifest [--base-url URL]` prints it; a manifest of any other shape is an error (exit 4).
- `openghm code manifest sync` lists `wbm-code/wbm/` anonymously, reads each `<version>/TREEHASH`, and
  adds the versions the manifest lacks as `current` (published = the `TREEHASH` object's Last-Modified
  date). Existing entries are kept as they are; one whose tree hash differs from the bucket's `TREEHASH`
  is an error (exit 4) and nothing is written. A prefix without `TREEHASH` is skipped. `--dry-run`
  prints the result only.
- `openghm code set-status <version> <status> [--reason TEXT]` changes one entry (the version must be
  listed; `withdrawn` needs `--reason`; another status drops it), prints the before and after, and says
  so when nothing changes.
- Every write reads the manifest anonymously first, uploads it public-read through `s3cmd`, and reads it
  back anonymously to confirm (exit 7 if it differs).

### Reading output (`openghm output`)

WBM output is read **where it is**, on Anvil, and the commands answer subsets
(ADR 0033); nothing is precomputed or stored. They are short commands for a login node
(rule 7): each refuses, with a message, a call that would read or write more than its
[limits](#limits).

```sh
pip install 'openghm[output]'                            # h5py, numpy, h5netcdf (see Install)
openghm output inventory <work dir> --json               # a run on scratch: <output_base>/<sim id>
openghm output inventory --snapshot <id> --json          # a published snapshot's wbm_output/
openghm output subset <work dir> --var runoff --resolution monthly --start 2000-03 --format png --json
openghm output subset --snapshot <id> --var runoff --resolution daily --start 2000 --point -99.3,42.6 --format json
openghm output subset <work dir> --var runoff --resolution daily --start 2000-01 --end 2000-03 \
    --bbox -105,35,-100,40 --format nc --out /scratch/x/runoff.nc --json
```

**The source** is a work directory (the output is at `wbm_output/<run>/` under it; `--run NAME`
picks one when there are several, and the directory named for the simulation is taken without
being asked) or `--snapshot <id>`. A snapshot is listed with anonymous ListObjectsV2 (its
`SHA256SUMS` leaves `wbm_output/` out, so cannot say what exists) and read by HTTP range
requests from the bucket (`s3_base_url` in the config, default the bucket `fetch` uses); no
file is downloaded. A scratch file is opened with HDF5's file locking off, because a run still
writing holds a lock on its current year.

**The layout it reads** is WBM's: `daily/wbm_<year>.nc` (every variable, one year),
`monthly/<variable>/wbm_<year>.nc` and `yearly/<variable>/wbm_<year>.nc` (one variable and its
`_sigma`), `climatology/wbm_<variable>_<dc|mc|yc>.nc`, `<ID>.MT.csv`. Each variable is `float
v(time, lat, lon)` with `_FillValue = -9999`; `time` is `days since 1900-01-01` (daily files
stamp each day, monthly files the middle of the month, yearly files July 1); `lat` is stored
**south to north**. The monthly and yearly files hold per-day values (`mm/day`) where the MT
shows `mm/month` with `Var_Scale 30`.

**`output inventory`** lists what exists, not what the MT claims (it lists climatology records
that were never written, and its `File_Path` is a path inside the run's container, which is never
used). The files decide the variables, resolutions and years; the MT, found as `<run>.MT.csv`
or as the only `*.MT.csv`, adds display settings. With `--json`:

```json
{"source": {"kind": "folder", "path": "...", "run": "...", "base": "..."},
 "mt": "wbm_test.MT.csv",
 "grid": {"rows": 425, "cols": 807, "crs": "EPSG:4326", "cellSize": 0.0833,
          "bounds": {"west": -127.83, "south": 21.75, "east": -60.58, "north": 57.17},
          "lat": {"first": 21.79, "last": 57.13, "step": 0.0833}, "lon": {"first": ..., "last": ..., "step": ...},
          "latOrder": "south-to-north"},
 "resolutions": {"daily": {"years": [2000, 2001], "first": "2000-01-01", "last": "2001-12-31", "path": "daily/wbm_{year}.nc"},
                 "monthly": {"years": [...], "first": "...", "last": "...", "path": "monthly/{variable}/wbm_{year}.nc"},
                 "yearly": {...}, "climatology": {"kinds": ["daily", "monthly"]}},
 "variables": [{"name": "runoff", "longName": "Runoff", "units": "mm/day",
                "resolutions": {"daily": {"years": [...], "path": "daily/wbm_{year}.nc", "display": {...}},
                                "monthly": {"years": [...], "path": "monthly/runoff/wbm_{year}.nc", "display": {...}},
                                "climatology": {"daily": {"path": "climatology/wbm_runoff_dc.nc", "display": {...}}}}}],
 "files": {"count": 120, "bytes": 123456}, "warnings": []}
```

`units` is what the file stores. `display` (null when the MT has no record) is
`{"units": "mm/month", "scale": 30.0, "offset": 0.0, "legend": {"ramp": "DarkBlue", "min": 0.0, "max": 100.0, "log": false},
"processing": null, "round": "%.2f"}`: a displayed value is `stored * scale + offset`, and `legend` is
the MT's `DarkBlue(0:100)` (`Log` suffix: `log` true). The variables come in the MT's order, then the rest by
name. A file that cannot be opened is a `warnings` entry, not a failure.

**`output subset`** cuts one variable (`--var`) at one resolution (`daily`, `monthly` or `yearly`;
climatology is listed, not cut) between `--start` and `--end` over `--bbox W,S,E,N` or a `--point LON,LAT`:

- **Dates** are `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. A start rounds down to the first day it names and
  an end up to the last; a start alone means its own day, month or year; neither means everything the
  output holds. A time step is taken when its period overlaps the dates (a monthly step is its month,
  a yearly step its year). **Every year between the dates must have a file**: a gap is a refusal that
  names the years that exist.
- `--format nc` writes `--out` (required): a NetCDF-4 file of `time`, `lat`, `lon`, a `crs` and the one variable,
  with the source's attributes, units and fill value, `lat` as the source stores it (the attribute
  `openghm_lat_order` says so), compressed at deflate level 1. It is written to `<out>.part` and renamed, so `--out`
  is only ever a complete file; the directory is created (mode 0700). Answer: `path`, `bytes`, `rows`, `cols`,
  `latOrder`, `bbox` (the cells' outer edges), `units`, `fill`.
- `--format png` is a **north-up** map of **one** time step over the box (default: the whole grid),
  `--width` x `--height` pixels (default one per cell, shrunk to fit the size limit; one given keeps the box's shape),
  each pixel the value of the cell its centre falls in, coloured by the variable's legend, with fill, NaN and cells
  outside the grid **transparent**. A variable the MT does not describe is drawn over its own range with `Rainbow`
  (`legend.auto` true). Written to `--out`, or returned as `base64` in the answer. Answer: `width`, `height`,
  `bbox` (the box drawn), `time`, `units` (displayed), `legend` (`ramp`, `rampUsed`, `min`, `max`, `log`, `auto`, nine
  `colors` for a legend bar), `valueRange` (of the cells drawn, displayed), `bytes`, `path`, `base64`, `mediaType`.
  `--ramp`, `--min`, `--max` and `--log/--no-log` each replace that part of the legend. `--projection mercator` spaces the
  rows in equal steps of web Mercator y (EPSG:3857) instead of latitude, with the box held within 85.0511 degrees, so the
  image lies on a web map's tiles (Leaflet stretches an image overlay linearly in Mercator between its edges); the answer's
  `projection` says which.
- `--format webp` is the same map and answer as lossless WebP (`mediaType: image/webp`), with Pillow: about 40% smaller
  than the PNG (a 1024 px Global map: 100 KB against 169 KB) and as fast to write.
- `--format json` needs `--point`: the nearest cell's values over the period, `{"point": {"lon", "lat", "row", "col",
  "cellLon", "cellLat"}, "units", "valuesIn": "stored", "fill", "times": [...], "values": [...]}`, fill as `null`, each value
  the shortest decimal that reads back as the stored float32 (what `ncdump` prints). `--display` returns
  `stored * scale + offset` in the MT's units (`valuesIn: "display"`). The cell's chunks are located in the file's
  chunk index and fetched as exact byte ranges and inflated in `SERIES_READ_THREADS` (4) threads
  (`openghm/output/chunks.py`); a Global daily year of one cell, 365 chunks of 580 x 1440 cells, takes 1.6 s
  instead of 5.8 s. A layout it does not handle (a filter other than deflate) is read through h5py as before.

Every answer also has `format`, `variable`, `resolution`, `source`, `period` (`first`, `last`, `steps`) and
`read` (`cells` decoded, `limit`). Without `--json` the commands print a few lines for a person.

**Colours are ours.** The MT names a ramp and a range (`DarkBlue(0:20)`), but the ramps' definitions live in UNH's private
EarthAtlas code. `openghm.output.image.RAMPS` is our approximation, in one place, of the six families the MTs use: `DarkBlue`,
`DarkRed`, `DarkGreen` (light to dark), `Rainbow` (violet to red), `RainbowBR` (blue to red) and `RainbowRB` (its reverse). A name
not in the table is drawn with `Rainbow` and reported as `rampUsed`. A `Log` legend takes the base-10 logarithm of the value and
the range, and a value of zero or less is transparent.

#### Limits

Checked from the files' headers before any data is read; all in `openghm/output/limits.py`, with their basis:

| Limit | Value | Why |
|---|---|---|
| Cells decoded per call (`MAX_CELLS_READ`) | 400 million | Chunks are one time step over the whole grid and are read whole, however small the area: the cost is steps x cells per chunk touched, not the cells kept. Measured on an Anvil login node (2026-10-09): a 365-day pixel series of a Wyoming daily file on scratch, 57.9 million cells, 3.2 s (about 18 million cells/s); over HTTPS from Anvil S3, 31 days of one pixel, 4.9 million cells, 0.36 s (about 14 million/s). 400 million is about 22 s from scratch and 30 s over HTTPS. A Global pixel series for a year (305 million) fits; a whole-globe year (2.7 billion) does not |
| An `nc` file, uncompressed (`MAX_NC_BYTES`) | 1 GiB | steps x rows x cols x 4 bytes, known before the first read |
| A map's size (`MAX_IMAGE_SIDE`, `MAX_IMAGE_PIXELS`) | 4096 per side, 8 million pixels | an RGBA PNG is built in memory |
| HTTP range reads (`BLOCK_SIZE`, `CACHE_BLOCKS`) | 1 MiB blocks, 32 kept | **not measured yet**; tune against Anvil S3 |

The numbers are knobs: the orchestrator measures on Anvil (Global in particular) and adjusts them.

Exit codes: `0` done; `1` failed (the extra is not installed, a file cannot be read, the network failed); `2` refused (the
request is wrong, or over a limit; the message says what to ask for instead); `3` there is no output at the source (not written
yet, purged, never published). The gateway maps them to HTTP errors.

### Point sampling (`openghm sample`)

A finished run's series at chosen points, with each point snapped to the river network (ADR 0060). It is UNH's
`networkTools` (`wbm_site_data`) run **after** the run, in the **tools-lite image** (always the latest WBM utilities;
the image is found as for `openghm network`: `--sif`, else `sif` in the config), on the run's `wbm_output/`, bound
read-only; the run's own image and code version are not used; a short job, never a login node (rule 7).

```sh
openghm sample <output_base>/<sim id> --id dams --var runoff_d --start 2000-01-01 --end 2000-12-31 \
    --snap-km 20 --point 369,-107.213542,44.568126 --point 371,-106.781869,44.513870
openghm sample <work dir> --id dams --var discharge_d --start 2000-01-01 --end 2009-12-31 \
    --points-file dams.csv --id-col ID --x-col Lon --y-col Lat --json
openghm sample <work dir> --id dams --var runoff_d --start 2000-01-01 --end 2000-12-31 --point a,-107,44.5 --dry-run
```

`--var` is the variable and resolution **as the run's MT has them without the run's name**: `runoff_d`, `runoff_m`,
`discharge_d`. With the name (`Wyoming_tracking_Post_runoff_d`) networkTools stops with `Error in get_datasetID`, so
the command refuses it and says which to use. `--snap-km 0` (the default) takes the nearest cell; above 0 each
point moves to the river cell networkTools finds within that distance. At most 200 points (`SAMPLE_MAX_POINTS`),
ids unique and free of commas, tabs and quotes. `--dry-run` prints the init and the container command and
writes nothing.

It writes `<work dir>/tools/point_sampling/<id>/`:

| File | Holds |
|---|---|
| `request.json`, `input_points.csv`, `networktools.init`, `networktools.log` | what was asked, what was sent (only the points inside the run's grid), what ran, what it said |
| `series.csv` | `date,<point id>,...`, comma separated, the values as networkTools wrote them (rounded as the MT says) |
| `points.csv` | `id,lon,lat,status,snap_lon,snap_lat,snap_km`; `status` is `ok`, `outside` (not inside the grid, or not on the model's river network, where networkTools drops it without a word) or `no_data` |
| `result.json` | written **last**, atomically: `ok`, `request` (`id`, `var`, `start`, `end`, `snap_km`, `points`), `points` (as `points.csv`, numbers or `null`), `counts` (`asked`, `ok`, `outside`, `no_data`), `series_file`, `seconds`, `problems` (plain words), `tail` (last 40 log lines), `exit_code` (networkTools' or `null`), `container` (`image` path, `image_size`, `image_mtime`, `image_sha256` (the manifest's, only for the cached copy of a catalogued version, else `null`), `networkTools` (its `THIS_VERSION`, or `null`)) |

`snap_km` is computed here, as the haversine distance from the point asked for to `Snap_Lon`/`Snap_Lat`; networkTools'
own `Snap_Dist`, `Lon` and `Lat` are not read, because they shift one row against `Site_ID` once a point is dropped.
`ok` is true when networkTools exited 0, the series has at least one point and, for a daily variable, every
requested day. Whether a point lies inside the grid and whether the period lies inside the run's are read from the
run's own files and need the `output` extra; without it those two checks are skipped and `problems` says so. The
image embeds the model, `lib_dir`, utilities and the Inline cache, so the container has two binds only: `wbm_output` read-only and the sampling folder at `/work`.

Exit codes: `0` done; `1` it ran (or could not) and failed, `result.json` says why; `2` the request was refused before
anything ran (bad arguments, a variable not in the run's MT, dates outside its period, over 200 points, repeated ids,
an `--id` already used without `--force`); `3` the run's output or `simulation.json` is not there, or the tools-lite image file is not (`openghm sif pull wbm-tools-lite`).

### Simulations (`openghm sim`)

`sim run` and `sim submit` share the same snapshot mechanism (point at a folder with
`metadata.json`, e.g. one from `snapshot fetch`; the snapshot is bound read-only,
and per-sim `wbm_output`/`WBM_run_state` + a `simulation.json` sidecar are written
under `output_base/<id>/`). The model image is the one the snapshot pins
(`uses.container`), found at `<sif_dir>/<image>/<version>/<filename>`; if it is not
there the command stops and names `openghm snapshot fetch <id>` and
`openghm sif pull <image>:<version>`. `--sif PATH` overrides it. The input data is
the model inputs the snapshot links (`uses.modelInputs`), each found at
`<model_input_dir>/<id>`. A run sees them as one tree: `sim` stages `output_base/<id>/data`, absolute
symbolic links into the caches (a directory is one link when only one input has anything under it,
otherwise its files are linked; an input's root-level `metadata.json`, `SHA256SUMS` and readme are
left out), binds it read-only at `/wbm/data` and its `data_init/` at `/wbm/data_init` (an empty one
if no input has it), and binds the cache directory read-only at its own path so the links resolve.
A path two inputs both hold needs the same `SHA256SUMS` hash in both (the first input in the list
is linked); otherwise the run is refused, naming the path and both ids. Before the job runs, every
`/wbm/data/...` and `/wbm/data_init/...` path the run's init names (after `--changes`, without a
`:<band>` suffix) must be in the tree, and each `File_Path` entry of a `.init` it names must match a
file (`_YEAR_`, `_MONTH_`, `_DAY_` match anything); what is missing is listed. If a cache is not
there the command stops and names `openghm snapshot fetch <id>` and
`openghm model-input fetch <model-input-id>`; a `--dry-run` prints the plan without them (and so
without the checks). `simulation.json` records `model_inputs` and `model_input_paths`, lists in
the snapshot's order. `sim run --model-input <id>` (repeat it, order kept) replaces the snapshot's
`uses.modelInputs` for that run (ADR 0046): each id (64 lowercase hex digits, none twice) is looked up
at `<model_input_dir>/<id>` and everything above applies to the given list, including the spool key
and what `simulation.json` records; `snapshot publish` then needs the new metadata to link the same ids.

A run with no snapshot, `sim run --code wbm/<version> --id ID --model-input ID [--model-input ID ...]
--cores N --walltime T --changes FILE` (ADR 0050), takes everything a snapshot gave from elsewhere: the
code is the tree `openghm code fetch wbm/<version>` put in `<code_dir>/wbm/<version>` (not fetched on demand:
the command stops and names the fetch), mounted read-only as `/wbm/model`, `/wbm/utilities` and
`/wbm/gdal_test_files`; the image is the `container` that `wbm-code/manifest.json` pins for the version
(read from the bucket, `s3_base_url`; the command stops with `no container pinned for wbm/<version>; run
openghm code set-container` when there is none, and refuses a version that is not listed or is
`withdrawn`), found in `sif_dir` as for a snapshot (`--sif PATH` overrides it); the model inputs,
cores and walltime are the command line's (all required: there is no metadata to fall back on); and the
changes file must have `"base": "empty"`, so the run's `wbm_init/` holds only the init it generates,
named `<id>.init`. `PATH` and `--code` exclude each other, and an empty-base changes file without
`--code` is refused. `--spool`, `--dry-run`, `--json`, the run-state directories, post-processing and the
walltime lease work as for a snapshot run. The spool variant hashes the version's manifest `treeHash`
where a snapshot run hashes its `SHA256SUMS` lines, and the pinned image digest as before.
`simulation.json` records `"code": {"name", "version", "treeHash"}` in place of `snapshot` and
`snapshot_path`; `snapshot publish` publishes such a run without a base (below).

### Changes file (`--changes`)

`sim run`, `sim submit` and `spool variant` take `--changes PATH`, a JSON file of edits to the
snapshot's init (ADR 0038). It names init key paths, names joined by dots, one per nested block
(`MT_Code_Name.Run_End`):

```json
{
  "code_version": "23.9.0",
  "set": {
    "MT_Code_Name.Run_End": "2005-12-31",
    "Output_vars": "runoff discharge",
    "PostProcessing.Run": 1,
    "wbmParam": { "alpha": 3 }
  },
  "unset": ["Irrigation.irrAreaGrwth"]
}
```

- `code_version` (required) must equal the snapshot's `uses.modelCode.version` (the version of `--code`
  for a run on a code version). A snapshot with no `uses.modelCode.version` refuses any changes file.
  `base`, `forks`, `set` and `unset` are optional; any other top-level field is an error.
- `base` is `"snapshot"` (the default when absent: the edits apply to the snapshot's init) or `"empty"`
  (ADR 0050: they apply to `{}`, so the file builds the run's whole init, each block created from its key
  path in the order written, in the layout described below; `unset` is refused there, since there is
  nothing to remove). `"empty"` is only for `sim run --code`, which requires it.
- `set` maps a key path to a string, a number, or an object, which is written as a block. A missing
  key, and any block on the way to it, is created. Setting a key that exists replaces its value (an
  object replaces the whole block). `null`, `true`/`false` and arrays are errors.
- `unset` lists key paths to remove; a key that is not there is left alone.
- The run applies `unset` first, then `set` in the order written.
- `forks` is a list of copies of data `.init` files, made before `unset` and `set` (see **Forks** below).

**The editor** (`openghm/wbm_init.py`) reads the init as WBM's `read_init` does (a Perl hash:
comments, single and double quotes, barewords, `=> ,` as `''`, doubled and trailing commas) and edits
the text in place: every byte it does not change stays as it was, and a new key is added at the end of
its block with the indentation of the block's last entry. Values are written by fixed rules:

- a string is a single-quoted literal with `\` and `'` escaped;
- a number is written with a leading digit (`0.5`, never `.5`);
- an object is a block, one entry per line;
- flat top-level `Spinup_Start`, `Spinup_End`, `Spinup_Loops` and `spinup_state_ID` (both WBM
  versions stop on them) are first turned into one `Spinup` block, where the first of them was.

A key path whose parent is a non-empty string is an error (`Routing.velocity` when `Routing =>
'LRR'`: write the whole `Routing` block as an object), and one whose parent is a block file (a path
with a `/`) is an error too: block files are not edited. An empty parent (`Irrigation => ''`) becomes
the block. `Output_dir` and `spool_dir` are always set to the run's own after the changes, so a changes
file cannot move them.

**Checks.** Before anything is staged, a changes file is refused, naming the key, for: a malformed key
path; a `code_version` that is not the run's code version; an `unset` with `base: "empty"`; a non-ASCII character in a key or a string value;
a value that is not a string, a number or an object; a key fatal for WBM, on both versions
(`FreeWaterEvap`, `MT_relHumidity`, a top-level `spinup_*`) and on 22.1.1 (`Spinup.Save_Vars`, `PET`
as a block, a `Time_Series` with `[`). Whether a value suits the model is not checked. Three checks run
on the edited init, only when the changes touch their keys: a changed `MT_Code_Name.Run_Start` must
start on the first day of an output file; a changed `Run_Start` or `Run_End` must suit a multi-year
`PostProcessing` aggregation; and `PostProcessing.Run` needs an init that has a `PostProcessing` block
with a `Run` key.

**Forks** (ADR 0039). A data `.init` belongs to the published model input and is shared, so an edit to
one is a copy. Each fork is `{"from", "to", "set"}`:

```json
{
  "code_version": "23.9.0",
  "forks": [
    { "from": "/wbm/data_init/climate/merra2_prectotcorr_d.init",
      "to":   "/wbm/wbm_init/datasets/merra2_prectotcorr_d__3fa91c20.init",
      "set":  { "Var_Scale": 1.1 } }
  ],
  "set": { "MT_Precip.Primary": "/wbm/wbm_init/datasets/merra2_prectotcorr_d__3fa91c20.init" }
}
```

- `from` is an `.init` under `/wbm/data/` or `/wbm/data_init/`, read from the run's tree of model inputs
  (`/wbm/data/data_init/x` and `/wbm/data_init/x` are one file; the first linked input that has it). `to` is an `.init` under
  `/wbm/wbm_init/`, written into the run's own `wbm_init/` with the run init, so it is there when the
  spool variant is computed and is uploaded by `snapshot publish`. `set` maps top-level descriptor keys
  (`Var_Scale`, `Var_Offset`, `Units`, any plain name but `Code_Name`) to a string or a number.
- The fork does not repoint the run init: the ordinary `set` of the same file does, as above. The
  caller names `to` (the gateway uses `<original name>__<8 hex of a hash of the edit>.init`), and a
  different content needs a different name: the spool variant hashes every `.init` the run init names.
- The copy's `Code_Name` is `to`'s file name without `.init`, which WBM 23.9.0 requires; the whole
  text is rewritten to ASCII, since 23.9.0 aborts on a non-ASCII byte: Unicode NFKD with the accents
  dropped (`o` for `ö`), then a short table for what does not decompose (the dashes to `-`, curly quotes
  to `'` and `"`, `…` to `...`, `°` to `deg`, `µ` to `u`, `×` to `x`, `±` to `+/-`, `ß`, `æ`, `œ`, `ø`,
  `đ`, `ł`). A character with no spelling is refused, naming it and its line; nothing is written as `?`.
  With an empty `set` that repairs a descriptor 23.9.0 refuses for its `Code_Name` or a non-ASCII byte.
- A fork is refused, before anything is staged, for: a `from` that is not an `.init` under its roots, or
  a `to` that is not one under `/wbm/wbm_init/` (paths normalised, no `..`), or whose file name has
  anything but letters, digits, `.`, `_` and `-`; a `set` key that is not a plain name or is `Code_Name`,
  a value that is not a string or a number, or a non-ASCII string; two forks with one `to`; a `from` that
  is in no linked model input, is not UTF-8 or has no `Code_Name` (a block file is not a descriptor); and
  a `to` that is the run init or already a file of the snapshot's `wbm_init/`. A run that has forks
  needs the model inputs in their cache, so a `--dry-run` of it needs them too.

The applied file is recorded as `changes` in the run's `simulation.json` (absent when there was none).
The seven per-key options this replaces (`--run-start`, `--run-end`, `--output-vars`, `--spinup-start`,
`--spinup-end`, `--spinup-loops`, `--post-processing`) are removed.

**Spool** (`--spool`), what WBM reads in place of rebuilding a forcing day:

- `cache` (the default): the run's own `output_base/<id>/spool`, read-write, shared
  with other runs through a cache at `spool_cache`. One cache directory holds one
  **variant**, `<spool_cache>/<input set id>/<network>/<variant>/` (the input set id is the sha256 of the linked
  ids, sorted and joined by newlines, `openghm.spool.input_set_id`), laid out as
  WBM lays out `<spool>/<network>/`. The variant is the first 16 hex characters of a
  sha256 over the image digest the snapshot pins, the `SHA256SUMS` lines of its
  `model/`, `utilities/` and `lib_dir/` (where present), the network file's sha256 (from the first linked
  model input's `SHA256SUMS` that has it) and the run's final init as `perl` in the image evaluates it, minus
  what only names or times the run (`ID`, `Comment`, `Project`, `Output_vars`,
  `Output_dir`, `PostProcessing`, `spool_dir`, `MT_Code_Name.{MT_ID,Run_Start,Run_End,File_Size}`,
  the spinup) and WBM's coefficients (`wbmParam`), which are used on what a day's file gives and never in
  making it (`STRIPPED_KEYS` in `openghm/spool.py`). `PUBLISHED_IDS` there keeps the published spools under the
  ids they were published as. A different image, model code,
  network file, dataset, patch value or projection is a different variant, a different
  period, spinup, variable list, coefficient, ID or output directory is not. `openghm spool variant
  <snapshot>` prints it and its inputs; `openghm spool has <snapshot>` tells whether the cache
  already holds the days that run would read (`cached`, `partial`, `none`; `unlisted` when nothing is published and an earlier run left some days; `unknown` when S3 does not answer).
  Before WBM starts the run **fills** the cache from the bucket's
  `spools/<input set id>/<network>/<variant>/` (anonymous HTTPS, only the days from
  the spinup start to the year after the run end that the cache lacks; an empty
  prefix or an unreachable bucket is not an error, WBM builds what is missing) and
  **links** the cached days of those years into its own spool as symlinks, with the
  variant directory bound read-only at `/wbm/spool/.cache` (a nested bind under
  `/wbm/spool`; `output_base/<id>/spool-cache` is the symlink it is bound from,
  pointed at the variant once the init is evaluated). WBM reads a linked day and builds
  the others as regular files in its own spool. After WBM exits 0 each regular
  `.dat`/`.dat.hdr` pair under a dataset directory moves into the variant directory
  (`.hdr` first, by hard link, never overwriting: two runs that built the same day
  both finish and the cache keeps one copy); `Cell_Table.dat`, the reservoir tifs and
  other network-level files are per run and stay. A run that exits non-zero harvests
  nothing. `simulation.json` records `spool_variant`, `spool_cache` and `spool`
  (`downloaded`, `linked`, `failed`, `fill_error`, `dangling`, `harvested`,
  `already_present`, in days; `prune`, below) and the `spool_plan` that `sim submit`'s job script reads: it runs
  `openghm spool prepare <sim dir>` before WBM and `openghm spool harvest <sim dir>`
  after, on the compute node. The cache is not uploaded anywhere.

  **The cache has a cap.** Scratch allows a fixed number of files, so `spool prepare`
  first runs `openghm spool prune`: it reads the `scratch` row of `myquota` (Files and
  Limit, `59.6K` or `1.0M` with K, M, G as powers of 1000) and, when files used are at
  least `spool_prune_high` of the limit (default `0.80`), deletes whole **units** until
  the projected use is at most `spool_prune_low` (default `0.50`; the two must satisfy
  `low < high`). Without `myquota`, or with a row it cannot read, nothing is deleted and
  the run says so; a prune that fails never fails the run, and `simulation.json` records
  its result as `spool.prune`. A unit is one variant's year (every dataset's `YYYY-…`
  files, `.dat` and `.hdr`) or its `clim` unit (`0000-…` names and the undated
  climate-bias and `_MinMax` files). Each variant directory keeps an index of its units,
  `.units/<YYYY|clim>.json` (`files`, `bytes`, `last_used`, `on_s3`: S3 holds every file
  of it), which `prepare` and `harvest` maintain so that pruning lists file names but
  does not `stat` them; a unit with no readable index (a cache from before the index, a
  year only a failed fill left) is counted when pruning first sees it. A run holds the units it links through a lease,
  `<spool_cache>/.leases/<sim id>.json`, written by `prepare` before it links and removed
  by `harvest`; it expires at the run's walltime (`simulation.json`'s, which `sim run --walltime` sets; else 97 hours,
  which covers a run that failed and so never harvested), and an expired lease is ignored
  and removed. Pruning skips every unit an unexpired lease names, and takes the others
  oldest last use first (by day; among units last used the same day, one S3 holds before
  one only this cache holds), re-reading the leases before each deletion. A unit goes
  index first, then its `.dat` files, then its `.hdr` files. After linking, `prepare`
  removes a link whose target is gone (counted as `spool.dangling`), so WBM builds that
  day itself. `spool prune --dry-run` prints the same plan and deletes nothing; `--high`
  and `--low` override the config for one call. `spool prune --all` ignores the quota and
  the thresholds and deletes every unit no unexpired lease holds (even without
  `myquota`; its `--json` is the same result plus `"all": true`, and `skipped_leased`
  then counts every leased unit). `spool status [--json]` deletes nothing: it prints
  `quota` (`files_used`, `files_limit`, `bytes_used`, `bytes_limit`, from the Files
  and Size columns of the `scratch` row, sizes in decimal units; `null` with
  `quota_error` where `myquota` is missing or unreadable), `high`, `low`, `cache_root`,
  one entry per variant (`units`, `files`, `bytes`, `last_used`, `on_s3_units`,
  `leased_units`, newest last use first), the unexpired `leases` and `totals`, reading
  the unit indexes as pruning does.
- `fresh`: an empty `output_base/<id>/spool`; nothing is shared (to check a cached
  spool against a built one).

`simulation.json` records `spool_mode` and `spool_dir`.

What the spool saves, measured on Anvil on 2026-10-04 with WBM's own per-day
timing (`-bd`, `-bm`), each run twice on one node, into an empty spool and then
reusing it, every run exiting 0. A day whose forcing is not yet spooled costs the
warp and the write; a spooled day reads `.dat` files instead.

- Global v1 (job 21040894, 26 cores, `-t 8`; a 10-day spinup that WBM ran as all of
  January, then 10 run days): 52.7 s per spinup day building the spool, 39.8 s
  reusing it, so about 13 s of a 53 s day; the step that gains is "Irrigation
  Processing # 1" (461 s against 120 s over the 41 days), not "Read climate data"
  (59 s against 9 s). Run days, which write output, took 52.8 and 53.4 s with the
  spool in place either way. An earlier January run (job 21036757) saved 414 s over
  31 days, the same 13 s a day. A fresh 10-year run builds each of its 3653
  distinct dates once (the spinup's two loops and the run share 2000 to 2004), so
  a prebuilt spool would save roughly 13 hours of the 4 d 15 h run, about 12%; an
  estimate, not a measurement.
- v2 tutorial (job 21040893, 1 core, the published two years after a one-year
  spinup, 1097 days): 1762 s building the spool, 1084 s reusing it (1.6 s and
  1.0 s a day).

Building the spool ahead with forks (`build_spool.pl -f`; v1 writes a
`build_spool_batch.pl` for its run into the output directory, v2's `wbm.pl
-bldSpool` starts it alongside the run) could save no more than that, and the
toolkit does neither.

**A run that ends at once has not run.** WBM resumes from
`WBM_run_state/<run id>.dat` when it exists. The published snapshots carry the
state saved at the end of their run, so running in a snapshot folder that has it
ends in seconds: the v2 tutorial with its published state stopped after 5 s with
"Destination dataset is up to date! Nothing to do..." and wrote no `.nc`
(job 21043201). A simulation id that has not run before has an empty
`WBM_run_state`, so it computes; rerunning an id continues its run (next). The same directory also holds the state at the
end of the spinup (`<run id>.spinup.dat`), which could skip a spinup that has not
changed; the toolkit does not use it.

They differ only in **where** the model runs:

- **`sim run`** executes the container in the **foreground on this machine** — no
  SLURM. Best for small domains and testing; a big domain can take hours.
  Inside a SLURM allocation (a gateway job runs it that way) it reads
  `SLURM_CPUS_PER_TASK`; elsewhere WBM keeps its own thread default.
  `--walltime TIME` tells it how long it may last, in SLURM's forms (`MM:SS`,
  `HH:MM:SS`, `D-HH`, `D-HH:MM:SS`; a bad value stops with an `openghm:` message and
  exit 2). It is recorded as `walltime` in `simulation.json`, and the run's spool
  lease expires that long after it starts: pass the walltime the enclosing SLURM job
  asked for, or a prune can delete units the run has linked. Without it the
  metadata's `recommendedCompute.walltime` is used (plus `postProcessingWalltime` when the run
  post-processes, see below). After the container exits, a
  failed write to `simulation.json` (the exit code, the harvest result) is a warning
  on stderr and the command still exits with the container's exit code, so a
  finished run is never reported as refused.
- **`sim submit`** generates an `sbatch` script and submits it. Run `submit` and the
  management commands (`status`/`logs`/`cancel`, which call `sacct`/`scancel`) on a
  SLURM login node. `list` just reads the local sidecars.

**Rerunning a simulation.** `sim run --id X` on the work directory of an id that has run
(a job SLURM stopped at its time limit, rerun with the identical command) continues the run:
WBM reads `WBM_run_state/<run id>.dat`, saved at each 31 December and at the end of the run, and
resumes the day after. `<run id>` is the init's `ID`, not the simulation id. The end-of-spinup
state (`<run id>.spinup.*`) is not read by a resume and does not count below. Around WBM, `sim run`:

- **reads the state** from the files' times. WBM saves `<run id>.dat` first and
  `<run id>.yr_data.json` last, so the state is `resumable` when both exist and no `.dat` file of
  the run is newer than the `.json`; `inconsistent` when `<run id>.dat` exists and that does not
  hold (a job was stopped while WBM was saving); `none` without `<run id>.dat`.
  `saved_at` is the `.json`'s time.
- **refuses an inconsistent state** before WBM starts: it says so on stderr and exits 64, and
  nothing is deleted or run.
- **deletes the output WBM will write again**, when `wbm_output/<id>/` exists: every `*.nc` under
  it newer than `<run id>.dat` (WBM writes a year's files before that year's state save, so these
  are the year a cut interrupted, possibly half-written), or every `*.nc` when there is no state.
  `cell_area/` is kept. One line on stderr says how many files.
- **checks that WBM reached the end** after it exits 0: the last per-day line of
  `wbm_output/<id>/<run id>.log` (which WBM appends to across reruns) must be a `File ...
  (<date>)` line dated the init's `Run_End`, as a changes file may have set it. Otherwise it says `WBM stopped on
  <date>, before the run's end <Run_End>` (or that the log has no day line), does not
  post-process, and exits 65. This also catches WBM's "Nothing to do" exit 0.

`sim submit` does none of this; the job it writes runs WBM itself.

`openghm sim state WORK_DIR [--json]` reports the state of a work directory without changing
anything. WORK_DIR is `<output_base>/<id>`; `simulation.json` names the init and its `ID`. With
`--json` it prints one object, `{"state": "none"|"resumable"|"inconsistent", "saved_at":
"<ISO-8601 UTC>"|null, "wbm_id": "<run id>"|null}` (`saved_at` only when resumable; `wbm_id` is
`null` for an init with no `ID`, whose state is `none`); without it, one line. It exits 0
whenever it could look, and 2 when the work directory, its `simulation.json` or its init cannot
be read.

`sim run` exit codes: `0` finished (and post-processed, when asked); WBM's own code when it is
not 0 (a signal is negative; the message names it); `1` post-processing failed; `2` refused before
anything was staged (bad options, missing image or input); `64` the run state is inconsistent;
`65` WBM exited 0 before the run's last day. `simulation.json` records WBM's code in `exit_code`,
or 64 or 65 for those two; a refusal with `2` happens before the file is written.

**Post-processing.** An init whose `PostProcessing` block has `Run => 1` asks WBM for
climatology, multi-year means and spatial aggregates (`PostProcessing.pl`). WBM starts that
script detached, and a container does not outlive `wbm.pl`: the image is unmounted under the
script, every call fails, and the run would still look successful (Anvil job 21163850: an empty
`climatology/`). So both commands stage such a run with `Run => 0` (only the value in that block;
`Run_Start` and `Run_End` are never touched), and after WBM exits 0 they run
`PostProcessing.pl` themselves, in the foreground and in the same container and mounts as WBM,
its output in `wbm_output/<id>/PostProcessing.log`. The script is CPU-bound and forks once per
variable, `Forks` at a time (WBM's default is 8: on Global's 51 variables that left a 32-core job
mostly idle), so such a run also has the block's `Forks` set to the cores it holds (`sim submit`: the
sbatch's `--cpus-per-task`; `sim run`: `SLURM_CPUS_PER_TASK`, and `Forks` stays as the init has it when
that is unset), inserted when the block has none, and put back or removed again with `Run`. The step passes when the script exits 0,
prints "All Done!", has no `Can't exec` line in its log, and left the files it was asked for
(the script ignores the exit status of its own `system()` calls, so "All Done!" alone proves
nothing): per variable in its `@param` list, the `_dc`, `_mc` and `_yc` files in `climatology/`
that its `$climatology`, `$monthly` and `$TA_depth` call for, and a `spatial_agg/` that is not
empty when `$spatial_agg` is 1. Whatever happened, even after a failed WBM, the requested `Run`
value is put back in `wbm_init/<init>` and in WBM's own dump `wbm_output/<id>/init_files/<init>`,
so what is published and what a rerun reads say what was asked. The result is the
`post_processing` key of `simulation.json` (`requested`, `run_value`, `forks_value` (the init's own
`Forks` literal, `null` when it had none), `forks` (the value used, `null` when unchanged), `argv`, then `exit_code`,
`seconds`, `log`, `tail` (the last 40 lines), `all_done`, `expected`, `found`, `cant_exec`,
`problems`, `ok`; `exit_code` and `ok` are `null` when WBM failed and the step did not run).
A failed step makes `sim run` exit 1 and fails the `sim submit` job. In the job script the step
is `openghm sim post-process <sim dir> --wbm-exit-code "$rc"`, which exits with WBM's own code
when that is not 0. A run that is killed by its walltime never gets there, so its init keeps
`Run => 0` and the `Forks` it ran with, which is what ran. Polygon aggregation calls `nc_aggr_read.pl`, which is not in any
snapshot's `utilities/`, so a run that asks for it fails the check.

A run that post-processes asks for more time than WBM alone: the default walltime (`sim submit`'s
`--time`; `sim run`'s recorded `walltime`, which sets the spool lease) is the metadata's
`recommendedCompute.walltime` plus its `recommendedCompute.postProcessingWalltime`, the time the
step took on the reference period (absent means it was not measured). When the run post-processes
and the field is absent, the command warns on stderr and uses the walltime alone. A `--walltime` is
used as written, with or without post-processing.

A changes file that sets `PostProcessing.Run` to `0` or `1` (see [Changes file](#changes-file---changes))
makes the run ask for the daily, monthly and yearly climatologies (`1`), or turns them off (`0`),
whatever the snapshot's init says. It is an error (exit 2) on an init with no `PostProcessing`
block, or none with a `Run` key in it; a changes file that does not set `PostProcessing.Run` leaves
the init's own value as it is.

**WBM threads.** Both pass `wbm.pl` `-t N` (`wbm_threads` in `sim.py`): one thread
per core the run holds, at most 8, which is all `wbm.pl` accepts. `submit` knows the
cores because it writes `--cpus-per-task` itself (`--cores`, else
`simulation.recommendedCompute.cores`); `run` reads `SLURM_CPUS_PER_TASK`, and
passes no `-t` when that is unset or not a positive integer, so a laptop run keeps
WBM's default of 4. The count used is recorded as `wbm_threads` in `simulation.json`
(`null` for no `-t`). Measured on one Anvil node, both runs of each pair exiting 0
with the same number of output files: the Global v1 snapshot, January 2000 after a
one-month spinup, took 3887 s at `-t 8` and 4659 s at `-t 1` (job 21026529, 26
cores held for its 34 to 35 GiB peak), 17% less time and 17% less allocation
charge; the v2 CONUS tutorial took 858 s at `-t 8` and 849 s at `-t 1` (job
21026015, 0.98 CPUs either way), so threads do nothing for it and it recommends 1
core. A longer Global run (job 21528168, 26 cores, `-t 8`, a one-year spinup and
the run year 2000, 16 h 5 min, exit 0), sampled once a second from the job's
cgroup, used 2.2 CPUs on average (2.21 by `getrusage`), 5.0 at the 99th percentile
and 5.4 at most, never the 8 that `-t 8` allows: one thread was runnable in 77% of
the samples and eight in 15%. The spinup averaged about 2.15 CPUs and the run year
about 2.3. The full 10-year run with its two 5-year spinup loops is not measured;
the past full run (job 17037959, default 4 threads) averaged about 1.7 CPUs.

Full contract: [`../dev/openghm_cli_design.md`](../dev/openghm_cli_design.md),
[`../dev/openghm_jobrun_params.md`](../dev/openghm_jobrun_params.md).

```sh
openghm snapshot fetch <id> --dest /path/to/snap && cd /path/to/snap   # or any folder with metadata.json

# Local, foreground (no SLURM):
openghm sim run --id smoke                  # runs here; records exit_code in simulation.json
openghm sim run --id smoke --walltime 22:30:00   # the spool lease lasts 22 h 30 min (inside a 22:30:00 job)
openghm sim run --id smoke --changes changes.json   # the init edited by a changes file (see above)

# On a SLURM cluster:
openghm sim submit --id run-001             # sbatch the job; records the job id
openghm sim list                            # every run under output_base
openghm sim status run-001                  # sacct → State / ExitCode / Elapsed
openghm sim logs run-001 --follow           # tail slurm-<job>.out
openghm sim cancel run-001                  # scancel (prompts unless -y)
openghm sim post-process <output_base>/run-001 --wbm-exit-code 0   # what the job script runs after WBM, when the init asks for post-processing
openghm sim state <output_base>/run-001 --json   # none | resumable (saved_at) | inconsistent: can a rerun continue?
```

## Develop / test

```sh
python -m venv .venv && . .venv/bin/activate
pip install -e ".[output,dev]"   # without `output`, tests/test_output.py is skipped
pytest                 # parity goldens + dry-run contract + wizard + public API + output
python -m build        # wheel + sdist (pip install build)
```

`tests/test_goldens.py` asserts the builders reproduce, byte-for-byte, the `--json
--dry-run` output the original (verified) Node CLI emitted for the same inputs —
captured in `tests/goldens/`.

## Architecture

`src/openghm/` is the **UI-agnostic core** (`config`, `runtime`, `mounts`, `network`,
`spatial`, `temporal`, `build`, `run`) returning plain dataclasses; `src/openghm/cli/`
is the Click CLI + Rich rendering + questionary wizard. A future GUI imports the core
directly.

## Deploy & verify on Anvil

Anvil's system Python is too old (3.6). Use the Spack module + a venv:

```sh
ssh openghm
source ~/etc/bashrc && module load python/3.9.5
python -m venv /home/x-openghm/apps/openghm/venv
/home/x-openghm/apps/openghm/venv/bin/pip install <wheel>   # later: openghm (PyPI)
# from a checkout instead of a wheel: see Install (needs pip >= 21.3 or --use-feature=in-tree-build)
```

A wrapper on `PATH` keeps callers from needing `module load`:

```sh
# /home/x-openghm/apps/openghm/bin/openghm
#!/bin/bash
source ~/etc/bashrc
module load python/3.9.5
exec /home/x-openghm/apps/openghm/venv/bin/openghm "$@"
```
