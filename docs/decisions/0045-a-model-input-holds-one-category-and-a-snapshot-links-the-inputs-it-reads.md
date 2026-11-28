# ADR 0045 — A model input holds one category of datasets, and a snapshot links the inputs it reads

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-11-21 |
| **Affects** | [ADR 0015](0015-model-input-is-a-published-artifact.md) (one model input per snapshot becomes several); `schemas/model-input-spec/` and `schemas/snapshot-spec/` (`uses.modelInput` becomes `uses.modelInputs`); [`../reference/metadata-format.md`](../reference/metadata-format.md); the toolkit's `fetch`, `sim`, `spool` and `model-input`; [`../architecture/simulation-reuse.md`](../architecture/simulation-reuse.md) section 4 (the spool's key); the gateway's catalogue, model input page and draft; [open item 14](../reference/open-items.md) (nothing publishes a model input) |

## Context

A snapshot links one model input and gets all of it: `ff0ba2e5` is 32,960 files, and
`wbm_storage_v2.0.0`'s run reads three kinds of data out of `52585562`. A person making a new
snapshot should choose the data a run reads, kind by kind (the climate forcing, the soil, the
network), and the unit of that choice has to be something smaller than the whole input.

The unit was agreed with the data's author, Danielle Grogan, in a written exchange that ended
2026-11-20:

- Datasets are grouped by a **category**, chosen by whoever publishes them, from one fixed list
  (below). A group is the datasets of one **top-level** category. Citations do not group datasets,
  and neither do folders. The folder layout or the top-level grouping may change later.
- The category is written **in each dataset's `.init`**, as a field WBM does not read. ("WBM ignores
  fields it does not know", her answer; not measured here, see Consequences.)
- Every dataset carries a **citation**. A dataset without a category or a citation is refused when
  it is uploaded. A citation that sits only in the `Comment` counts, if it can be recognised as one.

Measured on the two published model inputs (their `SHA256SUMS` and `.init` files in the Anvil
cache, 2026-11-21):

- `52585562` is `ff0ba2e5` plus eight files: three climate `.init` files under `climate/`, one
  evaporation file, two soil files and `soil/root_depth.init`, and the CONUS network. The other 1,533
  paths are byte-identical in both.
- `datasets` is read only from `data_init/`, but `wbm_storage_v2.0.0`'s run (`wbm_test.init`) reads
  four `.init` files outside it (`climate/precip/merra2_prectotcorr_d.init`,
  `climate/airTemp/merra2_t2m_d.init`, `climate/evwater/merra2_evwater_dc.init`,
  `soil/root_depth.init`), so the published `datasets` miss what that snapshot uses.
- Runs read files that no `.init` describes: the networks under `network/`, the state masks under
  `masks/` (Wyoming's `Runoff_mask`), `soil/Harmonized-SoilMap_AWC-mm_30min.nc` (v2's
  `soilAWCapacity`). The MIRCA crop parameter tables and `crops/crop_area_fraction.nc` are carried
  and described by no `.init` either.
- Five `.init` files of `52585562` name a file `52585562` does not have (the two CDF files, the
  MIRCA crop area, irrigation efficiency, the 5-minute AWC). `crops/CDF/` in both holds two files
  byte-identical to `crops/CDF_av/`, which is the folder their `.init` names.
- `Code_Name` is not unique: two `.init` files declare `global_rgi6_glaciers_area_1km`, and v2's
  `climate/airTemp/merra2_t2m_d.init` declares the same `Code_Name` as `data_init/climate/merra2_t2m_d.init`
  with other dates and a `Polygon_Aggregation`, which changes what WBM writes.

## Decision

### 1. A model input holds the datasets of one top-level category

A model input keeps its name, its prefix (`model-inputs/<id>/`) and its minted id, and gains a
**`category`**: every dataset in it has that top-level category. A file keeps the path it had
relative to the input's root, so a run init that names `/wbm/data/…` or `/wbm/data_init/…` finds it
where it did.

