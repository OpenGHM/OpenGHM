"use client";

import { useState, type ReactNode } from "react";
import { DatasetPicker } from "@/components/workspace/dataset-picker";
import {
  applyChoice,
  hasCopy,
  NETWORK_PATH,
  resetChange,
  startingValue,
  type DatasetRow,
  type DatasetsChange,
} from "@/lib/workspace/dataset-choices";
import type { Period } from "@/lib/workspace/data-view";
import type { HelpSection } from "@/lib/workspace/wizard-help";
import { gridPeers, networkRef } from "@/lib/workspace/dataset-coverage";
import { forkAt } from "@/lib/workspace/dataset-forks";
import { allFields, isFileField, type CustomParams, type ModelParameters, type ParamField } from "@/lib/workspace/model-parameters";
import type { DatasetFork } from "@/lib/jobs/types";

/**
 * The choice of a dataset for the rows of a step: which field is being chosen for, the picker that
 * lists its datasets (`picker`, to be rendered once), and what a choice or a reset sends up
 * (`onChange`): a choice is staged in the drawer and written on Apply. A choice writes `custom_params[field path]` exactly as the parameter rows
 * does, so the two show one value; going back to the snapshot's dataset removes the key. Both steps
 * that show dataset rows (Data, Output) use it.
 *
 * `changed` of a field that is half of a pair is the pair's: the mask's raster and its table are one choice.
 */
export function useDatasetPicker({
  tree,
  rows,
  listed,
  custom,
  forks,
  period = null,
  datasetId = "",
  eyebrow,
  helpOf,
  changedOf,
  onChange,
}: {
  tree: ModelParameters | null;
  rows: readonly DatasetRow[];
  /** The run's list of model inputs now. */
  listed: readonly string[];
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  period?: Period | null;
  /** The snapshot (or code version) the Edit dataset panel reads the original datasets of. */
  datasetId?: string;
  /** The section the fields are in, above the drawer's title. */
  eyebrow?: string;
  /** The help section a field brings up in the help panel while its drawer is open. */
  helpOf?: (field: ParamField) => HelpSection | undefined;
  /** Whether the draft changed a field, when that is more than its own key (a pair). */
  changedOf?: (field: ParamField) => boolean | undefined;
  onChange: (change: DatasetsChange) => void;
}): { pick: (field: ParamField) => void; reset: (field: ParamField) => void; picker: ReactNode } {
  const [picking, setPicking] = useState<ParamField | null>(null);
  const pickingRow = picking ? rows.find((r) => r.field.path === picking.path) : undefined;
  // the draft's river network, which a dataset is judged against: the row of the Network field, its value and its model input
  const networkRow = rows.find((r) => r.field.path === NETWORK_PATH);
  const network = networkRow ? networkRef(networkRow.value ?? "", networkRow.field.candidates) : null;
  const reset = (field: ParamField) => {
    onChange(resetChange(tree, custom, forks, field));
    setPicking(null);
  };
  const picker = (
    <DatasetPicker
      field={picking}
      value={picking ? startingValue(picking, pickingRow?.value ?? "") : ""}
      listed={listed}
      changed={picking ? (changedOf?.(picking) ?? pickingRow?.changed ?? false) : false}
      copied={picking && !isFileField(picking) ? hasCopy(forks, picking) : false}
      period={period}
      datasetId={datasetId}
      fork={picking ? forkAt(forks, picking.path) : null}
      network={network}
      peers={picking && tree ? gridPeers(picking, allFields(tree.groups), custom) : []}
      eyebrow={eyebrow}
      help={picking ? helpOf?.(picking) : undefined}
      onChoose={(value, fork, back) => {
        if (!picking) return;
        onChange(applyChoice(tree, custom, forks, picking, value, fork, back));
        setPicking(null);
      }}
      onClose={() => setPicking(null)}
    />
  );
  return { pick: setPicking, reset, picker };
}
