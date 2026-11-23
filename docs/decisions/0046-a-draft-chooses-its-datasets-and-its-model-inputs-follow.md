# ADR 0046 — A draft chooses its datasets, and its model inputs follow

| | |
|---|---|
| **Status** | accepted; section 1's exclusion of `Network` and the "Choose the network too" alternative reversed by [ADR 0047](0047-a-draft-chooses-the-files-its-file-fields-read-the-network-included.md) |
| **Date** | 2026-11-22 |
| **Affects** | [ADR 0045](0045-a-model-input-holds-one-category-and-a-snapshot-links-the-inputs-it-reads.md) section 8 (the selection screen); open items 9 (model inputs other than the snapshot's) and 18 (`inputVariables` of an override) in [`../reference/open-items.md`](../reference/open-items.md); the toolkit's `sim run`; the gateway's draft, its checks, its job script and its publish; `web-gateway/backend/app/wbm_init/param_tree.yaml`; [`../architecture/model-parameters.md`](../architecture/model-parameters.md) section 6 ("Dataset choices") |

## Context

A snapshot draft runs on its base snapshot's data: it can change the period, the output
variables, the parameters, switch a module on with a dataset of the linked inputs, and edit a
dataset's scale, offset and units as its own copy (ADR 0039). It cannot use another dataset for a
field that is on, nor a model input its base does not link.

That is the change researchers make most with WBM. Its description paper says the choice of
climate input changes the results (Grogan et al. 2022, GMD 15, 7287, section 3.1) and cites the
cases: four climate inputs compared, global irrigation of 2200 to 3800 km³/yr depending on the
climate input and the crop map, a regional forcing for India, CMIP-based forcing for the Arctic
rivers. Turning a process on to compare (glaciers, irrigation) needs data of a category the base
may not link: the v2 tutorial links Climate, Soil and Digital river network only. WBM regrids an
input onto the network's grid itself (section 5), so a dataset of another resolution fits.

ADR 0045 split the inputs by category so that this choice has a unit, and left the screen for
last. Choosing per category alone is too coarse (a person changes the precipitation, not "the
climate"), and choosing per field alone hides what is published and cited. Each published
dataset now carries a subcategory from the author's list, and that list follows WBM's inputs
nearly one to one (Precipitation, Mean daily air temperature, Soil available water capacity,
Root depth, Glacier runoff, ...).

## Decision

### 1. A field is offered the datasets of its subcategory

The tree names, for a `dataset` field whose data a person may choose, the subcategory that fits
it (`fit: subcategory`, `subcategory: <label>` from `schemas/model-input-spec/categories/1.0.0.json`).
The candidates are the datasets of that subcategory in every published model input the catalogue
holds, whose unit is the field's (the tree's `unit`, else the unit of the dataset the field reads
now). The rules of a switch-on candidate apply to every candidate (an init that is there and a
descriptor, data files, the 23.9.0 repair by a copy). A field the tree does not mark is not
offered a choice. `Network` is not: another network is another domain, not another dataset.

### 2. The draft holds its list of model inputs

A draft's `model_input_ids` is its list of model inputs, or null for its base's. It replaces the
single `model_input_id` override, which was never settable. The list has no repeats, and two of
its inputs may hold the same path only with the same bytes (their `SHA256SUMS` agree), as for a
snapshot (ADR 0045 section 4).

- Choosing a dataset of an input the list lacks adds that input.
- An input the draft added and no field of the draft reads any more is removed. An input of the
  base is removed only by replacing it.
- Replacing an input by another of its category repoints every field that read a dataset of the
  old one to the dataset of the same subcategory in the new one; a field with no single match is
  left for the person to choose, and the draft cannot be submitted until it is.

### 3. The run takes the list

`openghm sim run --model-input <id>` (repeated, in order) runs with that list instead of the
snapshot's `uses.modelInputs`, with the same checks (every path the init names is in one of them,
overlaps agree). The gateway's job fetches the snapshot and then each input of the list. The spool
key is the input set (ADR 0045 section 6), so a changed list builds its own spool.

### 4. Publishing records what ran

A snapshot published from such a draft links the run's list in `uses.modelInputs`. Its
`simulation.inputVariables` is derived for every role whose field the draft changed or forked:
`dataset` is the `Code_Name` of the file the run read, `fullName` and `unit` from that file, the
rest of the role as the base's. A role the draft did not touch stays the base's.

## Alternatives considered

| Option | Why it lost |
|---|---|
| A category screen only (choose "the Climate input") | A person changes the precipitation, not the climate; and an input replaced as a whole leaves the fields it fed undecided anyway |
| Fields only, and the input list derived from the paths | A path does not say which input it came from when two inputs hold it, and a derived list could drop an input a file read indirectly (a crop table names 13 inits); the explicit list is checked by the toolkit before a run |
| Match datasets by unit alone (the switch-on rule) | Most forcing fields have no unit in the tree, and a unit does not tell precipitation from runoff; the subcategory is the author's statement of what a dataset is |
| Choose the network too | It changes the domain, the grid and the cost, which is a different decision from a dataset |

## Consequences

- The tree gains `fit: subcategory` on the fields it marks, and the backend offers candidates for
  fields of modules that are on, from the whole catalogue.
- The wizard gets a Datasets card in Run settings: per field it marks, the dataset in use, the
  input it comes from, and a Change that lists the candidates with their coverage, unit, time
  step and source; choosing one from another input says that input is added.
- Open item 9 closes for model inputs (a spatial subset stays open); open item 18 closes with
  section 4.
- A changed list has no published spool to reuse, so its run builds every day it needs; the wizard
  says so.
- Only maintainers publish model inputs (ADR 0045), so what a person can choose is what they put
  in the catalogue: today one input per category, which makes adding a category the first real
  use and comparing forcings a matter of publishing another Climate input.
