# ADR 0054 — The settings sections are rows with drawers

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-12-03 |
| **Affects** | `web-gateway/frontend/components/workspace/` (`setting-row.tsx`, `setting-drawer.tsx`, `dataset-picker.tsx`, `setting-dataset-row.tsx`, `setting-choice-row.tsx`, `setting-fields-row.tsx`, `run-period-setting.tsx`, `step-rows.tsx`, `more-settings.tsx`, `model-parameters/model-parameters-section.tsx`) and `lib/workspace/` (`setting-rows.ts`, `dataset-choices.ts`, `run-period-messages.ts`); [`../architecture/model-parameters.md`](../architecture/model-parameters.md), [`../architecture/gateway.md`](../architecture/gateway.md); builds on [ADR 0053](0053-the-new-snapshot-wizard-is-one-settings-page.md) |

## Context

After ADR 0053 the settings page held its sections in the old big cards: every parameter of a group a field with its
control, help text and facts in place. A researcher scanning Where and when, Climate or Land surface and soil reads a
value for each thing that matters (the region, the period, the precipitation) and changes one at a time; the controls,
limits and long help of all the others are in the way. The approved design shows each such thing as a row (its title,
its value, a small line) and edits it in a drawer.

## Decision

1. **A row, and a drawer.** The parameters a researcher looks for first are rows: title, value, a small line, a "was X"
   chip once the draft changed it, a Required or Locked mark, and one button (Edit, Change or Choose) that opens a
   drawer from the right. `STEP_ROWS` names them by init key path: Where and when (region, run period, spin-up), Climate
   (precipitation, air temperature, PET method), Land surface and soil (soil water, rooting depth, infiltration method).
2. **The drawer stages.** What is chosen or typed in it changes nothing until **Apply**; Cancel, the close button,
   Escape and a click outside discard. Focus goes back to the row's button. Apply is off while nothing is staged.
3. **One dataset drawer** for every marked dataset or file, the one `DatasetPicker` was: candidate cards with badges,
   the declared period as a bar on one axis against the run period, the file, a constant where the field takes a number,
   and, for a data `.init`, Edit dataset. The choice, the copy and the way back to the snapshot's dataset are one change
   (`applyChoice`).
4. **Choices and groups of fields.** A method (PET, infiltration) is a drawer of radio cards with WBM's default marked;
   the spin-up is a drawer of its own fields (loops, start, end), those that do not apply left out as the tree's `show_if`
   says; the run period is a drawer of two dates with the date checks' messages, the bar, the limits, the nearest good
   start and, for a code basis, the whole years.
5. **Nothing becomes unreachable.** Every parameter of the section's tree group that is not a row is under **More
   settings in this section**, drawn as it was; it opens by itself for a search or a filter and for a change, a message
   or an input to choose. A row follows the tree: its tier is the tree's (an advanced parameter, the infiltration method,
   is a row only with Show advanced, or when changed), and a path the tree does not have is not drawn. A dataset the
   repository offers no choice for stays with the other fields.
6. **A code-basis draft's period is Locked** until the climate data is chosen, because the run must lie inside its
   coverage; the spin-up is Locked with it.

## Consequences

- The Details of the dataset rows (init key, path, input) and the inline Edit dataset of those rows move into the drawer
  for the rows of these three sections; the older dataset row stays where rows are not used.
- The run period's dates are written by Apply, so a check, a published-answer question or a save is asked once per Apply
  and not per keystroke.
- Processes, Model parameters and Outputs follow in [ADR 0055](0055-processes-and-model-parameters-are-sections-of-their-own.md); Compute keeps its cards.
