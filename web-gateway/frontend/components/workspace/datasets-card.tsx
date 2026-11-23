"use client";

import { useState } from "react";
import { AlertTriangle, Info, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DatasetPicker, describeCoverage, describeStep } from "@/components/workspace/dataset-picker";
import { draftField } from "@/components/workspace/draft-field";
import { DraftSection } from "@/components/workspace/draft-section";
import { cn } from "@/lib/utils";
import type { ComputeEstimate } from "@/lib/jobs/types";
import {
  categoryOfInputs,
  datasetRows,
  describeInputs,
  fieldTitle,
  groupRows,
  hasCopy,
  initName,
  knownInputs,
  listDiffers,
  mixedProducts,
  NETWORK_NOTE,
  NETWORK_SCALED_NOTE,
  NETWORK_PATH,
  chooseFile,
  networkChanged,
  resetFile,
  snapshotDatasetName,
  swapInput,
  swapSlots,
  type DatasetRow,
  type InputInfo,
} from "@/lib/workspace/dataset-choices";
import { canonicalForks, forkAt, withoutFork, type DatasetFork } from "@/lib/workspace/dataset-forks";
import {
  chooseDataset,
  isFileField,
  resetPath,
  type CustomParams,
  type ModelParameters,
  type ParamField,
} from "@/lib/workspace/model-parameters";

const MUTED = "text-xs leading-normal text-muted-foreground";
const PILL = "rounded-full px-2 py-0.5 text-[11px] leading-none font-semibold";

/** What a change of the card sends up: the parameters it changes (`forks` only when the copies
 *  change too) and, for a swap of a model input, the new list. */
export interface DatasetsChange {
  custom: CustomParams | null;
  forks?: DatasetFork[] | null;
  /** The run's whole list of model inputs after a swap. */
  modelInputIds?: string[];
}