The list of categories lives in the model-input spec, which the toolkit, the backend and the
frontend read (rule 4). It is Danielle Grogan's list of 2026-11-20, with Masks, which she added
the same day for the state masks the Wyoming run reads:

| Category | Subcategories |
|---|---|
| Digital river network | Digital river network flow direction; Digital river network basin ID; Digital river network elevation; Digital river network sub-grid scale elevation distribution |
| Climate | Precipitation; Air temperature (Mean daily, Maximum daily, Minimum daily air temperature); Wind speed (U-direction, V-direction wind speed); Cloud fraction; Humidity (Relative humidity, Specific humidity, Dewpoint temperature); Albedo; Elevation of climate input data; Open water evaporation |
| Canopy height | — |
| Leaf area index | — |
| Soil | Soil field capacity; Soil available water capacity; Soil wilting point; Root depth |
| Land cover | Open water areas; Impervious surfaces; Land cover index; Land cover table |
| Crops | Total cropland area; Crop parameter file; Crop-specific area time series (LandFracTS); Surface water:groundwater irrigation ratio; Irrigation efficiency; Crop coefficients (Kc); Crop depletion factor (CDF); Rice paddy water; Rice percolation rate |
| Glaciers | Glacier area; Glacier mass; Glacier runoff |
| Hydroinfrastructure | Reservoirs; Inter-basin transfers; Irrigation frequency |
| Domestic & Industrial water use | Population density; Per capita domestic water demand; Per capita industrial water demand |
| Livestock water use | — |
| Groundwater | Aquifer parameter table; Aquifer ID map; Aquifer land surface elevation; Aquifer thickness; Springs table |
| Masks | — |

### 2. Every dataset is a `.init`, and every file belongs to one

- A dataset is one `.init` file anywhere in the input's tree, not only under `data_init/`.
- It has **`category`** (required, a top-level label of the list, exactly as written there),
  **`subcategory`** (optional, the label of any entry below that category, the deepest that fits)
  and **`citation`** (required, free text). A `Comment` that holds a DOI (`10.<digits>/…`) stands
  for a missing `citation`.
- **Its values are ASCII.** WBM 23.9.0 refuses a `.init` with any non-ASCII byte, wherever it is
  ([ADR 0039](0039-a-draft-edits-a-data-init-as-its-own-copy.md)), so "Döll" is written "Doll" and an
  en dash a hyphen.
- Every file of the input, other than its `.init` files, `metadata.json`, `SHA256SUMS` and a readme
  at the root, is named by at least one dataset's `File_Path`, where `_YEAR_`, `_MONTH_` and `_DAY_`
  stand for any value. Two may name one file: v1's and v2's descriptors of the MERRA-2 days do,
  with different dates and `Polygon_Aggregation`, and each snapshot reads its own. A file a run reads but WBM reads without a descriptor (a network, a mask, a
  file a run init names directly) gets a **descriptor `.init`** of its own: the same keys, no run
  init names it, and WBM never opens it.
- A dataset is identified by its `.init` path. `Code_Name` is still read from the file, but two
  datasets may share it.

`openghm model-input validate` checks all of this and refuses what breaks it.

### 3. `metadata.json` of a model input

Gains `category` (required). `datasets[]` is read from every `.init` in the tree and gains
`category` and `subcategory`. `citation` becomes required. The dams database, which has no
`Code_Name`, is a dataset like any other once its descriptor gives it one. `networks` stays.

### 4. A snapshot links the inputs its run reads

`uses.modelInput` (one `{id}`) becomes **`uses.modelInputs`**, a non-empty list of `{id}` without
repeats. Every path under `/wbm/data/` or `/wbm/data_init/` that the run's init names must be in one
of them. Two linked inputs may hold the same path only with the same bytes (their `SHA256SUMS`
agree); otherwise the snapshot is refused. `sim` checks this before a run, and `snapshot validate`
when the linked inputs are in the cache (it says so when they are not); `snapshot publish` accepts a
run only when its inputs are the ones `uses.modelInputs` lists, so what it publishes was checked by
`sim`.

