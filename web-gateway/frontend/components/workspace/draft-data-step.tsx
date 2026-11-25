"use client";

import { useId, useState } from "react";
import { AlertTriangle, ChevronRight, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DatasetRowItem } from "@/components/workspace/dataset-row";
import { draftField, revealsDraftField } from "@/components/workspace/draft-field";
import { DraftPanel, DraftSection } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { useDatasetPicker } from "@/components/workspace/use-dataset-picker";
import type { ComputeEstimate, JobParameters } from "@/lib/jobs/types";
import { cn } from "@/lib/utils";
import { groupSummary, rowName, viewRows } from "@/lib/workspace/data-view";
import {
  categoryOfInputs,
  datasetRows,
  describeInputs,
  fieldTitle,
  knownInputs,
  listDiffers,
  mixedProducts,
  NETWORK_NOTE,
  NETWORK_PATH,
  NETWORK_SCALED_NOTE,
  networkChanged,
  swapInput,
  swapSlots,
  type DatasetRow,
  type DatasetsChange,
  type InputInfo,
} from "@/lib/workspace/dataset-choices";
import type { DraftContext, DraftField } from "@/lib/workspace/draft-state";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

const MUTED = "text-xs leading-normal text-muted-foreground";

/** A group of rows of one kind that is closed until asked for: its name, the datasets in use and
 *  whether the draft changed any; a group with a changed row (or one that needs attention) starts open. */
