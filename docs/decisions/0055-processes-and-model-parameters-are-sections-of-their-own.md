# ADR 0055 — Processes and Model parameters are sections of their own

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-12-03 |
| **Affects** | the draft settings page in `web-gateway/frontend/components/workspace/` (`processes/`, `parameters/`, `output-rows.tsx`, `draft-settings-page.tsx`, `settings-nav.tsx`, `draft-output-step.tsx`) and `lib/workspace/` (`placement.ts`, `process-list.ts`, `process-add.ts`, `parameter-list.ts`, `draft-wizard.ts`, `draft-checks.ts`, `section-badges.ts`, `wizard-help.ts`, `setting-rows.ts`); [`../architecture/model-parameters.md`](../architecture/model-parameters.md), [`../architecture/gateway.md`](../architecture/gateway.md); builds on [ADR 0054](0054-the-settings-sections-are-rows-with-drawers.md); amends [ADR 0052](0052-the-wizards-steps-are-the-init-trees-groups-by-process.md) and carries out item 5 of [ADR 0053](0053-the-new-snapshot-wizard-is-one-settings-page.md) |

## Context

After ADR 0054 three sections (Where and when, Climate, Land surface and soil) were rows with drawers, and the rest kept the big
cards: Processes drew the two process groups of the tree one after the other, each module a card with a switch and its settings
inside; the calibration coefficients sat inside the groups that hold them (soil drying in Land, stream velocity under rivers,
the canopy coefficient beside canopy interception); Outputs drew its variables, post-processing and tracking as cards. A
researcher looks for three different things there: *which parts of the model are on*, *the numbers the model is calibrated by*,
and *what the run writes*. The approved design (the boards of 2026-12-03) answers each with a section of rows.

The processes are also not where their groups are. Open-water evaporation is in Climate, glaciers in Land surface and soil,
irrigation in Water use, source-water tracking and nitrogen in Outputs: 17 modules in the tree for WBM 26.10.0, 7 more
derived from output names, 24 in all.

## Decision

