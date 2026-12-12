# ADR 0051 — WBM 26.10.0 has a `lib_dir/`, and a published code tree has no links

| | |
|---|---|
| **Status** | accepted (2026-11-27) |
| **Date** | 2026-11-26 |
| **Affects** | `openghm.code` (tree hash), `code publish`, `code fetch`, `sim run` / `sim submit`, `spool`, `snapshot publish`; [ADR 0032](0032-wbm-code-is-published-and-pinned-by-tree-hash.md) (tree hash recipe, tree layout), [ADR 0050](0050-a-draft-can-start-from-a-wbm-code-version.md) (`gdal_test_files/`, the spool flag); [`../reference/s3-layout.md`](../reference/s3-layout.md), [`../reference/snapshot-layout.md`](../reference/snapshot-layout.md), `schemas/snapshot-spec/layout/1.0.0.json` |

## Context

UNH's WBM 26.10.0 (`WBM_VERSION` in `model/wbm.pl`; tree wbm_storage_v3.0.0, checked 2026-11-26) differs
from 22.1.1 and 23.9.0 in the shape of its code, not only in its behaviour:

- A new `lib_dir/` holds RIMS.pm, RIMS::WBM and RIMS::DataSet. Three files in `model/` (RIMS.pm and RIMS/WBM.pm and
  RIMS/DataSet.pm under it) are absolute symlinks into `/wbm/lib_dir`. `wbm.pl` adds `lib_dir`
  (from `WBM.conf`) to `@INC` itself, but the utilities and the generated `PostProcessing.pl` rely on
  PERL5LIB holding only /wbm/model finding the modules through those links.
- `model/WBM.conf` defaults `spool_dir` to `/wbm/WBM_spool/` (it was `/wbm/spool/`).
- There is no `model/_Inline` and no `gdal_test_files/`. `GDAL_test` in the RIMS::WBM module returns 0 when
  the directory does not exist (`return 0 unless $test_dir && -e $test_dir`), so the folder is not needed.
- Two strays are in the archive: `model/.r` and WBM_orig.pm under `model/RIMS`, and `.DS_Store` files.
- Upstream 9fa6d0a turned `model/RIMS/WBM.pm` and `model/RIMS/DataSet.pm` into plain one-line text files holding
  the old symlink target (`/wbm/lib_dir/RIMS/WBM.pm` and so on), not Perl. Staging drops them like the links:
  `wbm.pl` unshifts `lib_dir` onto `@INC` and the image's PERL5LIB is /wbm/lib_dir followed by /wbm/model, so `lib_dir/`
  wins anyway. `code publish` refuses a `.DS_Store` and a `.pm` file that is only one absolute path.
- 9fa6d0a's `RIMS.conf` has no `cloud_file` and no `cloud_host` any more.
- The run-state files changed layout (`$sMoistFrac` was inserted), so state written by 23.9.0 cannot be read
  by 26.10.0.

`openghm code publish` refuses a symlink (ADR 0032: a tree is published as it is), hashes `model/` and
`utilities/` only, and `sim run` mounts `model/`, `utilities/` and `gdal_test_files/` unconditionally. None
of it fits.

## Decision

1. **A code tree has up to three code directories:** `model/` and `utilities/` (required) and `lib_dir/`
   (when the release has one). The tree hash, `SHA256SUMS`, the spool variant and a snapshot's
   `uses.modelCode.treeHash` all cover every one that is present (`code.CODE_DIRS`). The recipe is
   ADR 0032's with `lib_dir` added to the directories it names. **A tree without `lib_dir/` hashes exactly
   as it did**: 22.1.1 is `f210a78b…` and 23.9.0 is `664c291d…`, tested against the `TREEHASH` of the
   backed-up trees.
2. **A published tree holds no symlink.** The v3 links only pointed into `lib_dir/`, so they are dropped
   when the release is staged, and the v3 image puts `/wbm/lib_dir` on the path
   (PERL5LIB is /wbm/lib_dir followed by /wbm/model). The strays `model/.r` and WBM_orig.pm under `model/RIMS` are removed at the
   same step. Staging is a documented manual step: copy `model/`, `utilities/` and `lib_dir/`, delete the
   links and the strays. `code publish` still refuses a symlink; for one that points into `/wbm/lib_dir/` its
   message says to remove it. There is no `--drop-links` option.
3. **`_Inline` is published with the code as before** (ADR 0032). The v3 image builds it, so a release that
   ships none publishes none.
