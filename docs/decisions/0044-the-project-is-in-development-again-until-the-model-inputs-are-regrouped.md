# ADR 0044 — The project is in development again until the model inputs are regrouped

| | |
|---|---|
| **Status** | accepted |
| **Date** | 2026-11-21 |
| **Affects** | rule 1 in [`AGENTS.md`](../../AGENTS.md) (the date of operation is withdrawn); [ADR 0045](0045-a-model-input-holds-one-category-and-a-snapshot-links-the-inputs-it-reads.md) |

## Context

Rule 1 has said since commit `327489b` that the project has been in operation since 2026-11-13,
so a published artifact is never edited in place.

[ADR 0045](0045-a-model-input-holds-one-category-and-a-snapshot-links-the-inputs-it-reads.md)
splits the published model inputs into one input per category of data. The three published
snapshots name the two published model inputs by id (`uses.modelInput.id`: `ff0ba2e5` for
`wbm_storage_v1.0.0_global` and `wbm_storage_v1.0.0_wyoming`, `52585562` for
`wbm_storage_v2.0.0`). To link the new inputs instead, either their `metadata.json` is rewritten,
or each is published again under a new id beside itself. The second way keeps both old model
inputs (49 GB and 17 GB on Anvil S3) because the old snapshots still name them, and leaves three
superseded snapshots in the catalogue.

## Decision

**The project is in development again** (the maintainer's decision, 2026-11-20). The date of
operation is withdrawn from rule 1, which goes back to saying that the date is written there when
the first complete release is deployed and used.

Until then a wrong artifact is corrected where it is. For ADR 0045 that means:

- the three snapshots' `metadata.json` link the new model inputs, rewritten in place;
- the two old model inputs are deleted once nothing links them;
- the spools under `spools/<model input id>/` are copied to the new keys and the old keys are
  deleted.

## Alternatives considered

| Option | Why it lost |
|---|---|
| Stay in operation and publish the three snapshots again under new ids | Keeps 66 GB of inputs that only superseded snapshots name, and three superseded snapshots in the catalogue, for a layout nobody outside the project has built on yet. |

## Consequences

`AGENTS.md` rule 1 no longer carries a date. Whoever deploys the regrouped release writes the
new date there, and from then on rule 1 is in force again.
