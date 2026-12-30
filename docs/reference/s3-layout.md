# Anvil S3 layout

What lives under each prefix of the `openghm` bucket, and the rules for each.

## Anvil S3 bucket

The GPFS project space (`ops/docs/reference/anvil-environment.md`, private) is staging: where snapshots are assembled and
where compute jobs read from. Anvil S3 is the published, immutable
destination — everything in this document pins against it.

One bucket, `openghm`, nine prefixes:

```
openghm/
  snapshots/<id>/…                   # full snapshot tree (snapshot-layout), immutable once published
  model-inputs/<id>/…                # axis 3; internal layout is dataset-specific
  spools/<input set id>/<network>/<variant>/…   # WBM spool days, shared by runs (ADR 0029, 0045)
  wbm-code/<name>/<version>/…        # model/ + utilities/ + lib_dir/ + gdal_test_files/ (the last two when the version has them)
  containers/<image>/<version>/…     # plain-S3 SIF mirror
  registry/…                         # zot's own blob store, content-addressed, opaque
  schemas/…                          # common/, snapshot-spec/, model-input-spec/ — proxied by nginx
  schema-docs/…                      # the browsable spec docs (ADR 0021) — proxied by the same nginx, at /docs/
  old/…                              # objects kept but outside the curated layout — not served, not cited
```