4. **A run mounts what the tree has.** `lib_dir/` at `/wbm/lib_dir` and `gdal_test_files/` at
   `/wbm/gdal_test_files`, both read-only, each only when the folder exists. (A `--dry-run` before
   `code fetch`, with no tree to ask, plans `gdal_test_files` as before and no `lib_dir`.) Because v3 has no
   fixtures, `gdal_test_files/` is now optional in `layout/1.0.0.json`, as `lib_dir/` is; the layout no longer
   catches a snapshot of 22.1.1 or 23.9.0 code that lacks the folder (ADR 0050: the container does not start
   without it), which `sim run` finds out.
5. **The run command always passes `-spoolDir /wbm/spool/`.** Checked in each `wbm.pl`: 22.1.1 line 210,
   23.9.0 line 219 and 26.10.0 line 246 all have `'spoolDir=s'`. The v3 default never matters, and
   `_normalise_init` keeps rewriting an init's own `spool_dir` to the same path.
6. **Every file that is executable in the source is published 0755**, under `model/`, `utilities/` and
   `lib_dir/`. `model/wbm.pl` and `utilities/build_spool.pl` stay required to be 0755 whatever the source
   says. No version is required to hold a file it lacks. This is the one change to ADR 0022's "the source's
   own mode": `code publish` prints each fix.
7. **A snapshot made from a code version** accepts `lib_dir/` lines in the code's `SHA256SUMS` and copies them
   server-side with the rest. Its layout lists `lib_dir/` as optional.
8. **Run state is never resumed across code versions.** Checked: a run's state lives in
   `<work dir>/WBM_run_state/`, and a continuation (ADR 0037) re-runs the same work directory, whose
   `simulation.json` fixes the code; a snapshot publish uploads the state but a new run starts with an empty
   one (`fetch` excludes it). Nothing carries 23.9.0 state into a 26.10.0 run, and nothing was added.
9. **`File_Path` may start with `(a,b):`.** Three v3 glacier inits write
   `'(1e20,1e5):/wbm/data/...'`; the toolkit strips the prefix before it checks `/wbm/data/` and matches the
   files (`view.py` already looked for the path inside the value).
10. **A run binds a per-run writable copy of `model/_Inline` at `/wbm/_Inline` and sets
    the variable PERL_INLINE_DIRECTORY to /wbm/_Inline**, for every code tree that has `model/_Inline` (no version switch; a
    tree without one gets no copy, mount or variable). `wbm.pl` does `use Inline Pdlpp`, and the v3 image's
    perl 5.34 refuses a non-writable directory even to load the prebuilt cache ("Couldn't find an appropriate
    DIRECTORY"), so a v3 run on the read-only `/wbm/model` failed (Anvil, SLURM 22427722, 22427789, 22427863).
    With the copy the run does not recompile and is bit-identical to a run on a writable model. `sim.py`
    stages the copy at `<work dir>/_Inline` with the work directory's other staging (a rerun, ADR 0037,
    stages it again); only the `wbm.pl` exec gets the variable (the init evaluator and `PostProcessing.pl`
    do not use Inline). The publish of a run reads only `wbm_init/`, `wbm_output/<id>/` and `WBM_run_state/`,
    so the copy is never published.
11. **A run whose code tree has `lib_dir/` gets a generated `/wbm/data/DataID_DB.csv`**, unless a model
    input has one. `lib_dir/RIMS/WBM.pm` `make_dataCube` (line 1056) always adds `country_6min` and
    `riverbasinmask_207` to the Polygon_Aggregation IDs and reads their attributes (line 1146) from the Magic
    Table `/wbm/data/DataID_DB.csv`; no model input has one, so every 26.10.0 run died before simulating
    ("Couldn't open /wbm/data/DataID_DB.csv", Anvil SLURM 22437058). With the header and those two rows of
    upstream OpenGHM/WBM commit 9fa6d0a at that path the run completed and wrote its output (SLURM 22437190);
    the mask files the rows name are never opened. `data_id_db.py` holds the text; `sim.py` stages it as a
    generated file in the run's `data/` after the link tree is rebuilt (a rerun, ADR 0037, writes it again).
    A tree without `lib_dir/` gets nothing, so 22.1.1 and 23.9.0 runs are unchanged. The publish of a run
    reads only `wbm_init/`, `wbm_output/<id>/` and `WBM_run_state/`, and the spool variant hashes the init,
    image, code and network, so the file is never published or hashed.

