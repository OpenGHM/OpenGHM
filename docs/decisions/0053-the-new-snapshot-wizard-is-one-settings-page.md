# ADR 0053 — The new-snapshot wizard is one settings page

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-12-03 |
| **Affects** | the draft wizard in `web-gateway/frontend/components/workspace/` and `lib/workspace/` (`draft-wizard.tsx`, `draft-settings-page.tsx`, `run-panel.tsx`, `settings-nav.tsx`, `draft-hero.tsx`, `draft-changes-tab.tsx`, `draft-compute-step.tsx`, `lib/workspace/draft-wizard.ts`); [`../architecture/gateway.md`](../architecture/gateway.md), [`../architecture/model-parameters.md`](../architecture/model-parameters.md); builds on [ADR 0052](0052-the-wizards-steps-are-the-init-trees-groups-by-process.md) |

## Context

After ADR 0052 the wizard was a walk through seven steps (the tree's groups, then Review) with a strip of
steps, a bar with Back and Next, and, for a new snapshot draft, a Reproduce screen in front of them. Two
designs were drawn for the next form of it: keeping the steps, or one page. The one-page design was
chosen. A researcher changing one coefficient does not walk through seven steps; they look for it. The
state of the run (is it ready, what does it cost, what changed) belongs beside what is being edited, not on
a last step.

## Decision

1. **A draft is one settings page.** Its sections, one under the other: **Where and when** (`region_period`),
   **Climate** (`climate`), **Land surface and soil** (`land`), **Processes** (`rivers_groundwater` and
   `water_use`, one after the other under the one heading for now), **Outputs** (`outputs`) and **Compute**
   (the cores, the estimate and the notes of the checks). A list of the sections on the left scrolls to
   them, marks the one being read, and carries small badges (inputs still missing, processes on, the cores).
2. **The Run panel is the review.** Beside the page: whether the run is ready and what is wrong, the number of
   changes, the cores, the estimated time, what SLURM asks for, the input cache, the published results when
   they exist, Submit, Save draft, and the name and description. The Review step is gone.
3. **The band has two tabs, Settings and Changes.** Changes is what Review's list held: the parameters
   changed from the snapshot, the model inputs and their swaps, the init's own description.
4. **Reproduce is retired.** A new snapshot draft opens on the settings page, unchanged from the snapshot
   until the person edits it, and can be run as it is from the Run panel. `?step=<tree group>` (`review` for
   Compute) is an anchor that scrolls to a section; earlier step names, and `reproduce`, still open the page.
5. **Done by [ADR 0055](0055-processes-and-model-parameters-are-sections-of-their-own.md):** Processes lists the processes of every
   group, and a Model parameters section lists the coefficients across groups.

## Consequences

- ADR 0052's grouping of the tree is unchanged. Its "steps" are the page's sections: the step list in
  `lib/workspace/draft-wizard.ts` (`DRAFT_STEPS`) remains the list a backend test holds to the tree's groups,
  and `SETTINGS_SECTIONS` says which section shows which step. `FIELD_STEP` and `customStep` still say where a
  field is edited, and a Fix or Edit link scrolls there and focuses the field.
- Nothing holds a section back any more (there is no Next): the checks, the published answer and the spool
  cache are asked when the page opens, for a draft from a WBM code version as it is edited. Its missing inputs
  are marked on their rows and counted in the list.
- The Init file tab of the design is built by [ADR 0056](0056-the-init-file-tab-the-page-search-and-the-run-dialogs.md).
- On a narrow screen the Run panel follows the sections; its Save draft is also in the band at the top.
