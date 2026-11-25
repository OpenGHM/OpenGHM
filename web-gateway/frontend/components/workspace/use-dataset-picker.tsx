"use client";

import { useState, type ReactNode } from "react";
import { DatasetPicker } from "@/components/workspace/dataset-picker";
import {
  chooseChange,
  hasCopy,
  resetChange,
  type DatasetRow,
  type DatasetsChange,
} from "@/lib/workspace/dataset-choices";
import type { Period } from "@/lib/workspace/data-view";
import { isFileField, type CustomParams, type ModelParameters, type ParamField } from "@/lib/workspace/model-parameters";
import type { DatasetFork } from "@/lib/jobs/types";

/**
 * The choice of a dataset for the rows of a step: which field is being chosen for, the picker that
 * lists its datasets (`picker`, to be rendered once), and what a choice or a reset sends up
 * (`onChange`). A choice writes `custom_params[field path]` exactly as the Model parameters section
 * does, so the two show one value; going back to the snapshot's dataset removes the key. Both steps
 * that show dataset rows (Region & data, Model & output) use it.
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
  /** Whether the draft changed a field, when that is more than its own key (a pair). */
  changedOf?: (field: ParamField) => boolean | undefined;
  onChange: (change: DatasetsChange) => void;
}): { pick: (field: ParamField) => void; reset: (field: ParamField) => void; picker: ReactNode } {
  const [picking, setPicking] = useState<ParamField | null>(null);
  const pickingRow = picking ? rows.find((r) => r.field.path === picking.path) : undefined;
  const reset = (field: ParamField) => {
    onChange(resetChange(tree, custom, forks, field));
    setPicking(null);
  };
  const picker = (
    <DatasetPicker
      field={picking}
      value={pickingRow?.value ?? ""}
      listed={listed}
      changed={picking ? (changedOf?.(picking) ?? pickingRow?.changed ?? false) : false}
      copied={picking && !isFileField(picking) ? hasCopy(forks, picking) : false}
      period={period}
      onChoose={(value) => {
        if (!picking) return;
        onChange(chooseChange(tree, custom, forks, picking, value));
        setPicking(null);
      }}
      onReset={() => picking && reset(picking)}
      onClose={() => setPicking(null)}
    />
  );
  return { pick: setPicking, reset, picker };
}