12. **A run binds a writable folder of its own at the code's `pol_key_dir`** when `model/RIMS.conf` sets it
    (uncommented) to a path inside a read-only code mount (`/wbm/model/`, `/wbm/utilities/`, `/wbm/lib_dir/`):
    `<work dir>/polygon_keys`, mounted after them and used by both the WBM run and `PostProcessing.pl`
    (`sim._polygon_keys_bind`). `utilities/spatial_aggregation.pl` creates that folder and writes a key
    (mask) file per polygon set; upstream a52f0b6 (`26.10.0-r1`) sets it to
    `/wbm/utilities/RIMS_polygon_keys/`. A run of a tree that sets it elsewhere or not at all is unchanged.
    The runtime creates the empty mount point `utilities/RIMS_polygon_keys/` in the code cache; the tree
    hash counts files only, so the cached tree still verifies.

## Alternatives considered

| Option | Why it lost |
|---|---|
| Publish the links as symlinks | Rule 3 and ADR 0032: an S3 key is a regular file, and the targets are absolute paths of the image. |
| Replace each link by a copy of its target | The same bytes under two paths, and `lib_dir` is already on `PERL5LIB` and in `WBM.conf`. |
| Hash `lib_dir/` only when asked (like `--with-gdal-test-files`) | `lib_dir` is code a snapshot pins; a snapshot hash that ignored it would pin less than runs. The fixtures are data, so they stay out of the snapshot hash. |
| A `--drop-links` option | It would decide which links are safe to drop. Staging by hand is a few commands, done once per release. |
| Keep mounting `gdal_test_files/` always | A bind of a missing directory fails the container. |

## Consequences

- `code.py`: `CODE_DIRS = ("model", "utilities", "lib_dir")`, `REQUIRED_DIRS`, `LIB_DIR`. `code_publish.py`,
  `spool.py`, `publish.py`, `sim.py`, `fetch.py` (text), `model_input.py` follow. No metadata schema changed,
  so `just codegen` has nothing to regenerate; the layout schema is edited in place (development, rule 1).
- The gateway's own tree hash (`web-gateway/backend/app/services/wbm_code.py`, `CODE_DIRS`) covers `lib_dir/`
  the same way, so a v3 snapshot is not judged a `mismatch`.
- A container image a code version pins is not downloaded by a job: it is pulled into the Anvil cache once
  (`openghm sif pull`) after it is pinned, or the job stops with `image not found`.
- The upstream behaviour changes and bugs (for example `Irrigation.ReturnCoeff` being ignored) are not
  toolkit changes; they were reported to UNH, not recorded here.

## Results (2026-11-27)

- `wbm-code/wbm/26.10.0/` published from upstream 9fa6d0a, staged as item 2 says, with an `_Inline` built by
  the v3 image: tree hash `7d6afd55…`, 25 keys verified anonymously, `current` and `latest` in
  `wbm-code/manifest.json`, pinned to `wbm-v3-lite` 3.0.0 (`sha256:0ba95510…`).
- `wbm-v3-lite` 3.0.0 (`images/wbm-v3-lite/`) reproduces UNH's v3 image bit for bit on a six-month
  Wyoming_tracking run (SLURM 22427142, 22428139) and runs 26.10.0 with a read-only `model/` (item 10).
- Through the local gateway (toolkit `4d5c0bb`), code-basis drafts on 26.10.0 completed: Wyoming 31 days
  (SLURM 22437414), Wyoming 366 days (SLURM 22437494) and Global 31 days on 7 cores (SLURM 22437593). The
  compute estimate's constants hold for 26.10.0 within their headrooms (the numbers are in
  `compute_estimate.py`).
- `wbm-code/wbm/26.10.0-r1/` (2026-12-12) is upstream a52f0b6: the 26.10.0 tree with UNH's fix for a
  Polygon_Aggregation `IDs` that names a data `.init` (`lib_dir/RIMS/WBM.pm` line 1064) and a `RIMS.conf`
  that sets `pol_key_dir` (item 12): tree hash `22cef023…`, pinned to `wbm-v3-lite` 3.0.0. A Wyoming_tracking_Post
  run of one year (SLURM 22667850) post-processed in 123 s and wrote 276 western-states aggregates
  (the output's spatial_agg folder, `.nc` and `.csv`) and its key file in `<work dir>/polygon_keys`.
