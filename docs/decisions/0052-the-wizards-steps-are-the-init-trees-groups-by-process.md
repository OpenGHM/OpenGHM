# ADR 0052 — The wizard's steps are the init tree's groups, by physical process

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-12-02 |
| **Affects** | `web-gateway/backend/app/wbm_init/param_tree.yaml` (the `tree`) and its readers in `web-gateway/backend/app/wbm_init/`; the draft wizard in `web-gateway/frontend/components/workspace/` and `lib/workspace/`; [`../architecture/model-parameters.md`](../architecture/model-parameters.md), [`../architecture/gateway.md`](../architecture/gateway.md); replaces the step list of the 2026-11-25 restructure (Period & spin-up, Data, Model, Output, Review) |

## Context

`param_tree.yaml` is our schema of how a draft may change a snapshot's main init: every key WBM reads,
how it is shown and what may be set. The wizard drew it in steps that follow how the gateway is built,
not how a researcher thinks of a run:

- **Data** listed the datasets by catalogue category, **Model** listed the init's module blocks and then
  the rest of the tree by its groups (`run`, `domain`, `routing`, `climate`, `land`, `hydrology_params`
  = `wbmParam`, `modules`, `other_blocks`, `outputs`).
- One physical process was spread over three places: turning on irrigation meant switching the
  `Irrigation` module on in Model, choosing its crop data inside that card, and finding `wbmParam.irrGm`
  among the WBM parameters. A soil dataset was on Data, the soil parameters (`wbmParam.alpha`) under
  "WBM parameters".
- "Module" and "wbmParam" are WBM's words. A researcher who has never written an init cannot tell why
  data is chosen in step 3 and again inside a module.

## Decision

1. **The tree's top-level groups are the wizard's steps, and they follow the physical processes of a
   run:** `region_period` (river network, run period, spin-up), `climate` (forcing, PET and the drivers
   it needs, open-water evaporation, snow elevation bands), `land` (soil, rooting depth, soil and
   vegetation parameters, impervious surfaces, canopy interception, land-cover ET, glaciers),
   `rivers_groundwater` (routing, endorheic basins, open-water routing, aquifers, springs), `water_use`
   (irrigation, water demand, reservoirs, inter-basin transfers, water rights), `outputs` (output
   variables and tracers, nitrogen tracking, the polygon aggregation of `Runoff_mask`, post-processing),
   and `review` (name and description, run options). The wizard shows Start from, then these, in that
   order. Where each key sits is stated once, by its place in the tree (the page groups the keys by role, the tree's groups
   unchanged: [ADR 0055](0055-processes-and-model-parameters-are-sections-of-their-own.md)).
2. **There is no Data step and no Modules section.** A dataset field sits in the group of the process
   that reads it and is chosen on its own row. A module is a **process** card inside its step, with its
   switch, its datasets and its settings; the `modules`, `hydrology_params` and `other_blocks` groups go
   and their members move to the steps above.
3. **The init is unchanged.** Every node keeps its `wbm:` key path, so `custom_params`, the saved
   drafts, the checks across fields and the toolkit's editor are unchanged. References between nodes
   (`requires`, `show_if`, `required_if`, `warn_unless`, `requires_for_output`) are rewritten to the new
   tree paths in the same change.
4. **`tier` decides what a step shows:** `basic` on the step, `advanced` behind the step's (or the
   card's) advanced settings, `locked` not shown. Which parameters are `basic` in each step is a
   researcher's choice, to be confirmed with UNH; until then the tree's current tiers stand.

## Consequences

- The wizard's step list, `FIELD_STEP` and `customStep` follow the tree's groups instead of a fixed list.
- A draft stored with `?step=data|model|output|review` addresses opens the step that now holds that
  content (data → region_period, model → land, output → outputs, review → review).
- Glaciers is placed with the land surface, reservoirs with water use, nitrogen tracking and polygon
  aggregation with outputs; moving one later is a change to the tree only.
