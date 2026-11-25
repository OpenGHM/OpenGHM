"use client";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { draftField } from "@/components/workspace/draft-field";
import { DraftSection } from "@/components/workspace/draft-section";
import { ParamFieldView } from "@/components/workspace/model-parameters/model-parameters-section";
import type { DatasetFork } from "@/lib/jobs/types";
import { splitTree, type CustomParams, type ParamField, type ParamNode } from "@/lib/workspace/model-parameters";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

/** The fields of a group, in the tree's order, at any depth. */
function fieldsOf(nodes: readonly ParamNode[]): ParamField[] {
  return nodes.flatMap((node) => (node.kind === "field" ? [node] : node.kind === "group" ? fieldsOf(node.children) : []));
}

/**
 * The "Spin-up" section of the Period step: the tree's spin-up group (the loops, the start and end of
 * the spin-up period and, where the snapshot's WBM version has it, whether to save its aggregates) lifted
 * out of the parameter tree and drawn as plain fields. They are the tree's own fields drawn by the tree's
 * own row (`ParamFieldView`), so a value is written to `custom_params` under the same init key
 * (`Spinup.Loops`, `Spinup.Start`, ...), checked and reset as it is there. The group is no longer in the
 * Model step's parameter tree, so no field is edited in two places.
 *
 * Without the tree (loading, or not readable) the section says so; the run period above it does not wait.
 */
export function SpinupSection({
  state,
  datasetId,
  custom,
  forks = null,
  errors = {},
  onChange,
  onRetry,
}: {
  state: ModelParametersState;
  datasetId: string;
  custom: CustomParams | null;
  forks?: readonly DatasetFork[] | null;
  /** The backend's message by init key path. */
  errors?: Record<string, string>;
  onChange: (custom: CustomParams | null, forks?: DatasetFork[] | null) => void;
  onRetry?: () => void;
}) {
  const group = state.status === "ready" ? splitTree(state.tree.groups).spinup : null;
  if (state.status === "ready" && !group) return null;
  return (
    <DraftSection title="Spin-up" help="spinup">
      <p className="text-sm leading-snug text-muted-foreground">
        Spin-up runs the model over a period before the run starts, repeated for the number of loops, so that soil
        moisture and groundwater settle. Leave the loops at 0 for no spin-up.
      </p>
      {state.status === "loading" && (
        <div role="status" aria-busy="true" className="space-y-3">
          <span className="sr-only">Loading the spin-up settings…</span>
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-10 w-full" />
        </div>
      )}
      {(state.status === "unavailable" || state.status === "error") && (
        <div role="status" className="space-y-2 text-sm text-muted-foreground">
          <p>
            {state.status === "unavailable"
              ? "The spin-up settings can't be shown right now: this snapshot's init could not be read. You can still set everything else and submit."
              : state.message}
          </p>
          {state.status === "error" && onRetry && (
            <Button type="button" variant="outline" size="sm" className="min-h-10 sm:min-h-8" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      )}
      {group && (
        <div {...draftField("custom")} className="divide-y divide-border/60">
          {fieldsOf(group.children).map((field) => (
            <ParamFieldView
              key={field.path}
              field={field}
              custom={custom}
              forks={forks}
              datasetId={datasetId}
              error={errors[field.path]}
              advanced={field.tier === "advanced" || undefined}
              update={onChange}
            />
          ))}
        </div>
      )}
    </DraftSection>
  );
}