1. **Processes lists every process of the tree, wherever the tree puts it.** A row for each that is on: its name, the dataset it
   reads, a line on what it simulates, Edit (its settings in a drawer) and a trash that switches it off. A process that an
   output variable keeps on (the module's `unlocks_outputs` the draft lists, or the name that turns a derived process on) has its
   trash greyed with the reason beside it, and is switched off by removing the output. A process the snapshot had on and the
   draft switched off stays as a struck-through row with Undo until it is saved. The natural-flow baseline stays, under the list.
2. **Add a process is a drawer of all of them**, each with a state (On, Can be added, Turned on by an output, Not available
   yet), filters with counts, a search by name, init key or what it needs, and, for what can be added, a card that stages the
   switch-on: the datasets and files it requires are filled in where one candidate fits and chosen where several do, a choice
   that sets another key says so, and Add writes everything in one change. Nothing is written before Add. "Can be added" is
   what the backend already decides (`switch_on`); the page invents none.
3. **Model parameters is the calibration coefficients that apply to this setup**, as rows (value, unit, "was X", init key, the
   tree's usual range), "N of M" for how many apply, and **All parameters · K init keys**, a drawer of every other key of the two
   groups that have no section of their own, with a search. A coefficient is a parameter the tree gives a `calibration` range;
   it applies when its process is on and its `show_if` holds, or when the draft holds a value or a message for it. Usual ranges
   are shown only where the tree carries them, with its `calibration_source`.
4. **Outputs is rows**: the output variables (a count, "was" and Reset against the snapshot's list, Required while none is
   chosen, the chooser in a drawer), the output scaling (`wbmParam.outputScale`, a method drawer) and post-processing (the
   existing rule and the `CLIMATOLOGY_ENABLED` gate unchanged, its checkbox in a drawer). The rest of the group is under More
   settings, as in ADR 0054. The "Turned on by output variables" line of Outputs is gone: Processes shows those processes.
5. **Section order**: Where and when, Climate, Land surface and soil, Processes, Model parameters, Outputs, Compute. Model
   parameters has an entry in the list on the left, with "N changed" ("N set" from a WBM code version) and the "N left" and "Fix"
   marks of the other sections; Processes has "N on".

## The amendment to ADR 0052

ADR 0052 said "where each key sits is stated once, by its place in the tree". That stands for **the tree**: its groups and every
`wbm` key path are unchanged, so are `custom_params`, the drafts, the checks across fields and the toolkit's editor. What changes
is **the page**: it groups the parameters by role, and states a key's place once, by `placeByPath`:

- a **process**: a module and every key below it, in Processes (a key of a process with a calibration range is a coefficient,
  below);
- a **coefficient**: a key with a `calibration` range, in Model parameters, in or out of a process;
- a **parameter**: every other key of `rivers_groundwater` and `water_use`, which have no section of their own, in All
  parameters;
- every other key is in the section of its own group (Where and when, Climate, Land surface and soil, Outputs): a row, or under
  More settings.

So `rivers_groundwater` and `water_use` are no longer sections: their steps stay in `DRAFT_STEPS` (a backend test holds that list
to the tree's groups) and `?step=rivers_groundwater|water_use` opens Processes. Model parameters has no step; `?step=parameters`
is its anchor. A problem with a key links to the section of its role (`customAnchor`), the Changes tab still groups by the tree's
groups (`customStep`).

## Consequences

- Tier is not overridden: the twelve coefficients are `advanced` in the tree and are rows of Model parameters all the same, since
  that section is where they are calibrated; every other parameter keeps its tier (advanced ones are in All parameters, which
  starts with Show advanced on). A row of Outputs follows ADR 0054: Output scaling is advanced in the tree, so it is a row with
  Show advanced, or when changed.
- The tree has no `requires` on a coefficient beyond `show_if` and the process it is in. The stream-geometry coefficients (eta,
  nu, tau, phi) and the canopy interception coefficient therefore apply whatever the velocity method or canopy interception is;
  only `aas_b` (AASH) and the lapse rate (temperature downscaling) wait for something. A `requires` on those, a change of the
  tree, makes the page follow.
- A check that every key of the tree has exactly one place runs against the fixture trees in `lib/workspace/placement.test.ts`,
  and against the trees the gateway serves when `OPENGHM_TREE_DIR` names a directory of `tree-<version>.json`.
- Adding a process closes the drawer: a second process is a second Add a process. A process an output turns on cannot be added
  there: Choose outputs goes to the output variables.
- The Compute section is as it was.

## Amendment (2026-12-03): the routing method is a row of Where and when

Processes had no visible River routing row: `Routing.method` (LRR, Muskingum, Flush) was only in the All parameters drawer. It is
now the "River routing" row of Where and when, after the region, as the design draws it (a choice row with its drawer, "was" and
Reset, as the choices of ADR 0054; where a WBM code version does not let the method change, the row only says which one is in
force). It has a place of its own, `{ kind: "routing" }` in `placeByPath`, so it is no longer a `parameter` and is not in the
All parameters drawer. The other routing keys (velocity method, velocity, shape parameter, weighted length) stay parameters or
coefficients. A problem with the key links to Where and when; the search finds it as a row of Where and when; a change to it shows
as the changed dot on Where and when; the Changes tab still groups it by the tree's `rivers_groundwater` group. The one-place check
counts five kinds.

## Amendment (2026-12-07): Where and When, with Climate between them

Item 5 and the sections of ADR 0053 and 0054 name "Where and when" as the first section. On a draft from a WBM code version the run period is locked until a climate dataset is chosen (the run must lie inside the period the climate data covers), so a person going top to bottom had to jump down to Climate and back. The page now follows the order things can be chosen, for every draft: **Where** (Region, River routing; `?step=region_period`), **Climate**, **When** (Run period, Spin-up; `?step=when`), Land surface and soil, Processes, Model parameters, Outputs, Compute. The two halves are still one tree group (`region_period`): its rows say which half they are in (`part` in `STEP_ROWS`), the rest of the group (Reset all, More settings) is under Where, and a problem with a run-period or spin-up key links to When.
