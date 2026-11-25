"use client";

import { DatasetRowItem } from "@/components/workspace/dataset-row";
import { DraftSection } from "@/components/workspace/draft-section";
import { useDatasetPicker } from "@/components/workspace/use-dataset-picker";
import type { DatasetsChange } from "@/lib/workspace/dataset-choices";
import { datasetRows } from "@/lib/workspace/dataset-choices";
import { MASK_PATH, MASK_TABLE_PATH, viewRows } from "@/lib/workspace/data-view";
import type { CustomParams, ModelParameters } from "@/lib/workspace/model-parameters";
import type { DatasetFork } from "@/lib/jobs/types";

/**
 * The polygons the output is summed over (the mask's raster and its table, which are one choice:
 * choosing one sets the other), as one row with Change and Reset, next to post-processing. It starts as
 * the snapshot's own. Draws nothing when the snapshot has no such pair in its parameter tree.
 */
export function AggregationPolygons({
  tree,
  listed,
  custom,
  forks,
  errors = {},
  onChange,
}: {
  tree: ModelParameters | null;
  /** The run's list of model inputs now. */
  listed: readonly string[];
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  /** What the server said about each custom parameter it refused, by init key path. */
  errors?: Record<string, string>;
  onChange: (change: DatasetsChange) => void;
}) {
  const rows = datasetRows(tree, custom, listed);
  const polygons = viewRows(rows).polygons;
  const { pick, reset, picker } = useDatasetPicker({
    tree,
    rows,
    listed,
    custom,
    forks,
    // the table is half of the pair: changing it is changing the polygons
    changedOf: () => polygons?.changed,
    onChange,
  });
  if (!polygons) return null;
  const { row, changed } = polygons;
  const error = errors[MASK_PATH] ?? errors[MASK_TABLE_PATH];
  return (
    <DraftSection title="Aggregation polygons" help="polygons">
      <p className="text-[13px] leading-snug text-muted-foreground">
        The polygons the output is summed over. Their raster and table are chosen together.
      </p>
      <ul>
        <DatasetRowItem
          row={row}
          changed={changed}
          error={error}
          onChange={() => pick(row.field)}
          onReset={() => reset(row.field)}
        />
      </ul>
      {picker}
    </DraftSection>
  );
}