function Row({
  row,
  error,
  note,
  onChange,
  onReset,
}: {
  row: DatasetRow;
  error?: string;
  /** A line under the row: what the change means for the run. */
  note?: string;
  onChange: () => void;
  onReset: () => void;
}) {
  const { field, candidate } = row;
  const file = isFileField(field);
  const coverage = candidate ? describeCoverage(candidate) : null;
  const step = file ? "" : candidate ? describeStep(candidate) : (field.unit ?? "");
  const name = file ? initName(row.value) : (candidate?.name ?? initName(row.value));
  const title = fieldTitle(field);
  const input = candidate?.model_input;
  return (
    <li
      data-dataset-path={field.path}
      data-changed={row.changed || undefined}
      className={cn(
        "rounded-lg px-3 py-3",
        row.changed && "bg-primary/[0.035] shadow-[inset_2px_0_0_0_var(--color-primary)]"
      )}
    >
      <div className="grid gap-x-5 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[13.5px] leading-snug font-semibold text-foreground">{title}</span>
            {title !== field.label && <span className="text-xs text-muted-foreground">{field.label}</span>}
            {row.changed && <span className={cn(PILL, "bg-primary/10 text-primary")}>Changed</span>}
          </div>
          <code className="mt-0.5 block font-mono text-[11px] leading-snug break-all text-muted-foreground">{field.path}</code>
          <p className="mt-1.5 text-[13px] leading-snug break-words text-foreground">{name}</p>
          <p className={cn(MUTED, "mt-0.5")}>
            {input ? `from ${input.name}` : "the snapshot's own file, not in the repository's list"}
            {step !== "" ? ` · ${step}` : ""}
            {coverage ? ` · covers ${coverage}` : ""}
          </p>
          {candidate && (
            <code className="mt-0.5 block font-mono text-[11px] leading-snug break-all text-muted-foreground">
              {candidate.value}
            </code>
          )}
          {row.changed && (
            <p className={cn(MUTED, "mt-0.5")}>Snapshot: {snapshotDatasetName(field)}</p>
          )}
          {row.orphan && (
            <p className="mt-1.5 flex items-start gap-1.5 text-xs font-medium text-warning">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {input?.name} is no longer one of this run&apos;s model inputs. Choose another dataset for it.
            </p>
          )}
          {note && (
            <p role="status" className="mt-1.5 flex items-start gap-1.5 text-xs text-muted-foreground">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{note}</span>
            </p>
          )}
          {error && <p className="mt-1.5 text-xs text-destructive">{error}</p>}
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Change ${title}`}
            className="min-h-10 sm:min-h-8"
            onClick={onChange}
          >
            Change
          </Button>
          {row.changed && (
            <button
              type="button"
              aria-label={`Reset ${title}`}
              title="Back to the snapshot's dataset"
              onClick={onReset}
              className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none sm:min-h-8 sm:min-w-8"
            >
              <RotateCcw aria-hidden="true" className="size-4" />
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * The Datasets card of Run settings (ADR 0046): one row per data field the tree marks that is on,
 * grouped by the category of the dataset it reads, each saying the dataset in use (its name, the
 * model input it comes from, the coverage that input declares and its unit) with a Change that opens
 * `DatasetPicker`. A choice writes `custom_params[field path]` exactly as the Model parameters
 * section does (`chooseDataset`), so the two show one value; going back to the snapshot's dataset
 * removes the key.
 *
 * Under the rows, the run's model inputs: the snapshot's, plus what the draft adds (a dataset chosen
 * from an input the snapshot does not link) and what it replaces. An input of the snapshot that has
 * another published input of its category can be swapped for it: its fields move to the dataset of
 * the same subcategory in the new one where there is exactly one, and the others say they need a
 * choice. Two notes are never blocking: precipitation and air temperature from different inputs, and
 * a list that differs from the snapshot's (it has no published spool, so the run builds its own).
 *
 * Draws nothing when the tree has no such field.
 */
export function DatasetsCard({
  tree,
  base,
  listed,
  catalogue,
  custom,
  forks,
  errors = {},
  estimate = null,
  onChange,
}: {
  tree: ModelParameters | null;
  /** The snapshot's own model inputs, in order. */
  base: readonly string[];
  /** The run's list of model inputs now (the draft's, else the snapshot's). */
  listed: readonly string[];
  /** Every published model input, for the swaps and the names. */
  catalogue: readonly InputInfo[];
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  errors?: Record<string, string>;
  /** What the checks estimated for the draft (ADR 0048). A changed network is noted as not
   *  estimated unless the estimate is scaled to it. */
  estimate?: ComputeEstimate | null;
  onChange: (change: DatasetsChange) => void;
}) {
  const [picking, setPicking] = useState<ParamField | null>(null);
  const rows = datasetRows(tree, custom, listed);
  if (rows.length === 0) return null;

  const known = knownInputs(tree, catalogue);
  const categoryOf = categoryOfInputs(known);
  const lines = describeInputs(base, listed, known, categoryOf);
  const slots = swapSlots(base, listed, known, categoryOf);
  const mixed = mixedProducts(rows);
  const differs = listDiffers(base, listed);
  const orphans = rows.filter((r) => r.orphan);
  const networkNote = networkChanged(rows);

  const choose = (field: ParamField, value: string) => {
    if (isFileField(field)) {
      onChange({ custom: chooseFile(tree, custom, field, value) });
      setPicking(null);
      return;
    }
    const next = chooseDataset(custom, forks, field, value);
    if (JSON.stringify(next.forks) === JSON.stringify(canonicalForks(forks))) onChange({ custom: next.custom });
    else onChange({ custom: next.custom, forks: next.forks });
    setPicking(null);
  };
  const reset = (field: ParamField) => {
    if (isFileField(field)) {
      onChange({ custom: resetFile(tree, custom, field) });
      setPicking(null);
      return;
    }
    if (forkAt(forks, field.path) !== null) onChange({ custom: resetPath(custom, field.path), forks: withoutFork(forks, field.path) });
    else onChange({ custom: resetPath(custom, field.path) });
    setPicking(null);
  };
  const pickingRow = picking ? rows.find((r) => r.field.path === picking.path) : undefined;

  return (
    <DraftSection title="Datasets">
      <p className="text-[13px] leading-snug text-muted-foreground">
        The data and files this run reads, from the model snapshot&apos;s model inputs. Change one to use another
        published dataset or file of the same kind.
      </p>

      <div className="space-y-4">
        {groupRows(rows).map((group, g) => (
          <section
            key={group.category}
            aria-label={group.category}
            className="space-y-1"
            {...(g === 0 ? draftField("custom") : {})}
          >
            <h4 className="px-3 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{group.category}</h4>
            <ul className="space-y-1">
              {group.rows.map((row) => (
                <Row
                  key={row.field.path}
                  row={row}
                  error={errors[row.field.path]}
                  note={
                    networkNote && row.field.path === NETWORK_PATH
                      ? estimate?.basis === "scaled_network"
                        ? NETWORK_SCALED_NOTE
                        : NETWORK_NOTE
                      : undefined
                  }
                  onChange={() => setPicking(row.field)}
                  onReset={() => reset(row.field)}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>

      <div className="space-y-2 border-t border-border/60 pt-3" {...draftField("modelInput")}>
        <p className="text-[13px] leading-snug">
          <span className="font-semibold text-foreground">Model inputs of this run: </span>
          {lines.map((line, i) => (
            <span key={line.id}>
              {i > 0 && "; "}
              {line.name}
              {line.category ? ` (${line.category})` : ""}
              {line.kind === "added" && <span className="text-primary"> · added by this draft</span>}
              {line.kind === "replaces" && <span className="text-primary"> · replaces {line.replaces}</span>}
            </span>
          ))}
        </p>
        {slots.map((slot) => (
          <div key={slot.base} className="flex flex-wrap items-center gap-2">
            {slot.others.map((other) => (
              <Button
                key={other.id}
                type="button"
                variant="outline"
                size="sm"
                className="min-h-10 sm:min-h-8"
                onClick={() => {
                  const swapped = swapInput(tree, listed, custom, forks, slot.occupant.id, other.id);
                  onChange({
                    custom: swapped.custom,
                    forks: swapped.forks,
                    modelInputIds: swapped.listed,
                  });
                }}
              >
                {other.id === slot.base ? `Back to ${other.name}` : `Use ${other.name} for ${slot.occupant.category}`}
              </Button>
            ))}
          </div>
        ))}
        {orphans.length > 0 && (
          <p role="status" className="flex items-start gap-1.5 text-xs font-medium text-warning">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {orphans.map((r) => fieldTitle(r.field)).join(", ")}: no single dataset of the new model input matches.
              Choose a dataset for {orphans.length === 1 ? "it" : "each"} before submitting.
            </span>
          </p>
        )}
      </div>

      {mixed && (
        <p role="status" className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            Precipitation comes from {mixed.precipitation} and air temperature from {mixed.temperature}. A run usually
            takes both from the same climate product.
          </span>
        </p>
      )}
      {differs && (
        <p role="status" className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            This run uses other model inputs than the snapshot, so it builds its own spool and takes longer.
          </span>
        </p>
      )}

      <DatasetPicker
        field={picking}
        value={pickingRow?.value ?? ""}
        listed={listed}
        changed={pickingRow?.changed ?? false}
        copied={picking && !isFileField(picking) ? hasCopy(forks, picking) : false}
        onChoose={(value) => picking && choose(picking, value)}
        onReset={() => picking && reset(picking)}
        onClose={() => setPicking(null)}
      />
    </DraftSection>
  );
}
