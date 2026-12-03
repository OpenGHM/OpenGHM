"use client";

import { useMemo, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { AllParametersDrawer, ALL_PARAMETERS_ID } from "@/components/workspace/parameters/all-parameters-drawer";
import { SectionHeader } from "@/components/workspace/section-header";
import { FieldsSettingRow } from "@/components/workspace/setting-fields-row";
import { SettingsCard } from "@/components/workspace/setting-row";
import { isCodeRef } from "@/lib/jobs/basis";
import type { JobParameters } from "@/lib/jobs/types";
import { forksIfChanged, type DatasetFork } from "@/lib/workspace/dataset-forks";
import { coefficientItems, drawerParameters, rangeSources } from "@/lib/workspace/parameter-list";
import { displayValue, effectiveValue, type CustomParams, type ParamField } from "@/lib/workspace/model-parameters";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

const LINE = "Calibration coefficients that apply to this setup";

/** What a coefficient is set to, as a person reads it: its value, else WBM's default. */
const valueOf = (field: ParamField, custom: CustomParams | null): string => {
  const value = effectiveValue(field, custom);
  return displayValue(field, value ?? field.default);
};

/** The usual range of a coefficient, when the tree gives one: "usually 2–20". */
const range = (field: ParamField): string | null =>
  field.calibration ? `usually ${field.calibration[0]}–${field.calibration[1]}` : null;

/**
 * The Model parameters section (ADR 0055): the calibration coefficients that apply to this setup, each a row with its
 * value and unit, a "was" mark once the draft changes it, and its init key; "N of M" says how many apply. A coefficient
 * that needs something that is off (a process, a method) is not a row: it is listed under the rows with what it needs,
 * and becomes one when that is on. "All parameters" opens a drawer with every other parameter of the model that has no
 * place in the sections above, with a search.
 *
 * Where the tree gives a usual range for a coefficient the row says it and the drawer shows it, with its source (the
 * tree's `calibration`); nothing is suggested that the tree does not carry.
 */
export function ParametersSection({
  state,
  datasetId,
  parameters,
  errors = {},
  error = null,
  disabled = false,
  opened,
  onParametersChange,
}: {
  state: ModelParametersState;
  datasetId: string;
  parameters: JobParameters;
  errors?: Record<string, string>;
  /** What the server said about the set of parameters as a whole, when its first key is a coefficient or a parameter. */
  error?: string | null;
  disabled?: boolean;
  opened: ReadonlySet<string>;
  onParametersChange: (parameters: JobParameters) => void;
}) {
  const [all, setAll] = useState(false);
  const tree = state.status === "ready" ? state.tree : null;
  const custom = parameters.custom_params;
  const forks = parameters.forks ?? null;
  const items = useMemo(() => (tree ? coefficientItems(tree, custom, opened, errors) : []), [tree, custom, opened, errors]);
  const keys = useMemo(() => (tree ? drawerParameters(tree).length : 0), [tree]);
  const eyebrow = "Model parameters";
  const fromCode = isCodeRef(datasetId);
  const set = (change: Partial<JobParameters>) => onParametersChange({ ...parameters, ...change });

  if (state.status === "loading") {
    return (
      <div className="space-y-4">
        <SectionHeader section="parameters">The calibration coefficients of the model and its other parameters.</SectionHeader>
        <div role="status" aria-busy="true" className="space-y-3 rounded-2xl border border-border bg-card px-5 py-4">
          <span className="sr-only">Loading the parameters…</span>
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-10 w-full" />
        </div>
      </div>
    );
  }
  if (!tree) {
    return (
      <div className="space-y-4">
        <SectionHeader section="parameters">The calibration coefficients of the model and its other parameters.</SectionHeader>
        <p role="status" className="rounded-2xl border border-border bg-card px-5 py-4 text-sm text-muted-foreground">
          {state.status === "unavailable"
            ? "The parameters can't be shown right now: this snapshot's init could not be read. You can still set everything else and submit."
            : state.status === "error"
              ? state.message
              : ""}
        </p>
      </div>
    );
  }

  const applying = items.filter((i) => i.applies);
  const waiting = items.filter((i) => !i.applies);
  const sources = rangeSources(applying);
  return (
    <div className="space-y-4">
      <SectionHeader section="parameters">The calibration coefficients of the model and its other parameters.</SectionHeader>
      <fieldset disabled={disabled} className="min-w-0 space-y-3 border-0 p-0">
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1">
          <p className="text-sm font-semibold text-foreground">
            {LINE} <span className="font-normal text-muted-foreground tabular-nums">· {applying.length} of {items.length}</span>
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-haspopup="dialog"
            aria-expanded={all}
            data-setting-action={ALL_PARAMETERS_ID}
            className="min-h-10 sm:min-h-8"
            onClick={() => setAll(true)}
          >
            All parameters · {keys} init keys
          </Button>
        </div>
        <SettingsCard label="Calibration coefficients">
          {applying.length === 0 ? (
            <li className="px-5 py-4 text-sm text-muted-foreground">No calibration coefficient applies to these choices yet.</li>
          ) : (
            applying.map(({ placed }) => {
              const { field } = placed;
              const rangeText = range(field);
              return (
                <FieldsSettingRow
                  key={field.path}
                  id={`parameter:${field.path}`}
                  title={field.label}
                  eyebrow={eyebrow}
                  help="coefficients"
                  parent={placed.parent}
                  fields={[field]}
                  summary={valueOf(field, custom)}
                  summaryOf={fromCode ? null : valueOf(field, null)}
                  meta={
                    <>
                      <code className="font-mono">{field.path}</code>
                      {rangeText ? ` · ${rangeText}` : null}
                    </>
                  }
                  tree={tree}
                  custom={custom}
                  forks={forks}
                  datasetId={datasetId}
                  errors={errors}
                  fromCode={fromCode}
                  onApply={(next) => set({ custom_params: next })}
                />
              );
            })
          )}
        </SettingsCard>
        {(sources.length > 0 || waiting.length > 0) && (
          <div className="space-y-1 px-1 text-xs leading-normal text-muted-foreground">
            {sources.length > 0 && (
              <p>
                Usual ranges are from {sources.join("; ")}. Of its {items.length} coefficients, {applying.length}{" "}
                {applying.length === 1 ? "applies" : "apply"} here.
              </p>
            )}
            {waiting.length > 0 && (
              <ul className="space-y-0.5">
                {waiting.map(({ placed, why }) => (
                  <li key={placed.field.path} data-param-path={placed.field.path}>
                    <span className="font-medium text-foreground">{placed.field.label}</span>: {why}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </fieldset>
      {all && (
        <AllParametersDrawer
          tree={tree}
          custom={custom}
          forks={forks}
          datasetId={datasetId}
          errors={errors}
          opened={opened}
          onApply={(next: CustomParams | null, nextForks: DatasetFork[] | null) => {
            const changed = forksIfChanged(forks, nextForks);
            set(changed === undefined ? { custom_params: next } : { custom_params: next, forks: changed });
          }}
          onClose={() => setAll(false)}
        />
      )}
    </div>
  );
}