| Prefix | Keyed by | Namespace | Mutable objects | Written by |
|---|---|---|---|---|
| `snapshots/` | minted id | **open** — any user | none | [Upload and lock](#upload-and-lock) |
| `model-inputs/` | minted id | **open** — any user | none | [Publish a model input](#publish-a-model-input) |
| `spools/<input set id>/` | input set id, network basename, variant | curated | none — a key's content is fixed by its variant | by hand from Anvil, as server-side copies (the spools paragraph under [Publish a model input](#publish-a-model-input)) |
| `wbm-code/` | name + version | curated | `wbm-code/manifest.json` only | [Publish a code version](#publish-a-code-version) |
| `containers/` | name + version | curated | `containers/manifest.json` only | [ADR 0003](../decisions/0003-zot-as-sif-registry.md) |
| `registry/` | content address | curated | zot's own bookkeeping | zot |
| `schemas/` | spec version | curated | `index.json` only | [snapshot-spec.md](snapshot-spec.md) |
| `old/` | the path the object had before it moved | none — a holding area | nothing is added; objects are only moved in | by hand, when a curated prefix drops something worth keeping |
| `schema-docs/` | not versioned — single artifact, no version axis | curated | every file — redeployed on each change, not versioned as an artifact ([ADR 0021](../decisions/0021-generate-schema-docs-with-json-schema-for-humans.md)) | **built** by `just schema-docs-gen` (`schema-docs/generated/`, committed) then **published** by a manual `s3cmd put`, same as `schemas/` before automation — no dedicated publish walkthrough exists yet |

**The input set id** is `sha256("\n".join(sorted(ids)).encode()).hexdigest()` over the ids a
snapshot's `uses.modelInputs` lists (`openghm.spool.input_set_id`), so the order of the list does
not matter and a different set of inputs is a different spool, for the toolkit's cache and for S3
alike ([ADR 0045](../decisions/0045-a-model-input-holds-one-category-and-a-snapshot-links-the-inputs-it-reads.md)
section 6).

**`spools/` holds the three published snapshots' spools**, under the input set id of the
model inputs each snapshot links (copied server-side from their earlier keys on 2026-11-22, each
listing compared key, size and ETag, anonymous GET 200): their dataset directories, not the
network-level files (`Cell_Table.dat`, the reservoir tifs, `glAreaFrac`), under the variant
`openghm spool variant` gives the snapshot at its defaults, every key public-read. The variant hashes
the sha256 of every data `.init` the run init names, so an edit of one of those files gives every
snapshot that names it another variant, and its published spool is no longer found, without an error:
each run then builds its days. That is what the corrected climate `End_Date` did from 2026-12-14 until
`openghm.spool.PUBLISHED_IDS` (2026-12-31), which maps the id the toolkit computes now to the id the files are
under. After an edit of a model input's `.init`, of a snapshot's code or of its image, `openghm spool variant` of each
snapshot has to print the id of the table below, or its pair is added there once the bytes are checked:

| Source snapshot | Key prefix | Objects | Size |
|---|---|---|---|
| v2 tutorial `fc66a2cd…` | `spools/edf9d761…/hyd_5m_CONUS_mississippi_patched/356f8acaa5029d29/` | 3,654 | 1.9 GB |
| Wyoming `245430de…` | `spools/7142e4f1…/Wyoming_05min_flwdir/3b4b038f99dc07e2/` | 24,368 | 10.1 GB |
| Global `4604e608…` | `spools/ed3123ed…/05min_flwdir/c7e655f5be23947d/` | 24,368 | 479.8 GB |

When the spools were first published (2026-10-05, from the snapshots' own `spool/`), what the
toolkit builds for each variant was compared byte for byte with the published files it overlaps
(job 21090183: v2 3,654, Wyoming 11,228, Global 940 files, all identical). Before the 2026-11-22
copy, the same runs on the old and the regrouped inputs built identical spools (Wyoming, January
2000: job 22347274, 947 files; the v2 tutorial's published run: job 22347972, 3,656 files), so the
added `.init` keys change the variant and not the bytes. After the `End_Date` change
(2026-12-31, the published images off Anvil) every file compared was identical too: one January of Wyoming, 93 files of
three datasets, and 15 sampled days of the v2 tutorial's three. Global was not built again: it names the same
`.init` files as Wyoming. `fao_irrEfficiency` is now `irrEfficiency`, which a run builds. Inside a variant the tree is
WBM's own spool layout, `<dataset ID>[_<patch>]/<date>.dat` with its
`.dat.hdr`. Nothing uploads to `spools/<input set id>/` from a run yet (open item 10).

**`containers/` and `registry/` hold real content as of `2026-09-25-zot-deploy`
(private):** three images (`wbm-v1-lite`, `wbm-v2-lite`, `wbm-tools-lite`,
the non-`-s3` variants), pushed to zot and mirrored to
`containers/<name>/<version>/`; `wbm-v3-lite` 3.0.0 followed on 2026-11-27
(ADR 0051), and `containers/manifest.json` lists all four.
Pushing the first one 413'd — ingress-nginx's own default request-body cap is
1m, nowhere near a ~300 MiB SIF — fixed with
`nginx.ingress.kubernetes.io/proxy-body-size: "0"` on zot's Ingress. Anyone
adding a workload that receives large uploads through this cluster's ingress
needs the same annotation; nothing defaults it higher.

**`old/` holds the two original prod images.** `old/containers/wbm_opensource_v1.0.0.sif`
(sha256 `c02d82d8…`) and `…_v2.0.0.sif` (`923b4829…`) are the same bytes as
Anvil's `apps/wbm/{1.0.0,2.0.0}/bin/` copies. They moved there on 2026-09-29
from the top of `containers/`, where they sat outside the curated
`<image>/<version>/` layout and out of `manifest.json`. The published lite
images were verified against them (`images/*/lock/`). Nothing serves or pins
them.

**`old/snapshots/<id>/` holds a snapshot's replaced output.**
`old/snapshots/fc66a2cd…/wbm_output/wbm_short_standard/` (65 objects) was the
v2.0.0 snapshot's `wbm_output/` until 2026-09-29: runs of another init,
`wbm_SHORT*.init`, from 2019 and 2021 on a host named `merrimack`. It was
moved by server-side copy, checked by size and ETag, and replaced by the
output of the run the snapshot's `metadata.json` describes.

**`schema-docs/`'s first publish put `.css` and `.js` on S3 as plain text.**
`s3cmd put` without `-M`/`--guess-mime-type` on this endpoint does not guess by
extension — a gap `schemas/`'s all-JSON tree never surfaced. Every `.html`
file came back with the right content type, but `.css` and `.js` did not, and
a browser silently refuses to apply a stylesheet served with the wrong
content type (no error, the rule just never takes effect). Fixed by passing
an explicit `--mime-type` per file on upload (text/css for `.css`,
application/javascript for `.js`); the same care is needed for any future
prefix that serves anything other than JSON.

One rule decides the key, and it is the **namespace**, not the artifact:

- **Open namespace → minted id.** Snapshots and model inputs are the prefixes
  users publish into. Two people will pick the same name (`global_test`,
  `merra2`), so a human-chosen key would collide and one publish would silently
  shadow the other. A minted id — 256 random bits, assigned once at publish and
  never reused ([ADR 0014](../decisions/0014-identity-is-a-minted-id.md)) —
  cannot collide.
- **Curated namespace → name + version.** We publish code and images, so
  collisions are a review problem rather than a storage problem, and a readable
  path is worth more: `wbm-code/wbm/23.9.0/` says what it is, `wbm-code/3ab7…/`
  does not.

Integrity does not depend on the key in either case. Every snapshot, model input
and code version ships a `SHA256SUMS` (a code version also a `TREEHASH`), and
verifying it is a step of its own — the id says *which* artifact, the manifest
says whether the bytes arrived intact. A spool day has none: it is a cache entry
that a variant's key already fixes.

**A file's mode lives on its own object** ([ADR 0022](../decisions/0022-file-modes-are-object-metadata.md)).
Every object under `snapshots/<id>/` and `model-inputs/<id>/` carries its
source file's POSIX mode as `mode:<decimal st_mode>` inside
`x-amz-meta-s3cmd-attrs`. It matters because runs execute
`/wbm/model/wbm.pl` directly. The five published trees lost it at publish
and had it restored on 2026-09-26 (`2026-09-25-preserve-file-modes`,
private), from the legacy slug copies' own records, with every object's
bytes left untouched.

Reading it back:

- **`s3cmd sync` applies it** on download. `s3cmd get` never does, even
  with `--preserve`.
- **An HTTPS client** reads it from a `HEAD`.

Anything that copies these prefixes has to carry `x-amz-meta-*`:

- A server-side `CopyObject` does by default.
- A download-then-upload does not. `publish_snapshot.sh` streams
  `curl … | s3cmd put -`, which is exactly how it was lost.
- A metadata change on an object over 5 GiB, such as Global's 45–52 GB
  daily outputs, has to be a multipart copy. That changes the object's
  ETag, so the object's bytes have to be re-proven against a hash.

`containers/` and `registry/` hold the same images through two different
mechanisms — `containers/` for credential-free HTTPS reads, `registry/` for
`oras://` pulls.

The spec's files live here too, under `schemas/`. Git holds their **source**;
this bucket holds the **published copy** that `$id` URLs resolve to ([snapshot-spec.md](snapshot-spec.md)). No
prefix is served from a cluster volume — there is no PVC, no ConfigMap, and no
git-sync sidecar anywhere in this design.

## Upload and lock

Upload to `snapshots/<id>/` ([Anvil S3 bucket](#anvil-s3-bucket)) using an id
minted at publish time ([snapshot-layout.md](snapshot-layout.md#mint-the-id)).
The slug is not part of the key — it lives in `metadata.json`
([metadata-format.md](metadata-format.md)) and in the catalog, so two users can
both call their snapshot `global_test` without colliding.

```
openghm/
  snapshots/3f9c1a…/…
  snapshots/3f9c1a…/metadata.json
  snapshots/3f9c1a…/SHA256SUMS
  model-inputs/7d4e9a…/…
```

Finding a snapshot by name is the catalog's job, not the bucket's: the
`slug` → id mapping lives in `metadata.json` and in the OpenGHM application's
own index. Listing `snapshots/` gives ids, which is the point.

This is no longer aspirational: `snapshots/<id>/` holds three published
snapshots this way (v2.0.0, Wyoming and Global; mission
`2026-09-23-publish-the-staged-snapshots`, private), each with a
`metadata.json` and a `SHA256SUMS`, every key public-read, and none with a
`data/` or `data_init/` (the input is under `model-inputs/`). The
slug-keyed trees they were copied from (`snapshots/wbm_storage_v2.0.0/`,
`…_v1.0.0_Wyoming/`, `…_v1.0.0_Global/`, uploaded by Xiao Liu) were
deleted on 2026-09-29. By then the id-keyed trees held their bytes, and,
since `2026-09-25-preserve-file-modes`, their file modes as well. Listing
`snapshots/` now gives only the three ids. The legacy
`wbmAncillaryData/` prefix, a partial and unversioned copy of the v2
ancillary tree that nothing read, went the same day.

Enforce immutability with the strongest option available:

1. **Object Lock** (governance or compliance mode) on the `snapshots/` and
   `model-inputs/` prefixes. Requires bucket versioning and RCAC enablement ([open-items.md](open-items.md)).
2. **Bucket policy** denying `s3:PutObject` on existing keys for the publishing
   identity, with a separate write-once role.
3. **Publisher-side check**: refuse to replace a key that already holds
   other bytes. It needs no admin cooperation, and it is what runs today.

**`openghm snapshot publish <run dir> --metadata <file> [--id <id>]`**
publishes a finished run this way
([ADR 0031](../decisions/0031-a-snapshot-draft-is-published-by-a-job.md),
[`packages/openghm/README.md`](../../packages/openghm/README.md)). It runs on
Anvil in a SLURM job, with `x-openghm`'s own `~/.s3cfg`.

- **Before it writes**, it checks the `metadata.json` given against the
  spec and against the run. It also checks the run's output against what
  its init asked for, the tree against the layout, and every cached model
  input file the run needed against its published `SHA256SUMS`
  ([ADR 0061](../decisions/0061-a-cached-model-input-is-not-hashed-by-every-run.md),
  [ADR 0062](../decisions/0062-a-run-fetches-the-days-it-reads.md)).
- **What it writes:**
  - the base snapshot's code and fixtures, copied server-side, which keeps
    their file modes;
  - the run's `wbm_init/`, `wbm_output/<sim id>/` and `WBM_run_state/`,
    uploaded public-read with their mode and an `x-amz-meta-sha256`;
  - `SHA256SUMS`;
  - `metadata.json`, last.
- **Each key is read before it is written.** Absent: written. The same
  bytes: skipped. Other bytes: the publish stops with exit 4, having
  replaced nothing.
- **After it writes**, it re-reads `SHA256SUMS` and every key anonymously.

A run made with `sim run --code` (ADR 0050) has no base snapshot: the code and fixtures
(`model/`, `utilities/`, `lib_dir/`, `gdal_test_files/`) are copied server-side from `wbm-code/wbm/<version>/` instead,
with the same checks of the document against the run, the code's own `SHA256SUMS`, `TREEHASH` and manifest
entry, and the metadata has no `about.isBasedOn`.

A retry with the same `--id` resumes. So **a `snapshots/<id>/` without a
`metadata.json` is an unfinished publish**, not a snapshot. Nothing cites it,
and the gateway's catalogue, not a listing of `snapshots/`, says what is
published.

The publish was verified on 2026-10-07 from run `sim-20261005-76c660`:

- **The publish.** 26 keys copied and 48 uploaded (1.6 GB) in 28 s. Fetch
  and validate passed on the result, and `model/wbm.pl` kept mode 755.
- **A rerun** skipped all 74 keys.
- **A changed `metadata.json`** stopped with exit 4 and left the published
  one unchanged.
- **A publish cancelled after 38 keys** had no `metadata.json`, and its
  rerun completed.
- **Cleanup.** Both test trees were deleted afterwards.

S3 conditional writes (`If-None-Match: *`) would make option 3 atomic, but
support is version-dependent ([open-items.md](open-items.md)). Between the
read and the write, another writer with the same identity could still put
the key.

## Publish a model input

A **model input** is the data a simulation mounts — prepared inputs published on
their own rather than copied into each snapshot
([ADR 0015](../decisions/0015-model-input-is-a-published-artifact.md)). The
internal layout is dataset-specific and the snapshot spec does not constrain it;
model input has a spec of its own, `schemas/model-input-spec/`
([snapshot-spec.md](snapshot-spec.md), [metadata-format.md](metadata-format.md#model-inputs-metadatajson)).
What is fixed by that spec is the manifest, the key, and `metadata.json`'s
shape.

```bash
cd <dataset>
# same recipe as snapshot-layout, with no exclusions: a model input has no cache and no output
find . -type f -not -name 'SHA256SUMS' -print0 \
  | sort -z | xargs -0 sha256sum > SHA256SUMS
```

`openghm model-input publish` does both, with `metadata.json` in `SHA256SUMS` and written last, and copies files already published server-side (`--copy`; objects over 4500 MiB are refused, as multipart copy fails on this endpoint).

Then upload under a minted id ([snapshot-layout.md](snapshot-layout.md#mint-the-id)):

```
openghm/
  model-inputs/7d4e9a…/…
  model-inputs/7d4e9a…/SHA256SUMS
```

The key is a minted id rather than a name because this is an **open** prefix
([Anvil S3 bucket](#anvil-s3-bucket)) — admins publish into it today, but the
design assumes users will, and `merra2` is a name two of them will both pick.
The id is what an entry of `uses.modelInputs` cites
([metadata-format.md](metadata-format.md)); the manifest is what makes a
downloaded copy checkable:

```bash
# consumer side, after downloading
sha256sum -c SHA256SUMS --quiet
```

Immutability enforcement is [Upload and lock](#upload-and-lock)'s list, applied to the `model-inputs/` prefix on
the same terms.

This is no longer aspirational: `model-inputs/` holds seven published model inputs, one
per top-level category ([ADR 0045](../decisions/0045-a-model-input-holds-one-category-and-a-snapshot-links-the-inputs-it-reads.md)),
published by `openghm model-input publish`, which copies already-published files server-side
(2026-11-22; keys include `metadata.json` and `SHA256SUMS`; sizes in GB and MB of 10^9 and 10^6 bytes, as in the spool table below):

| Category | Name | Id | Keys | Size |
|---|---|---|---|---|
| Climate | `wbm_ancillary_climate` | `7571ae79…` | 32,884 | 27.6 GB |
| Crops | `wbm_ancillary_crops` | `fbf1305f…` | 43 | 11.8 GB |
| Soil | `wbm_ancillary_soil` | `d2f5a290…` | 14 | 39.7 MB |
| Glaciers | `wbm_ancillary_glaciers` | `5ec96e37…` | 31 | 4.6 GB |
| Hydroinfrastructure | `wbm_ancillary_hydroinfrastructure` | `27b7c8e7…` | 8 | 80.0 MB |
| Digital river network | `wbm_ancillary_river_network` | `4f39c9fa…` | 14 | 43.2 MB |
| Masks | `wbm_ancillary_masks` | `16260387…` | 7 | 3.2 MB |

They were made from the two inputs first published here, `wbm_ancillary_data_v1.0.0` and
`wbm_ancillary_data_v2.0.0` (merged, every file published once), which were deleted from S3 on
2026-11-22 together with their spools.

The snapshots hold no `data/` or `data_init/` keys any more: the model inputs are
the only copy, and each snapshot reaches the ones it reads through `uses.modelInputs`.

Each has a `metadata.json` and a `SHA256SUMS`, every key public-read, each verified anonymously
after publishing. Unlike [Upload and lock](#upload-and-lock)'s snapshot copy, these copy
**server-side** from keys our own `EES260008` identity uploaded
(`ops/docs/reference/anvil-environment.md`, private), so no bytes pass through the publisher.

## Publish a code version

Named, versioned copies in Anvil S3 — the same pattern as containers and raw
data, no git involved ([ADR 0032](../decisions/0032-wbm-code-is-published-and-pinned-by-tree-hash.md)).
This is a curated prefix, so the path is readable and the hash from
[ADR 0008](../decisions/0008-exclude-inline-from-code-hash.md) is recorded
rather than used as the key ([Anvil S3 bucket](#anvil-s3-bucket)).

```
openghm/
  wbm-code/wbm/<version>/model/…         # exactly as a snapshot ships it, _Inline included
  wbm-code/wbm/<version>/utilities/…
  wbm-code/wbm/<version>/lib_dir/…       # optional: WBM 26.10.0 and later (ADR 0051); no symlinks anywhere in the tree
  wbm-code/wbm/<version>/gdal_test_files/…   # optional: the fixtures WBM's start-up self-test reads (ADR 0050)
  wbm-code/wbm/<version>/TREEHASH        # one line: the tree hash of this directory's code
  wbm-code/wbm/<version>/SHA256SUMS      # every file, so a copy is checked file by file
```

- **`<version>`** is the `WBM_VERSION` constant in the tree's `model/wbm.pl`.
  Different bytes that declare a version already published get the suffix
  `-r<N>`.
- **The tree hash** is the sha256 of the sorted `<sha256>  <path>` lines of
  every file under `model/`, `utilities/` and `lib_dir/` (when present), skipping any `_Inline`
  directory (recipe: [ADR 0032](../decisions/0032-wbm-code-is-published-and-pinned-by-tree-hash.md);
  `openghm code hash <dir>` prints it). `_Inline` stays in the published tree
  because a read-only bind cannot compile it.
- **`lib_dir/`** ([ADR 0051](../decisions/0051-wbm-26-10-0-has-a-lib-dir-and-no-links.md)) is published and
  hashed like `model/`; a tree without it hashes as before. Every file executable in the source is published 0755.
- **`gdal_test_files/`** is published as given (nothing filtered) when the source has the folder or
  `openghm code publish --gdal-test-files DIR` names it
  ([ADR 0050](../decisions/0050-a-draft-can-start-from-a-wbm-code-version.md)). The tree hash of a code
  version covers it: the same recipe over `model/`, `utilities/`, `lib_dir/` and `gdal_test_files/`
  (`openghm code hash --with-gdal-test-files <dir>`), and a tree without the folder hashes as before.
  A snapshot's `uses.modelCode.treeHash` never covers it, whatever folder the snapshot carries, so the
  two hashes of one code agree only when the version has no `gdal_test_files/`.
- **Every key** is public-read and carries its file mode
  ([ADR 0022](../decisions/0022-file-modes-are-object-metadata.md)).
- **A snapshot pins its code** in `metadata.json` as `uses.modelCode`
  (`name`, `version`, `treeHash`; [metadata-format.md](metadata-format.md)).
  The pin is the hash, and the name and version say which directory holds the
  bytes. `openghm snapshot validate` (on a folder), `fetch` and `publish`
  refuse a tree whose code does not hash to it.
- **A snapshot still ships its own copy** of `model/`, `utilities/` and `lib_dir/`, and
  `fetch` still downloads it from the snapshot. Fetching it once from
  `wbm-code/` instead is not built. (A snapshot made from a run on a code version, which has no base,
  copies the code from `wbm-code/` server-side, as `snapshot publish` above says.)
- **A new version is a new directory**, never an edit to an existing one.
- **`wbm-code/manifest.json`** is the index of the published versions, the way
  `containers/manifest.json` is for images, and the only mutable object of this prefix
  ([ADR 0032](../decisions/0032-wbm-code-is-published-and-pinned-by-tree-hash.md)). Only the toolkit
  writes it, and the gateway reads it over HTTPS:

  ```json
  { "manifestVersion": 1,
    "code": { "wbm": {
      "aliases": { "latest": "23.9.0" },
      "versions": {
        "22.1.1": { "treeHash": "f210a78b…", "status": "current", "published": "2026-10-07" },
        "23.9.0": { "treeHash": "664c291d…", "status": "current", "published": "2026-10-07",
                    "container": { "image": "wbm-v2-lite", "version": "2.0.0", "digest": "sha256:4ef9e35b…" } } } } } }
  ```

  `container` (optional) is the image a run on that version uses, pinned by digest: `image` and
  `version` name an entry of `containers/manifest.json` and `digest` is its `sha256` as
  `sha256:<64 hex>`. A version without one cannot be run with `sim run --code`. Key order in an
  entry: `treeHash`, `status`, `published`, `container`, `reason`.

  `status` says what a version may still be used for: `current` (a new snapshot draft may start
  from a snapshot on it; several versions can be current at once), `legacy` (existing snapshots on it
  keep working and stay visible, no new draft starts from them), `withdrawn` (known bad, with a
  `reason`; a draft on it cannot be submitted). `aliases.latest` is the highest version
  (`22.1.1` < `23.9.0` < `23.10.0`; `-r<N>` after its base) and is informational. A treeHash entry is
  never overwritten.
  - `openghm code publish` adds the version it published as `current` and today's date.
  - `openghm code set-status <version> current|legacy|withdrawn [--reason TEXT]` changes a status; when
    a new WBM release is published, the versions it replaces are set to `legacy` with it.
  - `openghm code set-container <version> <image>:<version>` pins the image: it looks the pair up in
    `containers/manifest.json` and copies its `sha256`. `code manifest sync` and `set-status` keep it.
  - `openghm code manifest` prints it; `openghm code manifest sync` builds or repairs it from the
    bucket's `wbm-code/wbm/*/TREEHASH` (a version it adds is `current`).
- **`openghm code publish <archive or directory>`** puts one there (plan, upload,
  re-read; the source is UNH's public release archive, or a clone of its
  repository). It publishes `model/wbm.pl` and `utilities/build_spool.pl` as
  0755 because WBM runs them directly. Keep the original archive outside the
  bucket: the bucket is not backed up.

The first two versions were published on 2026-10-07 (mission
`2026-10-07-wbm-code-is-pinned`, private), copied server-side from the
published snapshots whose code ran:

| Version | Copied from | Tree hash |
|---|---|---|
| `22.1.1` | Wyoming `245430de…` (Global `4604e608…` carries the same bytes) | `f210a78bd43a870cfdde3c0b80c293134fb2a40dc45128688d23a9dfc2014eec` |
| `23.9.0` | v2 tutorial `fc66a2cd…` | `664c291d7a5b98d5587d63b20f0e288fffa7f175d1e389068bfae2f445515190` |

Each was downloaded anonymously afterwards:

- every file matched its `SHA256SUMS` line;
- every mode matched its source's (`model/wbm.pl` is `mode:33261`); the
  source's `23.9.0/utilities/build_spool.pl` was `mode:33188` (0644), which made
  WBM's own `-bldSpool` fail with "Permission denied", and it was set to
  `mode:33261` in place on 2026-11-05 (mode only: size, ETag and the tree hash
  are unchanged);
- the tree hash recomputed from the download equals `TREEHASH`.

`23.9.0` is also the hash of `images/wbm-tools-lite/wbm/`. The three
published snapshots' `metadata.json` gained `uses.modelCode` in place, and
their `SHA256SUMS` changed with it. `openghm snapshot fetch` and `validate`
(toolkit `abf0c37`) pass on all three on Anvil, and a copy with one line
added to `model/wbm.pl` fails `validate`, naming both hashes.

Because the key is a name rather than a hash, two versions holding byte-identical
code are stored twice. At this size that is not worth solving; what matters is
that `TREEHASH` makes the duplication detectable.

## Publish a container image

Two distribution paths for the same bytes ([ADR 0003](../decisions/0003-zot-as-sif-registry.md)):
zot for `oras://` pulls (anonymous read, htpasswd publisher push), plain S3
under `containers/<name>/<version>/` for a credential-free HTTPS read. Both
are written by `ops/anvil/publish_container.sh` (private `ops/` repo), run
on Anvil where the built SIF and `oras`/`s3cmd` live:

```bash
just publish-container wbm-v1-lite 1.1.0 \
  /anvil/scratch/x-openghm/apps/wbm/v1-lite/wbm_v1_lite.sif
```

The script never builds the SIF (rule 3 — store artifacts, do not rebuild
them); it only publishes one already built by `images/<name>/deploy_to_anvil.sh`
or an `apptainer build` from a `.def`. It:

1. Pushes to zot from a **relative-named symlink**, never the SIF's absolute
   path — an absolute source path embeds itself as the artifact's filename
   annotation, and a later anonymous `oras pull` then refuses with `"path
   traversal disallowed"` (oras's own client-side safety guard against a
   publisher writing outside the pull directory; found and fixed during
   `2026-09-25-zot-deploy`, private).
2. Pulls it back anonymously and compares `sha256sum` against the source —
   never trusts `oras push`'s own success message.
3. Mirrors it to `containers/<name>/<version>/<name>-<version>.sif` with
   `s3cmd put --acl-public --mime-type=application/octet-stream`, then
   re-fetches over plain HTTPS and compares `sha256sum` again.
4. Updates `containers/manifest.json` — the mirror's only mutable object
   ([Anvil S3 bucket](#anvil-s3-bucket)): adds the new version (`status:
   "current"`, an `oras://registry.openghm.org/openghm/<name>@sha256:…`
   reference pinned to the pushed **digest**, per rule 2 — pin by identity,
   not by name), marks this image's previous `"current"` version
   `"deprecated"` with a reason (never deletes it — rule 1), and moves
   `aliases.latest`. Refuses outright if the version string already exists,
   rather than silently overwriting a published entry.

**A version string is never reused for different bytes.** A respin needs a
new version — bump semver, or for a metadata-only respin of the same
code, the `-rN` suffix `metadata-format.md`'s own `containers/manifest.json`
example uses (`2.0.0-r3`).

**No cluster step is needed.** zot is a content-addressed store; adding a
version changes no config, so nothing here restarts or redeploys it.
Whatever snapshot's `metadata.json` should cite the new version is a
separate, later step — an already-published snapshot's `metadata.json` is
never edited to point at it (rule 1).

**The three images published on 2026-09-25 predate this script.** They went
out with a tag reference in their `oras` field
(`registry.openghm.org/openghm/<name>:<version>`, no `oras://` scheme, no
digest) instead of the digest-pinned form above. Fixed the same day, once the
script existed to compare against: `manifest.json`'s `oras` field is metadata
about the pointer, not the artifact — the `key`/`size`/`sha256` an existing
version pins never changed, so correcting it is not an edit of a published
artifact (rule 1), it is exactly the kind of update `manifest.json` being
**the only mutable object under `containers/`** exists for. All three now
read `oras://registry.openghm.org/openghm/<name>@sha256:…`, each digest
resolved anonymously against the live registry and verified against the
manifest.json actually served afterward, not just `s3cmd`'s own success
message.
