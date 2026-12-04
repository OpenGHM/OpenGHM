"use client";

import { useMemo, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { ChevronRight } from "lucide-react";
import { AllParametersDrawer, ALL_PARAMETERS_ID, classifyDrawerParameters, requestDrawerKey } from "@/components/workspace/parameters/all-parameters-drawer";
import { SectionHeader } from "@/components/workspace/section-header";
import { CoefficientCard } from "@/components/workspace/parameters/coefficient-card";
import { isCodeRef } from "@/lib/jobs/basis";
import type { JobParameters } from "@/lib/jobs/types";
import { forksIfChanged, type DatasetFork } from "@/lib/workspace/dataset-forks";
import { coefficientItems } from "@/lib/workspace/parameter-list";
import { cn } from "@/lib/utils";
import { displayValue, effectiveValue, isChanged, isRemoved, type CustomParams, type ParamField } from "@/lib/workspace/model-parameters";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

const LINE = "Calibration coefficients that apply to this setup";

/** What a coefficient is set to, as a person reads it: its value without the unit (the card shows that apart), else WBM's default. */
const valueOf = (
  field: ParamField,
  custom: CustomParams | null,
): { text: string; unit: string | null; raw: string | number | null } => {
  // a key the draft removes from the init runs with WBM's default
  const raw = isRemoved(field, custom) ? field.default : (effectiveValue(field, custom) ?? field.default);
  const shown = displayValue({ ...field, unit: null }, raw);
  const numeric = raw !== null && raw !== "" && Number.isFinite(Number(raw));
  return { text: shown, unit: numeric ? field.unit : null, raw };
};

/**
 * The Model parameters section (ADR 0055): the calibration coefficients that apply to this setup, each a row with its
 * value and unit, a "was" mark once the draft changes it, and its init key; "N of M" says how many apply. A coefficient
 * that needs something that is off (a process, a method) is not a row: it is listed under the rows with what it needs,
 * and becomes one when that is on. "More parameters" opens a drawer with the other parameters of the model, which have no place in the sections above:
 * every one is listed at once with its control (the init's value, else WBM's default), and Reset on a key the draft changed.
 *
 * Where the tree gives a usual range for a coefficient (the tree's `calibration`) the card and the drawer show it; its
 * source is not shown. Nothing is suggested that the tree does not carry.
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
  const items = useMemo(
    () => (tree ? coefficientItems(tree, custom, opened, errors) : []),
    [tree, custom, opened, errors],
  );
  const setKeys = useMemo(
    () =>
      tree
        ? classifyDrawerParameters(tree, custom, opened, errors)
            .filter(({ p }) => p.field.current !== null || isChanged(p.field.path, custom))
            .map((item) => {
              const { field } = item.p;
              const changed = isChanged(field.path, custom) && !isCodeRef(datasetId);
              const text = isRemoved(field, custom)
                ? `WBM default: ${displayValue(field, field.default)}`
                : displayValue(field, effectiveValue(field, custom) ?? field.default);
              return { field, applies: item.applies, why: item.why, changed, text };
            })
        : [],
    [tree, custom, opened, errors, datasetId],
  );
  const eyebrow = "Model parameters";
  const fromCode = isCodeRef(datasetId);
  const set = (change: Partial<JobParameters>) => onParametersChange({ ...parameters, ...change });

  if (state.status === "loading") {
    return (
      <div className="space-y-4">
        <SectionHeader section="parameters">
          The calibration coefficients of the model and its other parameters.
        </SectionHeader>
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
        <SectionHeader section="parameters">
          The calibration coefficients of the model and its other parameters.
        </SectionHeader>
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
  return (
    <div className="space-y-4">
      <SectionHeader section="parameters">
        The calibration coefficients of the model and its other parameters.
      </SectionHeader>
      <fieldset disabled={disabled} className="min-w-0 space-y-3 border-0 p-0">
        {error && <p className="text-[13px] text-destructive">{error}</p>}
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
          <p className="text-[14px] font-semibold text-foreground">
            {LINE}{" "}
            <span className="font-medium text-muted-foreground tabular-nums">
              · {applying.length} of {items.length}
            </span>
          </p>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={all}
            data-setting-action={ALL_PARAMETERS_ID}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-[10px] bg-transparent px-0 text-[14.5px] font-semibold whitespace-nowrap text-primary outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
            onClick={() => setAll(true)}
          >
            More parameters
            <ChevronRight className="size-[15px]" aria-hidden="true" />
          </button>
        </div>
        {applying.length === 0 ? (
          <p className="rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
            No calibration coefficient applies to these choices yet.
          </p>
        ) : (
          <ul aria-label="Calibration coefficients" className="grid grid-cols-1 gap-2 min-[900px]:grid-cols-2">
            {applying.map(({ placed }) => {
              const { field } = placed;
              const now = valueOf(field, custom);
              const was = valueOf(field, null);
              return (
                <CoefficientCard
                  key={field.path}
                  id={`parameter:${field.path}`}
                  field={field}
                  eyebrow={eyebrow}
                  help="coefficients"
                  parent={placed.parent}
                  value={now.text}
                  unit={now.unit}
                  numeric={now.raw}
                  wasValue={was.text}
                  wasNumeric={was.raw}
                  tree={tree}
                  custom={custom}
                  forks={forks}
                  datasetId={datasetId}
                  errors={errors}
                  fromCode={fromCode}
                  onApply={(next) => set({ custom_params: next })}
                />
              );
            })}
          </ul>
        )}
        {waiting.length > 0 && (
          <ul className="space-y-0.5 px-1 text-[13.5px] leading-normal text-muted-foreground">
            {waiting.map(({ placed, why }) => (
              <li key={placed.field.path} data-param-path={placed.field.path}>
                <span className="font-medium text-foreground">{placed.field.label}</span>: {why}
              </li>
            ))}
          </ul>
        )}
        {setKeys.length > 0 && (
          <div className="space-y-2 pt-1">
            <p className="text-[14px] font-semibold text-foreground">
              More parameters set for this run{" "}
              <span className="font-medium text-muted-foreground tabular-nums">· {setKeys.length}</span>
            </p>
            <ul aria-label="More parameters set for this run" className="flex flex-wrap gap-2">
              {setKeys.map(({ field, applies, why, changed, text }) => (
                <li key={field.path} data-summary-path={field.path} className="min-w-0">
                  <button
                    type="button"
                    aria-label={`Edit ${field.label}`}
                    aria-haspopup="dialog"
                    onClick={() => {
                      requestDrawerKey(field.path);
                      setAll(true);
                    }}
                    className={cn(
                      "inline-flex min-h-9 max-w-full items-baseline gap-2 rounded-xl border bg-card px-3 py-1.5 text-left text-[13.5px] outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 enabled:hover:border-primary/60 disabled:cursor-not-allowed",
                      changed ? "border-primary bg-primary/5" : "border-border",
                      !applies && "text-muted-foreground",
                    )}
                  >
                    <span className={cn("font-semibold", applies && "text-foreground")}>{field.label}</span>
                    <span className="tabular-nums">{text}</span>
                    {changed && (
                      <span className="inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-[12.5px] leading-none font-semibold text-primary">
                        changed
                      </span>
                    )}
                    {!applies && why && <span className="text-[12.5px]">{why}</span>}
                  </button>
                </li>
              ))}
            </ul>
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