function OtherGroup({
  category,
  rows,
  errors,
  period,
  onPick,
  onReset,
}: {
  category: string;
  rows: DatasetRow[];
  errors: Record<string, string>;
  period: { start: string; end: string };
  onPick: (row: DatasetRow) => void;
  onReset: (row: DatasetRow) => void;
}) {
  const panelId = useId();
  const { names, changed } = groupSummary(rows);
  const needsAttention = rows.some((r) => r.orphan || errors[r.field.path] !== undefined);
  const [open, setOpen] = useState(changed > 0 || needsAttention);
  const expanded = open || needsAttention;
  return (
    <section aria-label={category} className="rounded-lg border border-border/70">
      <div className="flex items-center justify-between gap-3 px-3 py-2.5">
        <div className="min-w-0">
          <h4 className="text-sm leading-snug font-semibold text-foreground">{category}</h4>
          <p className={cn(MUTED, "break-words")}>
            {names} · {changed > 0 ? `${changed} changed` : "Snapshot's data"}
          </p>
        </div>
        {!needsAttention && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={expanded}
            aria-controls={panelId}
            aria-label={`${expanded ? "Hide" : "Show and change"} ${category.toLowerCase()}`}
            className="min-h-10 shrink-0 sm:min-h-8"
            onClick={() => setOpen((v) => !v)}
          >
            {expanded ? "Hide" : "Show and change"}
          </Button>
        )}
      </div>
      {expanded && (
        <ul id={panelId} className="space-y-1 border-t border-border/60 px-1 py-1">
          {rows.map((row) => (
            <DatasetRowItem
              key={row.field.path}
              row={row}
              period={period}
              error={errors[row.field.path]}
              onChange={() => onPick(row)}
              onReset={() => onReset(row)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Step 2 of the draft, "Data": what the simulation reads. The period and spin-up are the step before.
 *
 * - **Region.** The river network, named as a region, with the basin IDs as a quiet detail.
 * - **Climate forcing.** Precipitation and air temperature, each with its dataset, time step, unit and
 *   years, and a coverage bar against the run period.
 * - **Other data.** Soil, crops, glaciers and the rest, one closed line each (the datasets in use and
 *   whether any is changed) that opens to the rows.
 * - **Model inputs.** A closed disclosure of the model inputs the run reads, with the swaps; the notes
 *   that matter (a field that needs a choice, climate from two products, a run that builds its own spool)
 *   stay in view above it.
 *
 * A choice writes `custom_params[field path]` exactly as the Model parameters section does
 * (`useDatasetPicker`), so the two show one value. The rows need the snapshot's parameter tree
 * (`modelParameters`, loaded once by the wizard): while it loads they are a skeleton, and a failure says so
 * and offers to try again. The aggregation polygons, which belong with the output, are on Output.
 * Everything is controlled: the wizard owns the values and saves them.
 */
export function DraftDataStep({
  ctx,
  parameters,
  modelInputIds,
  inputCatalogue = [],
  serverErrors,
  customErrors,
  estimate = null,
  modelParameters,
  onRetryModelParameters,
  onParametersChange,
  onSwapModelInput,
  disabled = false,
}: {
  ctx: DraftContext;
  parameters: JobParameters;
  /** The run's list of model inputs as the wizard previews it (ADR 0046); null is the snapshot's. */
  modelInputIds: string[] | null;
  /** Every published model input, for the swaps. */
  inputCatalogue?: InputInfo[];
  /** What the server said about a field it did not take. */
  serverErrors: Partial<Record<DraftField, string>>;
  /** What the server said about each custom parameter it refused, by init key path. */
  customErrors?: Record<string, string>;
  /** The estimate the checks gave for the draft as it stands (ADR 0048): the note on a changed region says
   *  what it is based on. */
  estimate?: ComputeEstimate | null;
  /** The snapshot's parameter tree (`useModelParameters`). */
  modelParameters?: ModelParametersState;
  onRetryModelParameters?: () => void;
  onParametersChange: (parameters: JobParameters) => void;
  /** A model input of the snapshot was swapped for another of its category: the new list, with the
   *  parameters repointed to it. */
  onSwapModelInput?: (parameters: JobParameters, modelInputIds: string[]) => void;
  disabled?: boolean;
}) {
  const inputsId = useId();
  const [inputsOpen, setInputsOpen] = useState(false);
  const dataset = ctx.dataset;
  const { temporal_range_start: start, temporal_range_end: end } = parameters;
  const period = { start, end };

  // The datasets.
  const tree = modelParameters?.status === "ready" ? modelParameters.tree : null;
  const custom = parameters.custom_params;
  const forks = parameters.forks ?? null;
  const base = dataset?.uses.modelInputs.map((m) => m.id) ?? [];
  const listed = modelInputIds ?? base;
  const rows = datasetRows(tree, custom, listed);
  const view = viewRows(rows);
  const errors = customErrors ?? {};

  const onChange = ({ custom: nextCustom, forks: nextForks, modelInputIds: swapped }: DatasetsChange) => {
    const next =
      nextForks === undefined
        ? { ...parameters, custom_params: nextCustom }
        : { ...parameters, custom_params: nextCustom, forks: nextForks };
    if (swapped && onSwapModelInput) onSwapModelInput(next, swapped);
    else onParametersChange(next);
  };
  const { pick, reset, picker } = useDatasetPicker({ tree, rows, listed, custom, forks, period, onChange });

  const known = knownInputs(tree, inputCatalogue);
  const categoryOf = categoryOfInputs(known);
  const lines = describeInputs(base, listed, known, categoryOf);
  const slots = swapSlots(base, listed, known, categoryOf);
  const mixed = mixedProducts(rows);
  const differs = listDiffers(base, listed);
  const orphans = rows.filter((r) => r.orphan);
  const networkNote = networkChanged(rows);
  const regionNote = networkNote ? (estimate?.basis === "scaled_network" ? NETWORK_SCALED_NOTE : NETWORK_NOTE) : undefined;
  const loading = modelParameters?.status === "loading";

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step="data">
        Where the simulation runs, the climate forcing it reads, and the other datasets.
      </DraftStepHeading>

      <DraftPanel>
        {(view.region || loading) && (
          <DraftSection title="Region" help="region">
            {view.region ? (
              <ul>
                <DatasetRowItem
                  row={view.region}
                  note={regionNote}
                  error={errors[NETWORK_PATH]}
                  onChange={() => pick(view.region!.field)}
                  onReset={() => reset(view.region!.field)}
                >
                  {view.basin && (
                    <p className={cn(MUTED, "mt-1.5 flex flex-wrap items-center gap-x-1.5")} data-dataset-path={view.basin.field.path}>
                      <span>
                        Basin IDs: {rowName(view.basin)}
                        {view.basin.changed && " (changed)"}
                      </span>
                      <Button
                        type="button"
                        variant="link"
                        aria-label="Change Basin IDs"
                        className="h-auto min-h-8 p-0 text-xs"
                        onClick={() => pick(view.basin!.field)}
                      >
                        Change
                      </Button>
                      {view.basin.changed && (
                        <Button
                          type="button"
                          variant="link"
                          aria-label="Reset Basin IDs"
                          className="h-auto min-h-8 p-0 text-xs"
                          onClick={() => reset(view.basin!.field)}
                        >
                          Reset
                        </Button>
                      )}
                      {errors[view.basin.field.path] && (
                        <span className="basis-full text-destructive">{errors[view.basin.field.path]}</span>
                      )}
                    </p>
                  )}
                </DatasetRowItem>
              </ul>
            ) : (
              <div aria-hidden="true" className="space-y-2 px-3 py-3">
                <Skeleton className="h-4 w-1/4" />
                <Skeleton className="h-4 w-1/2" />
              </div>
            )}
          </DraftSection>
        )}

        {modelParameters && modelParameters.status !== "ready" && (
          <DraftSection title="Climate forcing" help="climate">
            {loading ? (
              <div role="status" aria-busy="true" className="space-y-3">
                <span className="sr-only">Loading the datasets…</span>
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : (
              <div role="status" className="space-y-2 text-sm text-muted-foreground">
                <p>
                  {modelParameters.status === "unavailable"
                    ? "The datasets can't be shown right now: this snapshot's init could not be read. You can still set everything else and submit."
                    : modelParameters.status === "error"
                      ? modelParameters.message
                      : null}
                </p>
                {modelParameters.status === "error" && onRetryModelParameters && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-10 sm:min-h-8"
                    onClick={onRetryModelParameters}
                  >
                    Try again
                  </Button>
                )}
              </div>
            )}
          </DraftSection>
        )}

        {view.climate.length > 0 && (
          <DraftSection title="Climate forcing" help="climate">
            <ul aria-label="Climate forcing" className="space-y-1" {...draftField("custom")}>
              {view.climate.map((row) => (
                <DatasetRowItem
                  key={row.field.path}
                  row={row}
                  period={period}
                  error={errors[row.field.path]}
                  onChange={() => pick(row.field)}
                  onReset={() => reset(row.field)}
                />
              ))}
            </ul>
          </DraftSection>
        )}

        {view.others.length > 0 && (
          <DraftSection title="Other data" help="data">
            <div className="space-y-2">
              {view.others.map((group) => (
                <OtherGroup
                  key={group.category}
                  category={group.category}
                  rows={group.rows}
                  errors={errors}
                  period={period}
                  onPick={(row) => pick(row.field)}
                  onReset={(row) => reset(row.field)}
                />
              ))}
            </div>
          </DraftSection>
        )}

        {rows.length > 0 && (
          <DraftSection help="data">
            {orphans.length > 0 && (
              <p role="status" className="flex items-start gap-1.5 text-xs font-medium text-warning">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {orphans.map((r) => fieldTitle(r.field)).join(", ")}: no single dataset of the new model input matches.
                  Choose a dataset for {orphans.length === 1 ? "it" : "each"} before submitting.
                </span>
              </p>
            )}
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
            {serverErrors.modelInput && <p className="text-xs text-destructive">{serverErrors.modelInput}</p>}
            <div {...draftField("modelInput")}>
              <button
                type="button"
                aria-expanded={inputsOpen || serverErrors.modelInput !== undefined}
                aria-controls={inputsId}
                onClick={() => setInputsOpen((v) => !v)}
                {...revealsDraftField("modelInput")}
                className="inline-flex min-h-10 items-center gap-1 rounded text-sm font-semibold text-foreground outline-none hover:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8"
              >
                <ChevronRight
                  aria-hidden="true"
                  className={cn("size-4 transition-transform motion-reduce:transition-none", (inputsOpen || serverErrors.modelInput !== undefined) && "rotate-90")}
                />
                Model inputs ({lines.length})
              </button>
              {(inputsOpen || serverErrors.modelInput !== undefined) && (
                <div id={inputsId} className="mt-2 space-y-3">
                  <ul className="space-y-1 text-sm leading-snug">
                    {lines.map((line) => (
                      <li key={line.id}>
                        {line.name}
                        {line.category ? ` (${line.category})` : ""}
                        {line.kind === "added" && <span className="text-primary"> · added by this draft</span>}
                        {line.kind === "replaces" && <span className="text-primary"> · replaces {line.replaces}</span>}
                      </li>
                    ))}
                  </ul>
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
                </div>
              )}
            </div>
          </DraftSection>
        )}
      </DraftPanel>
      {picker}
    </fieldset>
  );
}
