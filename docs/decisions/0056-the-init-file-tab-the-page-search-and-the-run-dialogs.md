# ADR 0056 — The Init file tab, the page's search and the run dialogs

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-12-03 |
| **Affects** | the draft settings page in `web-gateway/frontend/components/workspace/` (`draft-hero.tsx`, `draft-hero-name.tsx`, `draft-init-tab.tsx`, `draft-settings-page.tsx`, `settings-search.tsx`, `settings-advanced.tsx`, `settings-reveal.tsx`, `settings-nav.tsx`, `essentials-banner.tsx`, `nothing-changed-dialog.tsx`, `leave-draft-dialog.tsx`, `draft-submit-card.tsx`, `compute-fields.tsx`, `model-parameters/model-parameters-section.tsx`, `more-settings.tsx`) and `lib/workspace/` (`settings-search.ts`, `essentials.ts`, `reveal-setting.ts`, `use-init-preview.ts`); `web-gateway/backend/app/wbm_init/preview.py` and the two `init-preview` routes of `app/api/v1/repository.py`; [`../architecture/gateway.md`](../architecture/gateway.md), [`../architecture/model-parameters.md`](../architecture/model-parameters.md); builds on [ADR 0055](0055-processes-and-model-parameters-are-sections-of-their-own.md); closes the "Init file tab is not built" of [ADR 0053](0053-the-new-snapshot-wizard-is-one-settings-page.md) |

## Context

After ADR 0055 the settings page had its sections as rows with drawers, but three things of the approved design were
missing: the init as it will run (a third tab beside Settings and Changes), one way to find a setting across seven sections
(each section carried a search and filter bar of its own), and the dialogs around Run (what to say when a run would repeat
published results, and when leaving with unsaved settings). The Compute section and the essentials of a draft from a WBM
code version also had the older look.

## Decision

1. **An Init file tab shows the init as it will run, as a preview.** `POST /repository/datasets/{id}/init-preview` (and
   `/wbm-code/{version}/init-preview`) takes the checks' body and answers `{version, base, file, lines, changed}`: a line
   diff of the init against the snapshot's (`same`, `del` and `add` lines, with the snapshot's line numbers on the first
   two; for a code basis every line is an `add`). The changes are not recomputed: they are the changes file a submit
   writes (`jobs.settle_run_changes`, `jobs.run_changes`; for a code basis `compose`). Only the rendering is new, in
   `app/wbm_init/preview.py`, a second and smaller implementation of the toolkit's editor that the backend may not import
   (as `reader.py` is of its reader), tested against `openghm.wbm_init.apply_changes` on the fixture inits: what the
   preview reads as is what the toolkit's result reads as. It does not convert the flat `Spinup_*` keys, and it writes a
   replaced value in single quotes as the toolkit does; the tab says it is a preview and that the toolkit writes the file.
   Lines the gateway or the toolkit writes when the run is staged (`Output_dir`, `spool_dir`, `PostProcessing.Forks`, and
   `ID` of a code basis) are marked "set by the gateway". The views are Changes only and Whole file, and Copy and Download
   hand over the init as it will run (the lines but the replaced ones).
2. **There is no "Edit as text".** The board's button is left out: the gateway has no way to take an init as text (a run
   changes its snapshot's init through the changes file only, ADR 0038), and one is not invented here.
3. **One search for the page.** "Search settings or init keys" (the band's button, and Cmd/Ctrl+K from anywhere on the
   page) opens a dialog with a box and the results grouped by section: every row, process, coefficient and parameter of
   the tree, by label or init key (`buildSearchIndex`, `searchSettings`). A pick closes the dialog and brings the thing
   into view: a row is scrolled to and its button focused; a process that is on is its row, one that is off is the Add a
   process drawer; a setting of a process on opens that process's Edit drawer; a coefficient that applies is its row, else
   the All parameters drawer; a key under "More settings" opens that disclosure (`settings-reveal.tsx`: a request that a
   closed part listens for), turns Show advanced on when the key is advanced, scrolls to the key and focuses its control.
4. **The per-section search and filters are gone.** The search is the page's. The Changed filter is the Changes tab; the
   Editable filter is dropped (a read-only field stays where it was, under More settings). **Show advanced** is one switch
   for the whole page, under the list of sections (`useShowAdvanced`). A section keeps **Reset all** (it asks first), a small
   button that is drawn only while the section holds a change. The drawers' own lists (All parameters, Add a process) keep
   their search: they narrow a list inside a drawer, not a section.
5. **Essentials.** A draft from a WBM code version shows "N of 7 essentials left" above the sections: the region, the
   precipitation, the air temperature, the run period, the soil water, the rooting depth and the output variables, in that
   order (`essentials`), what the checks and the variables say is missing. "Continue: <next>" opens the drawer of the
   next one's row (`revealSetting`); a row that cannot be chosen yet stays Locked with its reason (ADR 0054).
6. **Run asks first when nothing is new.** The button is "Run simulation" (it was "Submit to Anvil"). When the snapshot's
   published results already answer the draft (`usePublishedAnswer`, the `answered_by_published` refusal, the `rerun` flag
   all as before), pressing it opens a dialog and saves nothing: "Nothing has changed" when the draft has no change from the
   snapshot, "These results are already published" when it has changes the published results still cover, with Cancel,
   Run anyway and Open the snapshot. Run anyway saves and submits with `rerun`, with no second confirmation. A draft
   that is not answered keeps its confirmation with the summary.
7. **The leave dialog** is drawn to the same card (Keep editing, Discard changes, Save as draft; its logic is unchanged).
8. **The name is edited in the band** (a pencil beside the title turns it into a box; Escape puts the old name back). It is
   the Run panel's Name, shown twice; the nudge for an empty name is the same.
9. **Compute** is a Cores stepper with chips (the recommended number marked), a memory bar when the estimate has one, and
   the estimated time, what SLURM asks for and the input cache as three tiles.

## Consequences

- A backend that predates the routes answers 404, and the tab then says the init cannot be shown; nothing else depends on it.
- A preview is made for the parameters on screen, saved or not, after a short pause, and only while the tab shows.
- `ModelParametersSection` has no `toolbar`, `query` or `filter` (`lib/workspace/param-filter.ts` keeps its filters for
  the lists that use them); the natural-flow preset it drew for Water use (a section that no longer exists) is gone, the preset of
  Processes stays.
- The search finds what the tree has: a version of the tree without a key does not list it.
