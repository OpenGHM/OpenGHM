# Model parameters — architecture

How a draft sets WBM's model parameters: a schema that says which parameters exist,
what the wizard shows for them and what is allowed, and the path of a value from the
form to the init WBM reads.

**Status: built**, except section 6, which is target apart from three subsections. Built
(sections 1 to 5 and, of 6, "Switching a module on" with the dataset choices it uses, "Data `.init`
forks", and the checks before a submit): the tree file and the generated output lists, its
resolution for a WBM version with the snapshot's current values, the endpoint, the validation of
`custom_params` on save and on submit, their merge into the changes file, the wizard's Model
parameters section, switching a module on with datasets of the linked model inputs, choosing another published
dataset for a marked field of a module that is on, or for the key of a module that is itself a dataset (ADR 0046) and a published file for a marked file field, the
river network included (ADR 0047), editing a dataset as the
run's own copy (a fork), and the checks of the tree's `cross_rules` before a submit. Target (section 6
otherwise): a raster or a constant chosen from the inputs for a data field, forks of files named
inside other files, and the model-input side of the availability rule; apart from the init-based
availability filter that its own subsection marks as built, nothing in them exists, so a draft cannot
ask for any of it. The reasoning is
[ADR 0038](../decisions/0038-a-run-gets-its-init-edits-as-one-changes-file.md) and, for forks,
[ADR 0039](../decisions/0039-a-draft-edits-a-data-init-as-its-own-copy.md); what WBM
does with each value is [wbm-init.md](../reference/wbm-init.md); the draft and how it is
submitted are in [gateway.md](gateway.md#5-the-two-paths-that-leave-the-cluster) ("Jobs").

---

## 1. The tree file

Built. `web-gateway/backend/app/wbm_init/param_tree.yaml` is the wizard's form schema. It
maps about 280 init key paths. Its header is the vocabulary of every attribute, so this page
does not repeat it; what follows is what the parts are for.

| Part | Says |
|---|---|
| `code_versions` | The three WBM versions it covers, 22.1.1, 23.9.0 and 26.10.0. One tree serves all: a field, module or option that exists in some versions carries `versions`, and a default, option list or `doc` that differs is a map keyed by version. A revision of a code version (`22.1.1-r1`) reads the tree of its WBM (`tree.tree_version`) |
| `features` | Facts about a version that code needs and no node can carry, each a list of the versions it holds for, read with `tree.feature(version, name)` (a name the tree does not list raises `KeyError`): `data_init_code_name_and_ascii` (23.9.0, 26.10.0), `data_init_scale_offset_keys` (26.10.0), `livestock_direct_use` (26.10.0), `humidity_hpa` (26.10.0), `output_vars_monthly` (26.10.0) |
| `tree` | The fields, in groups; the top-level groups are the wizard's steps (section 5). A field names its init key path (`wbm`), its `type`, its tier, its default, unit and options, the rules that bound it, and one or two sentences of help |
| `cross_rules` | Checks across fields, each with an id and a level (error, warn, info): a run window, a dataset's file coverage, the drivers a PET method needs, the outputs a module needs. The gateway evaluates them before a submit (section 6, "What the gateway checks before a submit") |
| `validation` | The rules that apply to every value: unknown keys, version gating, forbidden keys, locked fields, ASCII, number form, empty values, output names. The section is documentation of the rules; the checks that run are in `validate.py` (section 4) and cover the scalar fields a draft may change |
| `availability` | The options that need datasets in the draft's model input; section 3 says how the resolved tree uses it today |

Three attributes carry the contract between the tree and the rest of the system:

- **`type`** decides the component that renders the field (section 4).
- **`editable`** says what the wizard may change. A scalar field (number, int, enum, bool01,
  string, date) that is not locked, inert, never written or owned by a draft field is
  `editable: true`; a module the init has on can be switched off (`editable: switch_off`).
  A dataset field whose `accepts` lists `number` is editable as a constant, served as
  `edit_as: "number"` (the loader derives it; the tree has no `edit_as` attribute). Other
  dataset fields, and file, column and list fields, carry no `editable`: they are shown, not
  changed. What the wizard chooses instead is served `editable: true` by the backend where the
  field is chosen: a dataset or file field the tree marks `subcategory` (section 6), and a
  column field the tree gives `column_of` (section 6, "Switching a module on").
- **`draft_field`** marks an init key an existing wizard field already owns:
  `MT_Code_Name.Run_Start` and `Run_End` (`temporal_range_start` and `temporal_range_end`),
  `Output_vars` (`variables`) and the whole `PostProcessing` block (`post_processing`, for
  now the post-processing choice owns it). Such a key is not a custom parameter.

The output-variable lists are not in the tree. `Output_vars` points to one file per version,
`web-gateway/backend/app/wbm_init/output_vars/26.10.0.txt` (323 names), `23.9.0.txt` (437) and `22.1.1.txt` (407),
generated from WBM's own `wbm.pl` and variable table by
`web-gateway/backend/scripts/gen_output_vars.py` (for 26.10.0 the per-crop suffixes come from the table's `CROP_` and `CROP_LAND_` rows, for the others from a fixed list of eight); the header of each file holds the sha256
of the two files it came from.

The tree is data, and a test checks its structure
(`web-gateway/backend/tests/test_wbm_init_tree.py`). What is allowed is decided by WBM, so a
value in the tree is a measured or code-cited one; an unmeasured default is left out and
listed as open in [wbm-init.md](../reference/wbm-init.md#open-not-established).

## 2. Who does what

| | Owns |
|---|---|
| Gateway backend | The tree; resolving it for a WBM version; reading the snapshot's init for current values; validating a draft's `custom_params`; writing the draft's period, variables, post-processing choice and custom parameters into the changes file |
| Toolkit (`openghm`) | Editing the init (the changes file, `openghm.wbm_init`): quoting, ASCII, number form, converting flat `Spinup_*` keys, creating a missing block. The toolkit checks only what makes a changes file unusable: a malformed key path, a `code_version` that is not the snapshot's, a non-ASCII value, a key that is fatal to that version |
| Wizard | Rendering the resolved tree; showing the backend's message at the field |

The toolkit never reads the tree, and the backend never writes the init: two writers of one
file would disagree about the output directory, the post-processing `Run` and `Forks`, and
the cores. The backend keeps its own reader of the init, for display, as it already does for
the post-processing settings (`web-gateway/backend/app/services/run_start.py`).

## 3. Resolving the tree for a version

Built (`web-gateway/backend/app/wbm_init/tree.py`, `reader.py`). The loader reads the file once
and keeps each version's result for the life of the process. Given the WBM version of the
draft's snapshot (`uses.modelCode.version`, 22.1.1, 23.9.0 or 26.10.0, or a revision of one such as `22.1.1-r1`; any other is refused) it:

1. drops every node whose `versions` excludes it, so on 22.1.1 there is no `Spinup.Save_Vars`,
   no `PET.Scale`, no Aquifers;
2. picks the version's side of every version-keyed map the wizard serves: `default`, `pattern`,
   `options` and `doc`, so `wbmParam.RhRt2` defaults to 0.56 on 22.1.1 and 0.2 on 23.9.0 and 26.10.0, and `wbmParam.HBV_Beta` to 3 on 26.10.0 and 60 on the others (`forms`,
   `n_values` and `options_from` are not resolved or served: the output-variable lists belong to
   the draft's variables field);
3. takes each node's effective tier (the rule is in the tree's header) and serves it as `basic`
   or `advanced`: a module's own tier is shown as `basic`, since its fields appear while the
   module is on;
4. indexes the fields and modules by init key path, for validation, and keeps the group nesting,
   for the wizard;
5. leaves out of the wizard what is `locked`, `inert`, `write: never` or owned by a
   `draft_field`, which a custom parameter may not name either, and what is not an init key
   (`ui_only` choices, command-line options, modules derived from an output name). A key left
   out as outside the version, draft-field, inert or locked is remembered with that reason, so
   that validation can say it; groups left with no children are dropped;
6. offers an option that needs datasets (`availability`, for example the PET method) only
   when the snapshot's init names them, or when it is the option the init already has. The
   init stands in for the model inputs here; reading the model inputs themselves is later work
   (section 6).

Current values come from the snapshot's init. The reader is the small one the backend
already has for post-processing, extended to the whole init, and it shares that code's fetch
and cache (`run_start.read_init_text`: a public S3 read, kept per snapshot, a failed read not tried
again for 60 s). It reads the Perl-hash dialect of the init as WBM does, with the oddities the
published inits carry ([wbm-init.md](../reference/wbm-init.md#6-writing-a-value-so-that-wbm-reads-it)),
and returns the values as strings by key path. It is tested against the toolkit's reader on every
init in the toolkit's test fixtures (14 today), the published ones among them.
`web-gateway/backend/app/services/model_parameters.py` joins the two for the endpoint and for
the draft routes, so they cannot read a snapshot differently: it gives `init_unavailable` when
the init cannot be read or parsed and `model_code_version_missing` when the snapshot names no
version the tree covers.

A key that WBM reads under two names resolves to the one that wins. An init key listed in
`aliases` (`Irrigation.SearchDist`, `Irrigation.AqfCoeff`) overrides the native key when the
init has it, so the current value is read from the alias and a change to the setting is written
to the alias the init uses. A string that stands for a block key (`Routing => 'LRR'` for
`Routing.method`) is shown as that key's current value, and its keys are editable: a change to one writes the
block (`unset` of `Routing`, `set` of `Routing.method` to the string, then the key), since the toolkit does not set a
key inside a string.

## 4. How a value moves

```
wizard field ──▶ draft: parameters.custom_params  { init key path: value }
                    │
                    ├─ PATCH /jobs/{id}   validate against the resolved tree ──▶ 422, one message per key
                    ▼
                 submit                   validate again, check the cross rules (section 6), convert to JSON types
                    │
                    ▼
                 changes file  { code_version, set: {...}, unset: [...], forks: [...] }
                    │            = the period, the variables, the post-processing choice, the custom parameters,
                    │              and the dataset copies the draft makes (section 6, "Data `.init` forks")
                    ▼
                 openghm sim run --changes   the toolkit's editor writes the staged init
```

- **Removing a key.** A field (not a module) whose `custom_params` value is `''` removes its key from the init, and
  WBM's default applies: it goes to the changes file's `unset`, not `set`. It is refused for a `required` field
  and dropped when the init has no value there; a module's `''` still switches it off, and so does an enum that
  lists `''` among its options. A code-basis draft just does not set such a field.
- **Validation** (`web-gateway/backend/app/wbm_init/validate.py`) runs on a draft's save and on
  its submit, against the tree resolved for the draft's snapshot, with one message per key. It
  refuses:
  - an unknown key, a key outside the version, and a locked, inert or draft-field key;
  - a value that is not text, is not ASCII, or is over 256 characters;
  - a value of the wrong form: a number in WBM's own form (`.5` is not one), a whole number,
    0 or 1, a real date, a choice among the options, a single line of text that fits the
    version's pattern; and a number outside the field's range or bounds;
  - an empty value, except to switch a module off or where a choice lists it (`landCollapse`);
  - a field with `edit_as: "number"` given anything but a number in WBM's form, which replaces
    its dataset with that constant in every grid cell;
  - a module that cannot be switched off, is already off, or is given a value, unless it is one
    the snapshot has off that the save switches on (section 6, "Switching a module on"), or a module
    that is on and is itself a dataset, given another dataset (section 6, "A module that is on, given
    another dataset");
  - a module switched off while the draft's output variables still need it: any variable in its
    `unlocks_outputs`, and for Glaciers any variable ending in `_pg`. The message is at the
    module's path. A PATCH checks the variables it sends, else the stored ones, and the submit
    checks the stored ones;
  - a field whose module is switched off in the same save, or is off in the snapshot and cannot be
    switched on (the message says why), and a field inside a block that the init sets from a file,
    which the gateway cannot edit;
  - a module switched on that does not set everything it requires (the message is at the module's
    path), a dataset that is not one of the linked model inputs' candidates, and one the snapshot's WBM
    version cannot read or the field's own rule refuses.

  A key whose value equals the snapshot's (the same text, or for a number the same number) is
  not a change and is dropped on save, before the rest is checked. (A field edited as a number
  is compared as a number.)
- **Typed values.** Submit sends an `int` and a `bool01` as an integer, a `number` (and a dataset
  field edited as a number) as a number,
  a module switched off as `''`, a dataset chosen from the linked model inputs as its container path (text)
  and every other value as text; a module is switched off with an
  empty value because that is how WBM reads a flag key. A setting the init holds under an
  alias is written to the alias.
- **Dataset forks** (`parameters.forks`, section 6) are checked with the same save and submit, one message
  per field path in the same `invalid_custom_params` answer (`web-gateway/backend/app/wbm_init/forks.py`).
  A submit writes each as an entry of the changes file's `forks` and sets the field's key to the copy.
- **The same changes file** is stored with the run (`simulation.json`) and re-run unchanged
  when a job continues ([ADR 0037](../decisions/0037-a-run-longer-than-one-job-continues-in-the-next.md)).

The endpoint that serves the resolved tree and the current values is
`GET /api/v1/repository/datasets/{id}/model-parameters`; its shape, and how the draft routes
answer, are in [gateway.md](gateway.md#4-where-state-lives) (drafts) and
[gateway.md](gateway.md#5-the-two-paths-that-leave-the-cluster) ("Jobs").

**A draft that starts from a WBM code version** ([ADR 0050](../decisions/0050-a-draft-can-start-from-a-wbm-code-version.md),
proposed; the backend of it is built, including the submit that runs it and its compute estimate from cells, the wizard is not). There is no snapshot init to read, so the
values and the checks read a composed one (`web-gateway/backend/app/wbm_init/compose.py`): `Loaded` comes from
`model_parameters.load_code(version)`, the tree with the values of `compose.base_init` (the locked `ID`,
`MT_Code_Name.Output_dir` and `Projection`, `Routing.method` and `Output_vars` at the tree's defaults), as a snapshot's init
is the values before the draft's changes. `compose.compose` adds the draft's period (`Run_End` always, when the draft has
one), its variables, every custom parameter and fork, and nothing else; its `changes` are the `set` of a changes file with
`"base": "empty"`, which the toolkit's `check_changes` accepts and its editor builds on an empty init
(`tests/test_wbm_compose.py` runs both). Validation is the same code: the draft's list of model inputs has no base, so every
dataset a field takes is a choice from the catalogue, and the inputs the choices read are the list. What a code basis must be
given before it can run is not a tree rule but a fixed checklist, `app/wbm_init/required.py` (`required_if` is evaluated
nowhere): `Network`, `MT_Precip.Primary`, `MT_airT.Primary` or both `airTmin` and `airTmax`, `soilAWCapacity` (the
`FieldCap` and `WiltingPoint` form is not offered), `rootingDepth`, and a period whose start begins an output file and that
lies inside the chosen forcing's common coverage as the model inputs' metadata declares it. The reads are served under the
version, `GET|POST /api/v1/repository/wbm-code/{version}/model-parameters|dataset-init|checks`
([gateway.md](gateway.md#4-where-state-lives), which also says how the submit composes and sends the init and how the estimate
is made).

## 5. What the settings page renders

Built (`web-gateway/frontend/components/workspace/model-parameters/`,
`web-gateway/frontend/lib/workspace/model-parameters.ts`, `web-gateway/frontend/lib/workspace/use-model-parameters.ts`).
**The steps are the tree's top-level groups**
([ADR 0052](../decisions/0052-the-wizards-steps-are-the-init-trees-groups-by-process.md)), in the tree's order, and the
draft is one settings page whose sections show them
([ADR 0053](../decisions/0053-the-new-snapshot-wizard-is-one-settings-page.md)): Where and When are the two halves of `region_period` (Climate sits between them), Climate
`climate`, Land surface and soil `land`, Outputs `outputs` and Compute `review`. **The tree's groups are unchanged, but the page
groups what is in them by role** ([ADR 0055](../decisions/0055-processes-and-model-parameters-are-sections-of-their-own.md)):
every process (module) of the tree is in **Processes**, wherever the tree puts it, and the calibration coefficients and the
parameters of the two process groups are in **Model parameters** (section "Processes and Model parameters" below). The steps: `region_period` (the river network and grid elevation, the run period and its calendar, spin-up), `climate`
(precipitation and temperature, evaporation with the drivers its method needs and open-water evaporation, snow, the
lapse-rate and bias corrections), `land` (soil and its runoff parameters, vegetation and canopy interception, land
cover and impervious surfaces, glaciers), `rivers_groundwater` (routing, open water, endorheic basins, aquifers and
springs), `water_use` (irrigation, water demand, reservoirs, inter-basin transfers, water rights) and `outputs` (the
output variables and the processes that output names turn on, source-water tracking by land area and the polygons it
sums over, nitrogen tracking, the output files, post-processing), then `review`, whose group holds the init's
`Comment` and `Project` (the rest of Review, the cores and the Run panel, is the page's own; the two keys are in the Changes tab, behind a button). A node sits in the group of the physical process that
reads it, once: there is no Data step and no Modules or wbmParam list, and a key's group is the top-level group that
holds it (`stepsByPath`; `customStep` in `lib/workspace/draft-checks.ts`). Where the page draws it is `placeByPath`
(`lib/workspace/placement.ts`): a key has exactly one place, a process, a coefficient, a parameter of the process groups, or
a key of the section of its own group. A backend test holds the step list and
`DRAFT_STEPS` in `lib/workspace/draft-wizard.ts` together.

A step is drawn by `ModelParametersSection` given the group's key: a white card for each group of the step (its label and help,
its parameters, datasets and processes) in the tree's order. The page has one search for all of them (Cmd/Ctrl+K,
[ADR 0056](../decisions/0056-the-init-file-tab-the-page-search-and-the-run-dialogs.md)); a section has no search or filter of its own, and, once the draft changes something in it, a **Reset all** (after
a confirmation; it takes back the section's keys and leaves the other sections'). Groups below a card are headings inside
it, not disclosures. A node is advanced when its `tier` or an ancestor's is; advanced nodes are hidden until the page's
`showAdvanced` is on, except where they hold a change, a fork or a message
(`web-gateway/frontend/lib/workspace/param-filter.ts`). The page has no switch for it: `SettingsNav` can draw one, but
`draft-settings-page.tsx` does not pass it, so the state starts off and the search (or a Fix link) to an advanced key turns it on.
The only **Show advanced** switch is the one inside a process's settings drawer, below. `locked` and `inert` fields, and the keys a draft field owns,
are not in the response at all. The run period's dates, the output variables and post-processing are the wizard's own
controls, not tree fields; the dates are the **Run period** row of When (the step's `slots`), the others come
first on Outputs.

**Where, Climate, When and Land surface and soil are drawn as rows with drawers**
([ADR 0054](../decisions/0054-the-settings-sections-are-rows-with-drawers.md)): `ModelParametersSection` is given `rows`,
and `STEP_ROWS` in `web-gateway/frontend/lib/workspace/setting-rows.ts` names, by init key path, the parameters that are
rows (the river network, run period and spin-up; precipitation, air temperature, the PET method; soil water, rooting
depth, the infiltration method). A row (`setting-row.tsx`) is the title, the value, a small line, a "was X" chip once the
draft changed it, a Required or Locked mark, and one button that opens the drawer (`setting-drawer.tsx`: a dialog with
Cancel and Apply; what is typed is staged and only Apply writes it). A row follows the tree: a path the tree lacks, or the
Show advanced hides, is not drawn, and a tier is not overridden by a row. Every other parameter the
tree places in the section is under **More settings in this section**, drawn as before; it opens by itself while something in it has a change, a message or an input to choose, and when the page's search picks a key in it. Outputs is drawn the same way (ADR
0055): its rows are the output variables, the output scaling (`wbmParam.outputScale`, a method drawer) and post-processing,
and what is left of its group (the tracking and output-file parameters) is under More settings. The output variables row
(`output-rows.tsx`) is the names chosen and a count, the snapshot's list as "was" once changed (with Reset), Required while none
is chosen, and an Edit that opens the chooser (`VariablesChooser`: search, groups that share a base, Select all and Clear) in
a drawer. On WBM 26.10.0 each chosen variable there has a Daily / Monthly choice (`Output_vars_m`, written monthly only: smaller
output): the draft's `variables` keep the daily names and the monthly ones are the `custom_params` entry `Output_vars_m`
(`lib/workspace/monthly-outputs.ts`), a name in one list and never both, and at least one stays daily because WBM needs a non-empty
`Output_vars`. A published snapshot's metadata marks the monthly ones `monthlyOnly` (`simulation.outputVariables`), and a draft of it starts with
the others as its `variables`. The backend takes that list as editable (names WBM accepts on the version, none twice, none also daily, up to 8192
characters; an output there counts for the module switch-off and process checks as a daily one does). 22.1.1 and 23.9.0 have no such key,
so the drawer offers no choice and says so. The post-processing row keeps the rule of the checkbox it replaces (not for a draft from a WBM code version; off
and without a button for an init with no post-processing block; "Not available yet" and a drawer that only explains while
climatology is not available and not already asked for).

### Processes and Model parameters

A **process** is a tree module, or one an output variable turns on (a derived process). The **Processes** section
(`components/workspace/processes/`, `lib/workspace/process-list.ts`) lists the processes that are on in the draft, one row
each: its name, the dataset it reads, the first sentence of its help, a "Changed" mark and Reset once the draft changes
something below it, a message from the backend, **Edit** when it has settings, and a trash that switches it off (the same
keys as before: `""` on the module's key and what is set below it dropped, with the copies of its datasets; a process the
draft switched on is taken back with `resetModule`). While an output variable of the draft is one the module `unlocks_outputs`
(or the one that turns a derived process on) the trash is greyed and the row says which output keeps it on and that it goes
off by removing that output; **Go to Outputs** goes there. A process the snapshot had on and the draft switched off stays as
a struck-through row with **Undo** for as long as the draft has it off, saved or not. **Edit** opens the settings of the process in a drawer
(`process-settings-drawer.tsx`): its own dataset (`Impervious`, `openWaterEvap`) and its settings, drawn with the section's
field renderers and a Show advanced switch, staged until Apply (the copies of datasets, the forks, are staged with them). The
coefficients of a process are not in it: they are rows of Model parameters.

**Add a process** opens a drawer (`processes-drawer.tsx`) that lists every process of the version, each with a state:
**On**, **Can be added** (off, and `switch_on`: everything it requires can be chosen from the model input), **Turned on by an
output** (a derived process no output of the draft matches) and **Not available yet** (off and `switch_on` false, with
`switch_on_reason`; a module with no category in the list, `switch_on_hidden`, is among them). The chips filter by state, each
with its count, and the search looks in names, init keys and what a process needs ("Needs crop area fraction and crop
parameter file", read from its required fields). Add opens the card of the process in place (`process-add-card.tsx`,
`lib/workspace/process-add.ts`): each required scalar starts at WBM's default (`switchOnModule`), each required dataset, file
or column with exactly one choice (one WBM can read) is filled in and marked "The only one published", the others are chosen
with the field's select (a dataset that takes a number also takes a constant), and a choice that sets another key (the crop
table sets `landCollapse`) says so. Nothing is written until the card's Add, which is off while something required is still
empty, and which writes everything in one change and closes the drawer. A process an output turns on offers Choose outputs.

**Model parameters** (`components/workspace/parameters/`, `lib/workspace/parameter-list.ts`) is the calibration coefficients:
every parameter the tree gives a `calibration` range (twelve for each code version today) that **applies** to the setup, as
rows with the value and unit, "was X" once changed, the init key and the usual range, and **Edit** (a drawer, staged). A
coefficient applies when its process, if it has one, is on and its `show_if` holds for what the draft chose, or when the draft
holds a value or a message for it; the ones that do not are listed under the rows with what they need. "N of M" is the count,
and the usual ranges are shown with the tree's `calibration_source`; nothing is suggested that the tree does not carry.
**All parameters · K init keys** opens a drawer (`all-parameters-drawer.tsx`) with every other key of the two groups that have no
section of their own (`rivers_groundwater`, `water_use`) that is neither a process's nor a coefficient, by the part of the model
it belongs to, with a search by name, init key or help, Show advanced (on), Changed only and Hide what does not apply; a key
that does not apply is listed dimmed with what it needs and no control. What is typed is staged; Apply writes it.

The page's badges: **N on** on Processes, **N changed** on Model parameters (**N set** for a draft from a WBM code version), **N
left** for the inputs a code-basis draft still lacks, and **Fix**. A problem with a model-parameter key links to the section of
its role (`customAnchor` in `lib/workspace/draft-checks.ts`): Processes for a process's key, Model parameters for a coefficient or
a parameter, else the section of its group (`?step=parameters` is the anchor of Model parameters; `?step=rivers_groundwater` and
`water_use` open Processes).

The derived processes (no init key; an output variable turns them on: water age, the tracking families) are not nodes of the
tree: the response carries them as `derived_modules` (`key`, `name`, `doc`, `on_if`, per code version, and for Outputs
`suggested_outputs`, `requires`, `requires_for_output` and `warn_unless`, the conditions resolved to init key paths); they are
rows of Processes, read-only, while one of the draft's output variables matches their `on_if` (`derivedModuleOn`), and are never
offered in "Add a process". They are chosen in Outputs, as a "Tracking outputs" group of the variables chooser
(`tracking-outputs.ts`): a process's `suggested_outputs` the snapshot does not list, disabled with a reason where `requires` or the
suffix's `requires_for_output` is not met, with a warning where `warn_unless` is not. A process with no `suggested_outputs` is
not offered. A module also carries `unlocks_outputs`.

**Natural-flow preset** (`natural-flow-preset.tsx`, `naturalFlowModules`, `planNaturalFlow`). Shown under the list of
the Processes section while a human water-use process is on and can be switched off (`irrigated_crops`,
`reservoirs`, `inter_basin_transfers`, `water_demand`). "Switch off human water use" switches off those that
are on in one change: for each, what its own switch writes (`switchOffModule`, or `resetModule` for a process the
draft switched on), and the copies of its datasets dropped. A process's `unlocks_outputs` that the draft still
lists would make the backend refuse the switch-off, so then the action first lists those output variables and
asks; confirming removes them from `variables` in the same change. Afterwards the section says which processes
were switched off (and which variables removed), with one Undo that restores what was set below them, their
copies and the variables. Irrigation's list holds the irrigation amounts and their splits by primary source
(`GrossIrr_*`, `IrrFlow_mm_*`, …), which hold no water without it. Tracking outputs that WBM drops without an error when Irrigation is off
(`irrigation_reuse_tracking`) are not touched.

Each field shows its label and init key, the tree's help text, its control (the unit inside a
number box), the snapshot's value when the draft changed it, WBM's default for the version when it
differs, the allowed range, and a reset that takes the key out of `custom_params`. A number with a
`calibration` range also draws the range as a bar with the snapshot's value and the draft's, and
says when the value is outside it; the range is the suggested one, shown with its source. The wizard fetches the tree once per snapshot as it opens and keeps it for the
page's life. Where the tree cannot be had (an init that cannot be read, or an error) the section
says so and offers Try again; the rest of the page is untouched, and the draft's changes are
still listed with a Remove (on the Changes tab, which also lists a change the tree has no field for). The Changes tab lists
the changed keys, one line for each step that holds a change with an Edit link to it, by the tree's label and a
readable value ("switched off", an option's label).
After submit the wizard is read-only, so the Run details card of `/workspace/<id>` lists the same
changes (`run-model-parameters.tsx`), fetching the tree only when the run changed something and
showing the init key and raw value until it arrives or where it cannot be had.
The Changes tab, the submit confirmation (`submit-summary.tsx`) and Run details draw the list with
one component (`web-gateway/frontend/components/workspace/model-parameters/change-list.tsx`) from `describeChanges`;
each keeps its own count line and frame.

The help of the page has an overview for each step and a topic for its parts
(`web-gateway/frontend/lib/workspace/wizard-help.ts`, [gateway.md](gateway.md)).

The component is chosen by `type` in one registry:

| `type` | Component | Notes |
|---|---|---|
| `number`, `int` | a number input with its unit | `range`, `min`, `max` bound it; an int rejects a fraction |
| `dataset` with `edit_as: "number"` | the same number input, with a "Constant" placeholder | emptying it puts the snapshot's dataset back; a value replaces the dataset |
| `enum` | a select | the options, labelled when `options` is a map |
| `bool01` | a switch | writes 0 or 1 |
| `string` | a text input | ASCII only, one line, and the version's `pattern` where the tree has one |
| `date` | a date input | |
| a module with `editable: switch_off` | a card with an on/off switch; switching it back on is the reset | the module the init has on; a module the snapshot has off shows no fields until it is switched on |
| a module the snapshot has off | a card with an on/off switch when the backend says it can be, else a line with the reason; switching it back off is the reset | section 6, "Switching a module on" |
| a `dataset` with `candidates` | a select of the linked model inputs' datasets in the field's unit, and a constant box beside it where the field takes a number | only in a module being switched on; one WBM cannot read, or whose data is not in the model input, is listed and disabled, its reason under the field |
| a `dataset` that is `forkable` and reads a data `.init` | the current value, read-only, with an **Edit dataset** button | opens the three values a copy may set, each with the original's value beside it, and a box that sets `Var_Scale` as the original's times a factor; section 6, "Data `.init` forks" |
| a `column` with `table_columns` | a select of the column names in the header of the table the draft chose for the field its `column_of` names, disabled with "Choose the polygons first" until it chose one; the snapshot's column of a table the draft left is listed as it is | only for a module that is on or being switched on (section 6, "Switching a module on") |
| any other `dataset`, `file`, `column`, `list`, `block`, `flag` | the current value, read-only | a module that is on is given another dataset on its own key (section 6, "A module that is on, given another dataset") |

A field the tree allows but that cannot be set now (its module is off, or a file sets the block
it is in) arrives with `editable: false` and is shown read-only. `forkable` is separate from
`editable`: the dataset a forkable field reads is not edited in place, the draft edits a copy of it. The backend's message for a key
is shown at its field; a message for a key the tree has no field for is listed with the key.

---

## 6. Later work, and what it has built so far

Target, in the order the wizard will need it, except three subsections that are built whole:
"Switching a module on" (with the candidates it needs), "Data `.init` forks" (its last bullet says what is
still target) and the checks before a submit. The part of the availability rule that the init can answer is
built too, as its subsection marks. None of it was in the mission that built sections 3 to 5.

### Dataset choices

At startup the gateway reads every snapshot's parameters and choices once in the background, one snapshot
after another (`main._warm_model_parameters`, off with `MODEL_PARAMETERS_WARMUP=false`), so the first
request does not wait for the bucket. The bucket reads share one keep-alive client
(`tree_browse._shared_client`) and `model_input.gather` runs 24 at a time.

Built for a module being switched on (next subsection): the candidates are the entries of the model
input's `datasets[]`, read once and kept (`web-gateway/backend/app/services/model_parameters.py`,
`web-gateway/backend/app/wbm_init/choices.py`), and an entry is usable when its init is in a linked model input, WBM can
read it, and the data files it names are there (below). A field is offered the entries whose unit is the field's (`unit_matches`: spelling-insensitive,
m3/sec is m3/s) and no others; the tree says nothing else about what data fits a field, so a field
with no `unit` is offered none. An init that is not there, is not a dataset (no `Code_Name`), or lacks a key WBM requires of a data init
(`Code_Name Time_Series Start_Date End_Date Var_Name Bands Projection File_Path`, and on 26.10.0 `Var_Scale` and `Var_Offset`, where an empty value is accepted but a missing key is not; a descriptor written only for the
catalogue, which aborts a run) is listed with that reason and cannot be chosen. One that on 23.9.0 or 26.10.0 (feature `data_init_code_name_and_ascii`) has a `Code_Name` that is not its file name, or a non-ASCII byte, is
offered as **repaired by a copy** (`repair` on the candidate, `disabled` null): choosing it makes a fork
that sets nothing, and a save refuses the choice without it (`Data .init forks`, below).

The data files are looked for as `dataset_file_coverage` looks for them (`cross_rules.missing_first_files`:
the `File_Path` tokens, one listing per folder, kept by `model_input`), without the run's dates, which the list
does not know. A climatology, or a dataset with no `Time_Series`, needs the files of its first date: without
them the candidate is **disabled** with "Its data file is not in the snapshot's model inputs: <path>." (said before a
repair, since a copy does not bring data). A dated dataset is judged only for a field the tree marks
`reads_first_file`, where WBM opens the dataset's first file at the start to read the grid
(`Glaciers.glMelt`, `glVolume`, and `glArea` on 23.9.0 and 26.10.0): its first file must be there, else it is disabled for that
field with that reason. For any other field a run reads the files of its own dates and the coverage check of the Run panel
judges them, with the draft's dates. The save refuses a disabled candidate with the same reason, and a
module none of whose required fields has a usable dataset is not offered. A folder that cannot be listed makes the
whole model input unread (`choices` is none), as an unreadable descriptor does.

**A module that is on, given another dataset.** A module whose own key holds a dataset (`type: dataset`, marked
`subcategory` or `category`: `openWaterEvap`, `Impervious`) and that the snapshot has on can read another one. The
wizard draws the module's dataset select under it with the snapshot's value selected (`current` of the module, served
for a module that is on; a snapshot's own value the repository does not offer is listed as "the snapshot's own"), and
the candidates are those of a field of a module that is on, below. Choosing one writes
`custom_params[<module key>] = <container path>`: it counts as one change, the Changes tab says "snapshot's dataset → chosen
(input)", a dataset of an input the draft lacks adds that input (`adds <input> to this run's model inputs`), and Reset
returns to the snapshot's value and drops an input nothing else reads. The module's switch still writes `""`. Only the
module's own key opens: its other settings keep the tree's `editable`, a module that holds a block (`Reservoirs`,
`ConnectivityNetwork`) or whose key is not marked (`MT_LAI`, `LandCover`) is only switched off (no candidates are
served for it), and a module that takes a constant (`Impervious`) accepts a number other than 0, which means off.
`validate._check` runs `_check_chosen` for it, the checks across fields run on the run's init, and the key goes into
the changes file's `set` as the path, which the toolkit's editor writes as it writes any key.

**A field of a module that is on** is offered datasets when the tree marks it with the subcategory that fits it
(`subcategory: "<label>"`, [ADR 0046](../decisions/0046-a-draft-chooses-its-datasets-and-its-model-inputs-follow.md);
the label is checked against the model-input category list, which `just codegen` copies to
`web-gateway/backend/app/models/generated/categories.json`, and a label with labels under it matches them all). **The matching rule**
(`categories.fits`, `tree.fits`): in UNH's scheme a dataset's category is required and its subcategory optional, so a dataset
fits a marked field when its subcategory is the field's label or under it, **or** when it has no subcategory and its category is the
label's top-level one. A dataset with another subcategory never fits, and the unit still decides. A dataset with no subcategory
says only its category, which holds many quantities (evaporation and wind speed are both `Climate`), so it fits only a field that
states a `unit` and the dataset has that unit. A node the list has no label for takes `category: <Top>` in place of
`subcategory` (a data `.init` only, with a `unit`): `openWaterEvap` is `category: Climate`, `unit: mm/day`. File fields (below) are
narrower: a descriptor with no subcategory fits only a field marked with its own category label (`categories.fits_file`; the
`Masks`), so the Crops input's `*_awCap_av` tables, which have no subcategory and which no field reads, are offered nowhere. The marked fields are the
forcing (`MT_Precip`, `MT_airT` and its min and max, wind, humidity, cloud fraction, albedo, the two elevations of
`lapseDownscale`), the soil (`soilAWCapacity`, `FieldCap`, `WiltingPoint`, `rootingDepth`), `canopyHt`,
`openWater.fracOpenWater`, `Impervious`, the three Glaciers datasets and `WaterDemand.PopDensity`. The candidates are the datasets of that subcategory in every model input the
catalogue holds, linked or not (`model_parameters.read_catalogue`; an unlinked input's files are read through its own
`Source`), whose unit is the unit of the dataset the field reads now, else the tree's `unit`; a candidate that declares no unit fits. Each carries, beside the
switch-on keys, its `model_input` (id, name, category), `subcategory`, `temporal_coverage`, `spatial_coverage` (`{north, south, east, west}`, else null: the extent the model input declares for a dataset, the `networks[]` entry's own box for a river network, null when the entry states none), `current` and `linked`,
and the switch-on rules for files and the 23.9.0 / 26.10.0 repair apply. A save takes a candidate that is not disabled (with its
repair fork when it needs one) and refuses any other value at the field; a candidate of an unlinked input adds that
input to the draft's list ([gateway.md](gateway.md), the draft's model inputs). The checks judge coverage with the
chosen dataset: the v2 tutorial runs to 2016 only with both climate fields on the 1980-2024 descriptors.

**Each dataset is chosen once, on its own row in the step of the process that reads it** (there is no Data step).
On Where, Climate and Land surface and soil a dataset is a row (`setting-dataset-row.tsx`): the dataset's plain
name under a plain title ("Precipitation"), one line ("Daily · mm/day · covers 2000–2015", "Climatology · mm/day" for a
climatology) and a slim bar of the dataset's coverage with the run period over it; a dataset that does not cover the run
says where it starts or ends, in the warning colour, and a changed one says "was" what the snapshot had. The river
network and the climate datasets elsewhere in the tree (`presentedAsRow` in `web-gateway/frontend/lib/workspace/data-view.ts`)
keep the older dataset row (`dataset-row.tsx`, with Details and Edit dataset). Change or Choose opens the dataset drawer
(`dataset-picker.tsx`, one for every marked dataset or file): a card for each candidate, by model input, linked first, those
that cover the run period before those that do not, with badges (In this snapshot, Longer declared period), its declared
period as a bar on one axis for all of them, and the file it is read from; one of another input says it adds that
input; a field that takes a number also offers a constant. The init key is under the drawer's title, and a data `.init`
can be copied for the run and its values edited there (Edit dataset, ADR 0039): the choice, the copy and the way back to
the snapshot's dataset are staged and written together by Apply (`applyChoice`). Every other marked dataset or file
(canopy, crops, glaciers, reservoirs, the polygons) is the tree's own field row with a select of the candidates, in its
group or in its process's card; a file chosen there sets the file it is paired with (`chooseFile`). A choice is a `custom_params` entry, and a fork on the field is dropped when another dataset is chosen
(`chooseChange`, `resetChange`). A field that needs a choice (a river network, precipitation and air temperature, soil
and rooting depth in a draft from a WBM code version) is marked Required, with what the checklist said under it, and
counts in its section's "N left" badge and keeps the Run panel from being ready; the air temperature of such a draft is a mean or a minimum and a maximum, chosen above its
fields. A field that reads a dataset of a model input the run no longer uses says so under it. Precipitation and air
temperature from different inputs is a note on Climate. While the parameter tree loads a section is a skeleton, and a
failure offers to try again. The run's model inputs are on the **Changes** tab, closed ("Model inputs (N)": added and replacing
ones marked, and a swap to another input of a category when the catalogue holds one), with a note when the list is not
the snapshot's (the run builds its own spool). The wizard previews the server's list rules for an
unsaved draft (`web-gateway/frontend/lib/workspace/dataset-choices.ts`) and sends the list with the checks,
the published answer and the parameters. The Changes tab, the submit confirmation and the job page write a choice as
"<old> → <new> (<input>)" and list the model inputs when they differ from the snapshot's.

**A file field** (a `dataset` that takes a raster and no data `.init`, or a `file`) is marked the same way
([ADR 0047](../decisions/0047-a-draft-chooses-the-files-its-file-fields-read-the-network-included.md)): `Network`
(Digital river network flow direction), `Runoff_mask.maskFile` and `attFile` (Masks, paired by `pair`),
`Runoff_mask.basinIDFile` (Digital river network basin ID) and `Irrigation.CropParFile` (Crop parameter file).
The wizard presents them by what they are: `Network` is the **Region** (its candidate's name without a
trailing "flow direction"), with the basin IDs as a line under it that can be changed; the mask and its table
are one **Aggregation polygons** row on Output; the crop file is a row under Crops.
Its candidates are built from the descriptors whose subcategory, else category, is the label
(`model_parameters._file_candidates`, kept apart in `Choices.files`): the descriptor's `File_Path` entry of the
field's kind (a raster: `.tif .tiff .asc .ascii .nc .nc4 .grd .img`; a table: `.csv .txt`), valued by its
container path, with `kind` and, for a paired field, `with` (the partner's path and value). The keys WBM requires
of a data `.init` are not asked of the descriptor, which WBM never opens; a candidate whose file is not in its
input is disabled. A paired field is offered only descriptors that name a file of each kind, and a save must set
the pair from one descriptor (`validate._unpaired`). The inputs follow as for a dataset. Another `Network` builds
its own spool on the first run and keeps the snapshot's compute request, which the wizard says is not estimated
for another network; a snapshot published from it takes `simulation.spatialCoverage` and `resolution` from the
network's `networks[]` entry, and is refused when that entry states neither (`publish.network_entry`). The
rows of a file show its name and file name, with no coverage bar and no fork; every file is chosen on its own row, and
choosing one half of a pair sets the other.

The rest of this subsection is still target: choosing a raster or a constant from the inputs for a data field, and
finding a path by its suffix.

A `dataset` field with `accepts: [init]` points to a data `.init` (the dataset descriptor
[wbm-init.md](../reference/wbm-init.md#8-dataset-descriptors-data-init-files) describes).
Choosing another one means offering the entries of the draft's model input: the datasets of
its `metadata.json` (`datasets[]`: `code`, `init`, `timeSeries`, `temporalCoverage`) and its
networks (`networks[].file`). An entry is offered only when its init, and every file the init
points to, exists in that model input. `Code_Name` is not unique within a model input, so a
dataset is keyed by the path of its init.

The value kinds a field takes are the `accepts` list, and a value is classified by its form:

| Kind | Form | Accepted as |
|---|---|---|
| netcdf layer | `NETCDF:<file>:<layer>` | raster |
| template | contains `_YEAR_`, `_MONTH_` or `_DAY_` | path only; expanded to check every file |
| data init | ends in `.init` | init |
| raster | `.tif`, `.tiff`, `.asc`, `.ascii`, `.nc`, `.nc4`, `.grd`, `.img` | raster |
| table | `.csv`, `.txt` | file |
| folder | `/wbm/...` with no extension | path only |
| constant | a number, or a string without `/` | number |

Every reference is under `/wbm/data/`, `/wbm/data_init/` or `/wbm/wbm_init/`. A path that
does not exist as written is looked up inside the same model input by the longest shared
path suffix; a tie is an error and a hit is a warning with the corrected path. Magic-Table
IDs and the `DEFAULT` keyword are never offered: no model input has the files they need.

### Physical bounds

A field gets `min`, `max` or `range` in `param_tree.yaml` only when its meaning fixes it; the backend check and
the frontend input both read it from the resolved tree, so each bound is stated once. The reasons below were
checked against `images/wbm-tools-lite/wbm/model/wbm.pl` and `RIMS/WBM.pm`
(`web-gateway/backend/tests/test_wbm_physical_bounds.py`). A bound is inclusive: the tree has no "greater than".

| Key | Bound | Reason |
|---|---|---|
| `Routing.velocity` | at least 0 | A speed. WBM divides the reach length by it (`$flowCoeff = 1/(1 + $dL*3600/$flowSpeed/$dt)`), so 0 is allowed here but stops routing |
| `rootingDepth` | 0 to 100000 mm | A depth. WBM multiplies it by the available-water fraction and clips the product at 0 (`awCap`, "Must be positive"), so a negative value was silently the same as 0. The upper end (100 m, past the deepest roots recorded) only stops a typo such as 1e9 mm; no document gives one |
| `Irrigation.IrrSearchDist`, `Reservoirs.search_dist`, `DIN.WWTP.search_dist` | at least 0 | A distance in km, floored to whole cells (`wbm.pl`); the irrigation search runs only for a distance above 0, so a negative value silently searched nothing |
| `Irrigation.ricePaddyDepth` | at least 0 | A depth in mm: `ricePaddyDepth * riceMask - storage` is the flooding needed, so a negative depth drains the paddy |
| `wbmParam.endorheicBuffer` | at least 0 | A distance in km; WBM takes it down to whole cells, at least one, so a negative value only hid an error |
| `wbmParam.groundWatBETA` | at least 0 | A release rate: `baseFlow = storage * beta` is taken out of groundwater, so a negative value would add water from nothing. No upper bound: see below |
| `DIN.luSub`, `DIN.luAgr` | 0 to 1 | Land-use fractions; WBM multiplies them by 100 to percent (`wbm.pl`, DIN block) |
| `Impervious` (a constant) | 0 to 1 | The fraction of a cell that sheds its water as runoff; 0 means the module is off. A `range` on the module bounds its constant, which the tree serves on the module like a field's |

One fraction is held by a cross rule (it reads two keys, not one): `din_land_fractions_sum` (error) refuses constant
`DIN.luSub` and `DIN.luAgr` that add to more than 1, being shares of the same cell.

Left without a bound: the upper end of `wbmParam.groundWatBETA`. It is a per-day share of the storage, and a value
above 1 per day removes more than the storage holds, but WBM has no clip there and the sub-daily step
(`$subDf`) scales it; whether values above 1 are meaningful is for UNH.

### Data `.init` forks

Built (mission `2026-10-24-data-init-forks`, [ADR 0039](../decisions/0039-a-draft-edits-a-data-init-as-its-own-copy.md)).
A data `.init` is shared (`merra2_prectotcorr_d.init` is used by three run inits of the Wyoming snapshot),
and a published model input is read-only, so a draft edits one as its own copy. The gateway keeps the edit
and never the file; the run's toolkit makes the copy.

- **What the draft holds.** `parameters.forks`: per fork, `{path, original, set}`: the init key of the field
  that reads the dataset (or of a module that is itself one), the data `.init` it reads, and the values to
  set. At most one per field. Only `Var_Scale`, `Var_Offset` and `Units` can be set (as text; `Code_Name` and
  ASCII are fixed by the toolkit, and the dates, `File_Path` and the rest are not the draft's to change). An
  empty `set` is a repair.
- **The copy's name.** `<original basename>__<8 hex>.init` under `/wbm/wbm_init/datasets/`, the 8 hex being
  the start of a hash of the original's path and the values set (numbers as numbers, so `1.1` and `1.10` are
  one edit). The same edit has the same name, another value another: the spool cache variant hashes every
  `.init` a run init names, so a fork is never edited in place. The folder name is the gateway's convention.
- **Validation** (save and submit, `forks.validate`, then `forks.check_originals`). The field takes a data
  `.init`, its modules are on (or the same save switches them on with the dataset), no block above it is a
  file, and `original` is the dataset the field reads in this draft: its value in the init, or the one the
  draft chooses for a module it switches on. A field that holds a constant number is not forked. Values:
  `Var_Scale` and `Var_Offset` in WBM's number form (and `Var_Scale` not 0, which WBM reads as 1), `Units` one
  line of ASCII, an empty value is refused (leave it out). The original must be in a linked model input and have a
  `Code_Name`; a model input that cannot be read refuses nothing, the toolkit checks again.
- **Submit.** The changes file gets `forks: [{from, to, set}]`, one entry per distinct copy, and the field's key
  (the alias the init uses) in `set` is the copy's path: a fork does not repoint the run init by itself.
- **Repair.** A switch-on candidate disabled only for its `Code_Name` or a non-ASCII byte is chosen with an
  empty fork (the wizard makes it); a save refuses the choice without one.
- **The checks before a submit** read the copy as the run will: the field still names the original, so the
  dates and files coverage reads are the original's (a copy cannot change them), and the unit rules read the
  copy's `Units`.
- **What the wizard shows.** A `forkable` field that reads a data `.init` has **Edit dataset**: `Var_Scale`,
  `Var_Offset` and `Units`, each with the original's value beside it (`GET .../dataset-init?path=`), a Reset
  that drops the fork. The Changes tab, the submit confirmation and the job page say "copy of
  `<original file>`, Var_Scale 95040".
- **Not built.** A fork of a file named inside another file (the `Irrigation.CropParFile` CSV, a reservoir
  block file): editing `Merra_irrigationGross_Freq_dc.init` would fork the reservoir block file that names it,
  and editing any of the 13 data inits of the CSV would fork the CSV; the gateway refuses to fork what the run
  init does not name directly. Editing the dates, `File_Path` or other keys of a descriptor, and tables and
  block files brought by a draft.

The fuller data-init editor (target, not built: the wizard edits three values today) would show a descriptor in four groups: source (`File_Path`,
`Var_Name`, `Bands`, `Projection`, `Processing`), time (`Time_Series`, `Start_Date`,
`End_Date`), units and conversion (`Units`, `Orig_Units`, `Var_Scale`, `Var_Offset`, `Round`)
and description (`Code_Name`, locked, and the descriptive keys), with these checks:

| Level | Check |
|---|---|
| error | the required keys exist (an empty value is fine); `Time_Series` is one of the forms; `File_Path` is not empty; `Var_Scale` and `Var_Offset` are numbers or blank. A dataset's date and file coverage is the `dataset_file_coverage` rule of the tree |
| error | on 23.9.0 and 26.10.0, `Code_Name` equals the file name and the file has no non-ASCII byte |
| error | on 26.10.0, the keys `Var_Scale` and `Var_Offset` exist (rule `data_init_scale_offset_keys`) |
| warn | `Time_Series` is empty; `Var_Scale` is 0 (WBM reads 1); a `*_clim` dataset uses `_YEAR_`; `Projection` differs from the run's; a referenced file is not in the snapshot's model inputs; two datasets share a `Code_Name`; a time series sits in a field that samples one date |

### Switching a module on

Built. A module the snapshot's init has off and the tree lets the wizard switch (`editable:
switch_off`) is **offered** when everything its `required` children need can be given
(`tree.switch_on_decisions`):

| A required child that is | Can be given when |
|---|---|
| a scalar (number, int, enum, bool01, string, date) | the tree has a `default` for it: it starts there. One WBM has no default for (`Aquifers.Type`) cannot |
| a `dataset` that accepts `number` | always: it is a constant the person types (no default is needed) |
| any other `dataset` that accepts `init` | the tree states `fit: unit` for it and a usable dataset in the field's `unit` (a volume per pixel is a volume) is in the linked model inputs **or in another input of the catalogue** (`Choices.for_unit`: the linked inputs' first, then the catalogue's, which are only of the field's `subcategory` and under it; choosing one of those adds its input to the draft, [ADR 0046](../decisions/0046-a-draft-chooses-its-datasets-and-its-model-inputs-follow.md) section 2). Without `fit` the tree does not say which dataset fits, whatever the unit: the field cannot be given and the module says so |
| a `file`, or a `dataset` that takes no `init` (a raster), that the tree marks `subcategory` | a file of that label can be chosen ([ADR 0047](../decisions/0047-a-draft-chooses-the-files-its-file-fields-read-the-network-included.md)): `choices.files`, the files of the descriptors of every published model input, holds one of the field's kind that can be used (its file is in its input; a paired field needs both files of one descriptor). With none, the module is not offered and says `no usable file labelled '<label>'`. Such required children today: `Irrigation.CropParFile` (label "Crop parameter file") and the polygon pair of `Runoff_mask` (`maskFile` and `attFile`, label "Masks", one descriptor for both) |
| a `column` the tree gives `column_of` (a `type: file` field marked `subcategory`, whose header names the columns) | a table of the field `column_of` names that can be used (as for a file above) has a header the gateway could read, with at least one column name (`table_header`, below). With none the module is not offered and says `a column of a table the model inputs do not have, or whose header cannot be read`, with the table and why when the header was unreadable. Today `Runoff_mask.colID` and `colName` |
| a `column` with no `column_of`, a `list`, or a `file` or raster the tree does not mark | never: the module is not offered (Reservoirs, ConnectivityNetwork, WaterDemand) |

Two attributes of the tree decide before the table. `fit` is what states which datasets fit a field: its
only value today is `unit` (datasets in the field's unit), set on the three glacier datasets and on
`Impervious`; a field or module without it is offered no dataset, which is the general form of "the tree does
not say which dataset fits" (a richer statement, a name or `Code_Name` pattern, would be a second value).
`same_grid` names the dataset fields of a module that a code version needs on one grid: `Glaciers` for 23.9.0
and 26.10.0, which stop at the start when the cell sizes of `glMelt` and `glArea`, or of `glMelt` and `glVolume`,
differ ([wbm-init.md](../reference/wbm-init.md#open-not-established); 22.1.1 has no such check, and 26.10.0 is
listed on the strength of its code, not of a run). It does not decide whether the module is offered: the module is
decided like any other, and the grids are judged before a submit (`same_grid_datasets` and `same_grid_unread`, below).

**A module is offered exactly when the catalogue has its data.** Built 2026-11-28. The decision (`tree.switch_on_decisions`,
`_lacks`) asks the repository, never the tree, whether a module can be switched on: every required child, and the
module itself when its own key is the value, that the tree marks with a `subcategory` needs a usable candidate of that label
in the linked inputs or the catalogue (a dataset descriptor, a file, or for `accepts: [block]` a descriptor that holds the
module's block); with one for each, the module is offered, and with the descriptors of the label added to a model input of the
catalogue it is offered with no change to the tree or the code (`tests/test_wbm_catalogue_driven_switch_on.py`). A required dataset
that takes a number and carries no `fit: unit` mark is satisfied by a constant only while it has no label; `Impervious`
(`fit: unit`) and DIN's two fractions keep their constants. What the repository lacks is said in plain words from the
labels: "The repository has no 'Population density' dataset, no 'Per capita domestic water demand' dataset ... and no
usable 'Livestock water use' table yet.", with "What it has cannot be used: ..." and the reasons of the descriptors it does have.
A child with no label (the tree cannot say where it is read from) is said as "It reads <label>, which the repository's dataset
categories have no label for yet": that is a spec change (a label in `schemas/model-input-spec/categories/1.0.0.json`), not data.

| Module (init key) | Reads, by subcategory | In the repository on 2026-11-28 |
|---|---|---|
| `Reservoirs` | the block descriptor "Reservoirs" (`type: file`, `accepts: [block]`; its table columns from the module's `column` children) | yes: Hydroinfrastructure `HydConDams_Global_v2.0.init` |
| `ConnectivityNetwork` | the block descriptor "Inter-basin transfers" (same mechanism) | no descriptor |
| `WaterDemand` | "Population density"; "Per capita domestic water demand"; "Per capita industrial water demand"; a table "Livestock water use" (26.10.0 also takes two "Livestock water use" rasters, optional here) | none of them |
| `lapseDownscale` | "Elevation of climate input data"; "Digital river network elevation" | none |
| `snowBands` (a flag) | "Digital river network sub-grid scale elevation distribution"; even with data the wizard cannot arrange the band files beside the network, and says so | none |
| `Glaciers`, `Irrigation`, `Runoff_mask` | as above | yes |
| `Impervious` | "Impervious surfaces" datasets in fraction, or a constant | constant only |
| `openWaterEvap` | a Climate dataset with no subcategory in mm/day (`category: Climate`; `merra2_evwater_dc`, at `climate/evwater/`, not under `data_init/`) | yes: Climate `merra2_evwater_dc` |
| `MT_LAI`, `openWater` (`MaskDataset`), `LandCover` (a table with a `Description` column), `Springs` | what the category list has no label for: leaf area index; a land-cover index; a land-cover table; a springs table | not offerable |
| `Aquifers` | `Aquifers.Type` has no WBM default and each type reads data with no label (a parameter file; DEM, network DEM and thickness grids) | not offerable |
| `USGS` | a gauge table; the tree does not let the wizard switch it | not offerable |

**Modules with no category are hidden.** The category list is UNH's (`schemas/model-input-spec/categories/1.0.0.json`); the
gateway does not add labels to it. A module whose data has no label there carries `no_category: true` in the tree: it is
never offered (`switch_on` false, the reason says what it reads), it is served with `switch_on_hidden: true` while the snapshot has
it off, and the wizard does not draw its row while the draft has it off (a module the snapshot has on, or the draft
switched on, is drawn as any module). Today these are `MT_LAI` (leaf area index), `openWater`, `LandCover` (a land-cover table), `Springs` (a springs table), `Aquifers` (parameter table, ID map, DEM, thickness
grids; `Aquifers.Type` also has no WBM default) and `USGS` (a gauge table; the tree does not let the wizard switch it). `openWater` is
partly labelled: WBM needs `MaskDataset` or `fracOpenWater` (wbm.pl:838-839), and `fracOpenWater` already fits "Open water
areas"; only `MaskDataset`, the land-cover index map the tree requires, has no label. A module leaves the list when UNH adds a
label for what it reads: the label goes in the category list, the module's children get `subcategory` marks and the module
loses `no_category`, and it is then data-driven like the next group. Modules whose labels exist but whose data the catalogue lacks
stay visible and refused with the plain-words reason: `ConnectivityNetwork` (Inter-basin transfers), `WaterDemand` (Population
density, Per capita domestic and industrial water demand, Livestock water use), `lapseDownscale` (Elevation of climate input
data, Digital river network elevation) and `snowBands` (Digital river network sub-grid scale elevation distribution). What UNH
is asked for each is in `scratch/2026-11-28-unh-requests/modules.json`.

**A module with several forms of its block** (`Runoff_mask`: the polygon form or the sub-pixel form) has its required
children in groups with a `show_if`, which `module_requirements` leaves out, since they belong to a form. The wizard
switches such a module on in one form only, which the tree names with `switch_on_form` (`polygon`): the required
children of that group count as the module's own for the decision and for the save (`switch_on_requirements`), and
`module_on_has_value`, which judges a module that is on in any form, still does not. For `Runoff_mask` they are
`maskFile`, `attFile` (WBM stops without both, wbm.pl:5154-5156 in 26.10.0) and the two columns; `basinIDFile` is
optional (wbm.pl:5166, "exists and true") and is not required.

When a file field of a module being switched on is chosen from the files of its label, it is written like any
other field of the module: `custom_params[<its path>]` is the file's container path, a save accepts only a
file the field is offered (`validate._check_chosen`, with `_unpaired` for a pair), the module is then on for
`module_on_has_value`, and the input the file is in joins the draft's list as for any chosen dataset. The wizard
shows such a field, which the snapshot has no file for, as a choice on its own row; a file field of a module that
has a file is changed on the module's card too, and any other file field that has one on Data.

**A dataset field the tree marks `subcategory` and gives no `fit`** is offered, while its module is being switched on,
the datasets of that subcategory and under it (`tree.chosen_by_label`, `offered_candidates`): those of the linked
inputs and of the catalogue's, each in the field's `unit` or declaring none (`unit_fits`), and a save accepts only one
of them (`validate._check_dataset`). It is what a field of a module that is already on is offered
(`field_choices`), so a module is chosen from before and after it is on alike; it needs no `fit` because the
subcategory already says which datasets fit, where `fit: unit` offers every dataset of the unit. The decision to offer
the module does not change: such a field that is required and takes no number still needs `fit: unit` (`_lacks`).
**Irrigated Crops** (`Irrigation`) is the module that has it: every code-basis draft, and v2, is offered it with these
choices, each from the Crops input (category Crops, id `fbf1305f`), which the save links to the draft once, whichever
of them is chosen first:

| Field | Chosen from (subcategory) | Note |
|---|---|---|
| `Irrigation.CropParFile` | files of "Crop parameter file" (the CSV), required | ADR 0047 |
| `Irrigation.CropAreaFrac` | "Total cropland area", `mirca_cropAreaFraction.init` or `crop_area_fraction.init`, in fraction; or a constant | required; `CropAreaFracPatch` (advanced) is offered the same |
| `Irrigation.IrrEfficiency` | "Irrigation efficiency", `irrEfficiency.init` | an init or a raster, never a constant; judged by `irrigation_efficiency` unless `IrrTechApplicationFile` is set. The tree gives it no `unit`: WBM reads percent (clip at 10, divide by 100, wbm.pl:2684-2686) while the descriptor's `Units` say `fraction`, and a `unit` would hide the only dataset |
| `Irrigation.SW_GW_ratio` | "Surface water:groundwater irrigation ratio", `FAO_SWGW_ratio_mod.init` | optional; a climatology, as WBM requires (it cannot be a time series) |
| `Irrigation.ricePercolation` | "Rice percolation rate", `rice_percolationRate.init`, in mm/day | optional |

**The crop table and Land cover aggregation.** WBM takes the crops of the table by its `Group` column and the init key
`landCollapse`: empty or `dominant` reads the groups `Irrigated` and `Rainfed`, `average` reads `Irrigated_av` and
`Rainfed_av`, and it stops with "No crops initialized" when it finds neither (measured: SLURM 22443769; the same code in
all three versions). The published `MIRCA2000_average_landCoverParameters.csv` has only `Irrigated_av`, `Rainfed_av` and
`Fallow`, so Irrigation needs `landCollapse` `average`. The gateway ties the two: the tree gives the crop table field
`groups_set: landCollapse`, the served candidate reads the table's groups (one ranged `GET`, `table_header.read_groups`)
and, when they are the `_av` ones only, carries `with: {landCollapse: average}`, so choosing the file sets the setting
in the same change as a paired file sets its partner (the wizard's `chooseFile`; Reset on the file takes it back). The
field Land cover aggregation is `basic` (it was `advanced`) and is a field of the Land surface and soil step (`land.land_cover`), not on the Irrigation
card; the file's own help says what choosing it sets. The cross rule `irrigation_crop_groups` (error, all versions) reads the
chosen table's groups the way `read_land_param` does and refuses a table that has neither group the draft's
setting looks for, naming the groups the file has, the ones WBM looks for and the fix (set it to average, leave it
empty, or choose another table); `irrigation_crop_groups_unread` (warn) says a table could not be read (not ASCII, no
`Group` column, an unreadable file) or was read only to its first 256 KiB. `LandCover` is not covered: it reads another
file, by a `Description` column, and collapses by its own parameters.

**A module whose key is a descriptor's path** (`Reservoirs`, tree `type: file`, `accepts: [block]`, `subcategory: "Reservoirs"`).
WBM reads such a key as a block or as the path of an init that holds it (`read_param_str`, RIMS/WBM.pm 417-428), and every
published snapshot, UNH's `Wyoming_tracking.init` included, writes `Reservoirs => '/wbm/data_init/dams/HydConDams_Global_v2.0.init'`.
The wizard writes exactly that: the module is offered when the repository holds a descriptor labelled "Reservoirs" that
WBM can use, the Model card shows it as a choice (label "Dam database", the dam descriptor of the Hydroinfrastructure input,
`kind: block` in the candidates), and the save sets `custom_params.Reservoirs` to the descriptor's container path and adds
its input to the draft's list. Nothing is written beside it: the settings below the module (`File`, `SkipLines`, the column
names, `IrrFrequency`, ...) are the descriptor's, served as neither editable nor required, and a save that sets one while the
module is switched on is refused. Each block candidate carries `block`, the descriptor's top-level text keys, and the
process drawer lists those the tree names, under the tree's labels and read-only, for the descriptor the draft chose. A
module that is on is served no candidates (it is switched off, not given another descriptor) and carries `block` itself,
`{name, values}` of the descriptor its key names, when that descriptor is among the files read. A descriptor is a usable candidate when its block has `File` and `SkipLines`, the table
`File` names is in the descriptor's own input, `SkipLines` is a whole number, and the table's header (read after `SkipLines`
lines, and not as ASCII, since WBM reads this table with `CHECK_ASCII => 0`) has a column for each name the block gives to `ID`,
`Lon`, `Lat`, `CatchArea`, `Capacity`, `Area`, `StartYear`, `EndYear` and `Purpose`; WBM looks each up by `$$header{name}`
and reads the first column for a name it does not find (RIMS/WBM.pm 3318-3400), so the cross rule `block_table_columns` (error)
says so before a run, for a descriptor of a snapshot too. The module's reason, when no descriptor can be used, names why the
descriptors cannot. The block's `IrrFrequency` dataset comes with the same input and is judged by the coverage rule; it is not
offered a choice of its own, because a block that comes from a file is not edited. The dam descriptor is the Hydroinfrastructure
input's `data_init/dams/HydConDams_Global_v2.0.init`; its `Merra_irrigationGross_Freq_dc.init` (subcategory "Irrigation
frequency") is the one the descriptor names. Checked 2026-11-28 through the running backend
(`POST .../wbm-code/26.10.0/checks`, Wyoming, 2000-01-01..31, `Spinup.Loops` 0, Climate, Soil, Digital river network and
Hydroinfrastructure listed, `Reservoirs` = the descriptor): no error; without Hydroinfrastructure in the list the descriptor is
"not in the snapshot's model inputs".

Switching the module on with the file alone passes the checks only when a crop area and an efficiency follow
(`module_on_has_value`, `irrigation_efficiency`): the Run panel says what is missing. Checked 2026-11-28 through the
running backend (`POST .../wbm-code/26.10.0/checks`, Wyoming, MERRA2, 2000-01-01..31, `Spinup.Loops` 0, the four inputs
Climate, Crops, Soil and Digital river network listed, `Irrigation.CropParFile`, `CropAreaFrac` =
`mirca_cropAreaFraction.init` and `IrrEfficiency` = `irrEfficiency.init` chosen): no error. With the Crops input left out of the list the same draft is refused with `not in the snapshot's model inputs`.

A module that is itself the value (`openWaterEvap`, `Impervious`, `MT_LAI`) follows the same rules with
its own `unit`, `fit` and `accepts`; a `file` module (Springs, LandCover) and a `flag` that needs
files beside the network (`snowBands`) are not. A `required_if` child is not judged: it holds only for
a form the wizard does not offer. A module whose model input cannot be read is not offered when it
needs a dataset, and says so; one that is given by constants needs no model input. Computed 2026-11-27 with the
gateway's code against the seven published model inputs on Anvil S3 (not a test: `Choices` read from the real
`metadata.json` and descriptors), the modules offered are: on Wyoming and Global (22.1.1), Impervious (the fraction
datasets, or a constant) and DIN (constants for its two land-use fractions); on v2 the same two and Irrigation, whose
crop parameter file, crop area and efficiency are the Crops input's, which v2 does not link (the save adds the input to the draft's
list; the choices are in the table above). Those were computed with the linked inputs' datasets alone. A module is now also offered the catalogue's
datasets (above): Glaciers is offered on every snapshot and code-basis draft while the catalogue holds the Glaciers
input, and choosing its datasets adds that input. Checked 2026-11-28 through the running backend on a fresh draft
from 26.10.0 (no linked input) with the local database catalogue, which holds the published Glaciers input:
`Glaciers.switch_on` is true, `glMelt` is offered the two melt datasets and `glArea` the four area datasets
(the 1 km one and the 6-minute one among them), each `linked: false` and adding "WBM Ancillary Data: Glaciers". openWater, MT_LAI and lapseDownscale have no `fit`;
the rest need a column that names no table, a list, or a file the tree does not mark. Not computed: the same answer through the running
backend with its database catalogue; the local catalogue may hold other inputs.

- **What is served.** `GET .../model-parameters` gives such a module `switch_on` (true or false),
  `switch_on_reason` (the sentence the card shows when it is false) and, for a module that is itself
  a dataset, `candidates`. Every field has `required`, and a `dataset` field of an offered module has
  `candidates`: `{value (the container path), name, code, time_series, unit, disabled, repair, model_input, subcategory,
  temporal_coverage, spatial_coverage, current, linked}`, the input the dataset is in (`model_input`) and whether the snapshot links it
  (`linked`; else a choice adds it); the linked inputs' datasets come first. `disabled` being the reason or null (an init WBM cannot read, a Units rule, a data file missing from the model
  input) and `repair` what a copy repairs or null, listed only for a field with a `unit` (a module that is itself
  a dataset also has `edit_as`, `"number"` where it takes a constant). The tree's attribute
  `unit_contains` (`Glaciers.glArea`, on 23.9.0 and 26.10.0: `frac`) is the field's own rule: a dataset whose
  Units lack it is disabled for that field (a field in fractions is offered datasets whose Units
  already contain it, so it is a second line of defence). The endpoint reads the linked model inputs' datasets and, from the catalogue, those of the subcategories the
  tree marks; a model input that cannot be read is no failure.
- **Columns.** A `column` field the tree gives `column_of: <init path of a table file field>` is chosen among the
  column names in the header of the table the draft chose for that field. WBM finds such a column by the name in the
  table's header line, not by position (`read_table_hash`, `R:287-301`; wbm.pl:5159 and 5178 in 26.10.0, W:4900 and 4917
  in 23.9.0, W(22):4394 and 4411 in 22.1.1: `Runoff_mask.colID` is the key of the attribute hash, `colName` the column read
  for each polygon's name). `app.wbm_init.table_header` reads the first line the way `read_table` does (`R:197-257`, the
  same code in the three versions apart from the ASCII check): the head of the file only (the first 64 KiB, one ranged
  `GET`, kept like the other reads of `model_input`); leading blanks and the first carriage return removed and trailing
  white space trimmed; a tab as separator when the line has one, else a comma, never blanks (WBM is not told another
  separator for these tables, so a table whose columns are separated by blanks is one column named by the whole line); a
  cell is a text in double quotes straight after the separator, or the text up to the next separator, trimmed; a
  repeated name stops WBM (`Duplicate header name`) and a byte that is not ASCII (a byte-order mark too) stops 23.9.0
  and 26.10.0 (`check_ascii_file`), so such a table gets no columns and a reason (22.1.1 has no ASCII check, so there the
  gateway is stricter than WBM; no published table has a non-ASCII byte). An empty name is not offered. The names are
  read for every table candidate (`Candidate.columns`, `columns_note`) when the choices are read. A table of the
  Masks input, `masks/state.txt` (checked 2026-11-28 against the public file), is tab-separated and gives `Min`, `Max`,
  `red`, `green`, `blue`, `name`. What is served: a column field has `column_of`, and, where it is chosen (its modules
  are on or the same save switches them on, no file block above it), `table_columns` (`{<table value>: {names, note}}` for
  each table the table field is offered, `note` saying why a table has no names) and `column_table` (the table the
  snapshot's init reads now, null when none), and `editable: true`. The wizard picks the names of the table the draft
  chose (`custom_params[column_of]`), else `column_table`: a choice of other polygons drops the columns the draft chose
  of the old table (`pruneColumns`). A save accepts a name only if it is in the header of the table the same save sets
  for `column_of`, else the snapshot's (`validate._check_column`), and refuses it with the columns the table has;
  without a table it says "Choose the polygons first". The name column cannot be the ID column: `read_table_hash`
  removes the ID column from the attributes the names are looked up in (`R:295`), so every polygon would have no name
  (`validate._same_column`). The checks before a submit judge the same on the run as it will be
  (`runoff_mask_columns`, a file rule): a column that is not in the header (WBM does not stop: an unknown ID column
  reads the first column, `$$row[undef]`, and an unknown name column gives empty names), the same column twice, a table
  WBM cannot read. A draft that changes only the polygons leaves the snapshot's columns behind, which only this rule
  sees. WBM does not compare the grid of `maskFile` or `basinIDFile` with the network's: both are read onto the run's
  own grid with nearest neighbour (`read_GDAL($extent, $meta, 0, ...)`, wbm.pl:5161 and 5169), so there is no grid rule.
- **How it is switched on.** A block module (`Glaciers`) by setting its fields, each required dataset
  chosen from the field's candidates (or typed, where it takes a number), each required scalar
  starting at its default; a module that is itself a dataset by a value on its own key. The keys go into `custom_params` as for any change, a
  chosen dataset as its container path (`/wbm/data_init/glaciers/....init`) and a constant as a number, and the changes file
  sets them; the toolkit creates the block. Until something is chosen a block module has nothing in
  `custom_params`: it is only open in the wizard, and Reset closes it.
- **What save and submit refuse.** The checks of section 4: a field of an offered module is accepted
  when its value is a candidate WBM can read; the save must set every required child of the module
  (the `module_on_has_value` rule, said on save at the module's path), and then the cross rules run on
  submit with the module on, so its datasets go through the same coverage and grid checks as any other. A dataset of an input the draft does not
  link is accepted when it is in the catalogue and in the field's unit and subcategory (`validate._check_dataset`),
  and the save adds its input to the draft's `model_input_ids` as for any chosen dataset
  (`draft_inputs.reads`, which looks at every candidate); the run's `--model-input` list and the checks read the
  files through that list. The datasets are read when `custom_params` names such a module and not otherwise.
  In the wizard the field is a select on its own row (`CandidateControl`): each dataset of an unlinked input says
  `adds <input>`, and the chosen one says which input joins the run.
- **Outputs.** A module's `unlocks_outputs` (Glaciers: `glMelt`, `glArea` and `glVolume`, which WBM
  writes only while the block is set) are refused when the module is switched off while one is
  listed, as for a module the snapshot has on. The wizard's variable list is the snapshot's own
  `outputVariables`, so a variable the snapshot does not describe is not offered, whatever module
  is on: choosing one the module unlocks, and publishing a run that has one, is later work.
- **Not done.** Judging that two datasets of one module share a resolution (WBM 23.9.0 stops when the `glMelt` and
  `glArea` cell sizes differ; [wbm-init.md](../reference/wbm-init.md#open-not-established) says what the published data does).

### The availability rule

PET = Penman-Monteith, PET = FAO-56, open-water `Calculate` and the `_twt` outputs all need
the same four driver datasets (cloud fraction, wind U and V, humidity); Penman-Monteith also
needs albedo, canopy height and leaf area index, FAO-56 albedo, `Calculate` elevation. The
`availability` section states it. Built: the resolved tree leaves out an option whose datasets
the snapshot's init does not name (section 3). Target: judge an option by the draft's model
input rather than by the init, and show a missing one disabled with the datasets named, not
leave it out. Today neither published model input has any of the datasets.

### What the gateway checks before a submit

Built (`web-gateway/backend/app/wbm_init/cross_rules.py`; the route and the refusal are in
[gateway.md](gateway.md#5-the-two-paths-that-leave-the-cluster)). `wbm.pl -test` is a cheap first
check and not a complete one: it passes a dataset that ends too early and a Msk output without a
`Runoff_mask` block, and the real run then stops, after the queue wait and perhaps months of
simulated time. Before it submits, the gateway evaluates the tree's `cross_rules` on the run as it
will be.

- **The run as it will be.** The snapshot's init with the draft's changes applied the way the
  changes file applies them: the period (a date equal to the snapshot's own is not a change), the
  output variables, the post-processing choice and the custom parameters, a module switched off
  as `''`. The draft is not validated here: a date that is not a date, or a custom parameter the
  tree refuses, is for the submit's own checks to say, and the rules judge what is left.
- **Reading the model inputs** (`web-gateway/backend/app/wbm_init/model_input.py`). A path an init
  writes maps to a public object: `/wbm/data/x` and `/wbm/data_init/x` to a model input's `x`
  and `data_init/x` (of the model inputs the snapshot links, `uses.modelInputs`; the one that lists the path in its
  `SHA256SUMS`, the first when several do), and
  `/wbm/wbm_init/x` to the snapshot's own `wbm_init/x`. Any other `/wbm/` folder is the run's own
  and is not read. The module answers what the dataset choices will need too: a data `.init`
  parsed, with its text for the ASCII and `Code_Name` checks (`read_init`), a folder's names
  (`list_names`), whether a file is there (`file_exists`), and each model input's `metadata.json`
  and `datasets[]`. It reads with `tree_browse`'s listing and ranged `GET`, eight at a time, and
  keeps what it read for the life of the process, since a published artifact does not change
  under its id; an object that is not there, or a read that failed, is not asked for again for 60 s.
- **Dataset file coverage** (`dataset_file_coverage`) is judged from the files that exist in the
  linked model inputs, never from the dates a data `.init` or a model input's metadata declares: the
  published model inputs differ from what they declare (the Glaciers input declares 1980-2012 and
  holds 1980 and 2000-2009; the Climate input's v1/v2 descriptors declared 2000-2015 while the input holds 1980-2024; they were deleted
  2026-12-15 and the `data_init/climate` ones, declaring 1980-2024, are the only ones). It looks at every dataset and file field of the tree whose modules are on and whose
  value names a file, at the data inits inside the block file of a module (`Reservoirs`), and at
  the data inits in the cells of the crop parameter tables (`Irrigation.CropParFile` and its
  patch). The dates are those the run reads: each spin-up loop's period when `Spinup.Loops` is
  above 0, and the run, which ends where the air temperature dataset does when `Run_End` is empty.
  A dated series (`daily`, `daily{N}`, `monthly`, `yearly`, `decadal`) must have `Start_Date` to
  `End_Date` covering them and a file for every date WBM looks up
  ([wbm-init.md](../reference/wbm-init.md#8-dataset-descriptors-data-init-files) says how: a daily
  run reads a monthly dataset by month, a 365-day dataset has no February 29); a climatology
  must have the files of one cycle whatever the run; a static dataset or file must exist. A field
  WBM reads once, on 2001-01-01, is judged on that date, and a dated series in one is a warning;
  `glArea` and `glVolume` get the second look a year later that WBM gives them. A time-series form
  the check does not read (`8day`, `daily[N]`) is not judged. The message names the dataset
  (`Code_Name`), the field that reads it and the first date with no data or no file, and where the
  files stop; its `paths` include the draft's own date field responsible (`MT_Code_Name.Run_End`,
  `Spinup.Start`). A dataset whose files have gaps gets the periods it has files for instead ("Its files cover 1980 and
  2000–2009."), up to five and only where the listed folders hold all its files. It also asks for the first file of the datasets WBM reads the grid of at the start
  (the tree's `reads_first_file`: the glacier datasets, and with `lapseDownscale` on its elevations and
  the air temperature): the file of the dataset's own `Start_Date`, which no run date needs and WBM opens
  all the same (measured: SLURM 21598634, a 1980 glacier file the v2 model input lacks). The message
  names that file.
- **Same grid** (`same_grid_datasets`, an error, and `same_grid_unread`, a warning; 23.9.0 and 26.10.0). WBM opens
  the first file of `glMelt`, `glArea` and `glVolume` and stops at the start when their cell sizes differ by more
  than 0.0001 of the area's (wbm.pl:675-693; the volume is compared with the melt, `glVolScaleDS` is not
  compared). The gateway reads that cell size of the first file of each dataset that is set, for a module of the
  tree's `same_grid` that is on (`cross_rules._read_grids`, in the gathering phase beside the data inits; the rules
  are pure functions of what it put in `Ctx.grids`), by ranged `GET`s of the public object
  (`web-gateway/backend/app/wbm_init/raster_grid.py`): an ESRI ASCII grid's `cellsize`, a GeoTIFF's
  ModelPixelScale or ModelTransformation tag (classic and BigTIFF), a NetCDF's longitude and latitude spacing
  (classic by its header; NetCDF-4 / HDF5 through h5py over a block-cached ranged file, in a thread). Two known
  cell sizes that differ are an error that names both fields, both files and both sizes (in arc-minutes or
  arc-seconds); a size that could not be read (another format, a file the reader cannot parse, a bucket error) is
  a warning, since nothing is then known and WBM stops only if they differ. A first file that is not in the model
  input is left to the coverage rule. Two rules because a rule has one level. Measured on the published Glaciers
  input (2026-11-27): the 6 arc-minute melt and volume (1980 files, 0.1 degrees), the 6 arc-minute area
  (`global_rgi6_glaciers_6min.tif`, 0.1) agree; the 30 arc-second area (`global_rgi6_glaciers_1km.tif`,
  0.0083333) does not, so a draft that pairs it with the published melt is refused. The ERA5 set (area, runoff,
  mass) is 5 arc-minutes throughout.
- **Coverage of the network** (`network_not_covered`, an error; `network_partly_covered` and `network_coverage_unread`,
  warnings; 23.9.0 and 26.10.0). WBM reads a dataset onto the network's grid and puts 0 or no data in every cell the
  file does not reach, without an error (`read_dateLayer` with `RESAMPLE => 0` and `PPATCH_VALUE => 0`, wbm.pl 2202-2205 on
  `awCap`): the Merrimack soil file `Harmonized-SoilMap_AWC-mm_5min_mer.nc` on the Global network completes and is wrong
  everywhere but the Merrimack. For every `type: dataset` field that is set (`cross_rules.covered_fields`: not `Network`,
  and not a field the tree marks `covers_part`: the masks and the aquifers, which are meant to cover part of the network),
  the extent of the dataset's first file (`raster_grid.extent`, the edges of its cells, from the header and the same reads
  and cache as the cell size) is compared with the network's box (`networks[].spatialCoverage` of its model input, else the
  network file's header) by `network_coverage.assess`, which the dataset chooser's marks call too, so the chooser and the
  submit cannot disagree. Tolerance: a file may stop one cell short on a side, the cell being the coarser of the two grids',
  because a metadata box is rounded and a file may give centres where another gives edges; a file as wide as the world covers
  every longitude, whatever its west edge; a latitude past a pole is clipped to it. Beyond that, under half of the box
  covered is the error ("a smaller area than the network", plain words, WBM fills the rest with 0 or no data without an
  error), half or more is the warning; a dataset the gateway cannot place (a format it does not read, a grid not in degrees)
  and a network whose extent is unknown are one warning that lists them. Measured 2026-12-07 on the seven published inputs,
  all 37 distinct first files that are rasters against the five networks (Global, its basin-ID twin, Merrimack, Wyoming, CONUS): every
  global file is inside the tolerance on every network (MERRA-2 stops half a cell, 0.3125 degrees, short on the east, and its
  latitude runs half a cell past the poles; the 30 arc-minute rooting depth half a cell, 0.25, on the east and south; the
  `RicePercolationRate.nc` names its longitudes `latitude` and its latitudes `longitude`, which the reader swaps when one
  runs past a pole); the Merrimack soil file stops 0.03 degrees short of the Merrimack network's box, inside its 0.1 degree
  cell, and covers none or a sliver of every other network; the US state mask covers 11% of the Global network and 91% of
  CONUS, and is exempt. `POST /api/v1/repository/dataset-coverage` (`network` and `datasets` as `{model_input_id, value}`)
  gives the chooser each candidate's state, `covers`, `partial`, `smaller` or `unknown`, for the card's chip.
- **The other rules.** Every rule id of the tree is in `EVALUATORS` (a pure function of the
  effective run, tested with no network), in `FILE_RULES` (coverage, `snow_bands_files`, which
  looks for the three `<network>.elv*` files `snowBands_init` requires, wbm.pl:4683-4684, and `runoff_mask_columns`, above) or in
  `NOT_EVALUATED` with the reason, and a test fails when one is in none. One is not evaluated:
  `output_dir_absolute`, since the gateway and the toolkit set the output directory. Each message is
  one or more plain sentences, one entry per failed rule.
- **Where it is said.** `POST /repository/datasets/{id}/checks` takes the draft's parameters, the
  ones on screen, saved or not, and answers `{errors, warnings, files_checked}`; the page asks
  it when it opens. The Run panel lists the errors with its submit card, each with
  a link to the field that mends it, and the submit button stays off; an error about a date
  is also said beside the date in When; and the Compute section shows the warnings and
  notes as "Heads up". A submit asks the same and refuses an error with `422 cross_rules_failed`,
  one entry per failed rule. When the model inputs cannot be read, coverage is reported as not
  checked, a warning, and nothing is refused for it; the other rules still run. On the global
  snapshot the first check took 8.6 s and a repeated one 0.1 s (2026-10-23, the local gateway
  against Anvil S3).
