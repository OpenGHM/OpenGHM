# ADR 0047 — A draft chooses the files its file fields read, the network included

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-11-23 |
| **Affects** | [ADR 0046](0046-a-draft-chooses-its-datasets-and-its-model-inputs-follow.md) section 1 (its last sentence, "`Network` is not") and its "Choose the network too" alternative, which this reverses; `web-gateway/backend/app/wbm_init/param_tree.yaml`; the gateway's candidates, checks and publish; [`../architecture/model-parameters.md`](../architecture/model-parameters.md) section 6 ("Dataset choices") |

## Context

Some keys of a run init take a file, not a data `.init`: `Network` (the flow-direction grid),
`Runoff_mask.maskFile`, `attFile` and `basinIDFile` (the polygons outputs are summed over), and
`Irrigation.CropParFile` (the crop table). WBM opens the file itself: a single static layer whose
grid is in the file, or a table. The gateway shows these fields read-only.

The model inputs already describe these files. Each has a descriptor `.init` of its own, written
for the catalogue (metadata-format.md: "no run init names it, WBM never opens it"), with a
`subcategory` from the author's list (`Digital river network flow direction`,
`Digital river network basin ID`, `Crop parameter file`; the mask has the category `Masks` and no
subcategory) and a `File_Path` naming the file. ADR 0046 made a data field choose among the
descriptors of its subcategory, and refused those descriptors as data, since WBM cannot read them
as a data `.init`.

ADR 0046 kept the network out: "another network is another domain", with another grid and cost.
That is so, but the toolkit already handles it: the spool is keyed by the input set, the network's
name and a variant that hashes the network's bytes (ADR 0045 section 6), so a run with another
network builds a spool of its own and touches nothing of the snapshot's. What another network
changes besides is the compute the run needs and the domain a published result covers.

## Decision

### 1. A file field is offered the files of the descriptors of its label

The tree marks a field that takes a file (`type: dataset` that does not accept `init`, or
`type: file`) with a label of the category list, as it marks a data field (`subcategory:`). A
dataset's label is its subcategory, or its category when it has none. The candidates are the
descriptors of that label in every catalogued model input; the value written into the init is the
entry of the descriptor's `File_Path` of the field's kind, a raster (`.tif`, `.tiff`, `.asc`,
`.ascii`, `.nc`, `.nc4`, `.grd`, `.img`) for a raster field and a table (`.csv`, `.txt`) for a
file field. The descriptor need not have the keys WBM requires of a data `.init`: WBM never opens
it. The file must be in its model input; otherwise the candidate is listed and disabled.

Where one descriptor names the files of two fields (the mask raster and its attribute table), the
tree pairs the fields, and choosing the one sets the other to the same descriptor's file.

### 2. The network is one of them

`Network` is marked `Digital river network flow direction`. Choosing another network:

- builds its own spool on the first run, as a changed input list does (ADR 0046 section 3);
- keeps the snapshot's compute request: the wizard says the time and memory a run needs depend on
  the network and are not estimated yet. Estimating them is the next step, not part of this one;
- publishes a snapshot whose `simulation.spatialCoverage` and `simulation.resolution` are those
  of the network's entry in its model input's `networks[]`. A network whose entry states neither
  can be run but not published, until its model input says them.

### 3. The inputs follow

As for a dataset (ADR 0046 section 2): a file chosen from a model input the draft's list lacks
adds that input, and one no field reads any more leaves the list.

## Alternatives considered

| Option | Why it lost |
|---|---|
| A free-text path | The person cannot know the paths, and nothing would say which input a path comes from |
| List every raster or table file of the linked inputs | A file has no stated meaning; the descriptor's label is the author's statement of what a file is, the same rule as for data |
| Complete the descriptors as data `.init` files | Invents `Time_Series`, `Var_Name` and the rest for files WBM reads by path, and offers a flow-direction grid as data |
| Keep the network out until compute can be estimated | The choice and the estimate are separate pieces; the run's own failure (time or memory) already reaches the person, and the wizard says the estimate is missing |

## Consequences

- `tree.check_marks` accepts a mark on a file field; the backend builds file candidates from
  descriptors; the save, the submit and the inputs-follow rules treat a chosen file as a chosen
  dataset.
- The Datasets card lists the marked file fields, the network first.
- Today each label has a single file except the network (five). The mask, basin ID and crop table
  rows show the one there is until another input publishes another.
- Two networks' entries (`05min_flwdir.tif`, `Merrimack_stn210_Subset.tif`) state no
  coverage or resolution: a draft on them cannot be published until the Digital river network
  input's `metadata.json` gives them.
- Whether the run's other inputs cover the chosen network's domain is not checked: WBM reads what
  lies under each cell, and a dataset smaller than the domain gives no data there.