### 5. A run sees one tree

`openghm snapshot fetch` fetches every linked input into its own `<model_input_dir>/<id>/`, as
today. `sim` then builds, in the run's own directory, a tree of symbolic links to those files and
binds it at `/wbm/data` (its `data_init/` at `/wbm/data_init`), with the cache bound read-only at its
own path so the links resolve. A path the run init names outside every linked input fails before
the job is submitted.

### 6. The spool's key is the set of inputs

A spool is keyed by `sha256` of the linked ids, sorted and joined by newlines, instead of one model
input's id: `<spool cache>/<input set>/<network>/<variant>/`, and `spools/<input set>/…` on S3. The
variant is unchanged. A set that adds an input the warp never reads gets a spool of its own: coarse,
like the variant already is, and never wrong.

### 7. Publishing a model input

`openghm model-input publish` derives `metadata.json` from the tree and an `about` block, mints the
id before the first upload, and uploads, as `snapshot publish` does
([ADR 0031](0031-a-snapshot-draft-is-published-by-a-job.md)). It refuses what `validate` refuses.
That is the "refused when it is uploaded": no page uploads a model input yet, and the gateway's
`POST /api/v1/repository/model-inputs` refuses a document without a category or a citation through
the schema. This closes open item 14.

### 8. A draft

A draft inherits its base snapshot's list. Choosing other inputs, category by category, is the
draft's selection screen, built last; until it is, open item 9 stands.

### 9. The two published inputs are regrouped once

In development ([ADR 0044](0044-the-project-is-in-development-again-until-the-model-inputs-are-regrouped.md)):

- `ff0ba2e5` and `52585562` are merged, path by path, into one set of inputs, one per category that
  has data. A file is published once.
- The five `.init` files of `52585562` that name a missing file, and `crops/CDF/`, are left out.
- Each `.init` gets its category, subcategory and citation from the agreed table, written in ASCII.
  Each readme at the old roots goes into every new input.
- The three snapshots' `uses` are rewritten in place to the inputs their inits read, their spools
  are copied to the new keys, and the old inputs and spool keys are deleted.

## Alternatives considered

| Option | Why it lost |
|---|---|
| Keep one model input and choose datasets inside it | The choice would be a list of paths inside one input, not something published, cited and linked by id; a new climate forcing would mean publishing everything again. |
| Group by folder, then by citation (the first proposal) | Folders are the publisher's layout and differ between sources; the author chose the category instead, and citations do not group. |
| Category in `metadata.json` only, not in the `.init` | Two places would state one fact (rule 4), and a `.init` copied out of the input would lose it. |
| Bind each input's folders at `/wbm/data/<folder>` | Categories do not follow folders: `irrigation/` holds Crops and Hydroinfrastructure, `data_init/` holds all of them. |
| A citation recognised in any `Comment` text | No rule tells a citation from a description reliably; a DOI is checkable, and the regrouped inputs carry `citation` anyway. |

## Consequences

- The model-input spec and the snapshot spec change, with `just codegen` in the same commit.
- The model input page lists its category and datasets with their subcategories. A snapshot page
  lists the inputs it links.
- **Open**: that WBM ignores a key and a `.init` it does not read is the author's statement. The run
  that verifies section 5 (a short Wyoming run on Anvil before the snapshots are switched) verifies
  this too.
- **Open**: a spatial-aggregation mask for post-processing, which Shan Zuidema is adding, gets a
  top-level category of its own (agreed 2026-11-20); its name is not chosen yet.
- The category, subcategory and citation keys rely on WBM ignoring keys it does not know. Shan
  Zuidema would rather WBM refused unknown keys if it is used more widely; if WBM ever does, these
  three keys have to be among the ones it knows.
- Only the project's maintainers publish model inputs, for the 2027 workshop and until a decision
  says otherwise, so "refused when it is uploaded" is a check in the maintainers' own publish.
