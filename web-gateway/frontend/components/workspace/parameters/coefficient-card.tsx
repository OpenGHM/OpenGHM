"use client";

import { useState } from "react";
import { revealsDraftField } from "@/components/workspace/draft-field";
import { FieldsDrawer } from "@/components/workspace/setting-fields-row";
import { useSectionHelp } from "@/components/workspace/wizard-help-context";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import { isChanged, isRemoved, type CustomParams, type ModelParameters, type ParamField } from "@/lib/workspace/model-parameters";
import type { HelpSection } from "@/lib/workspace/wizard-help";
import { cn } from "@/lib/utils";

/** Where a number sits on a range, as a percentage clamped to the track; null when it is no number or the range is empty. */
const position = (value: string | number | null | undefined, [lo, hi]: [number, number]): number | null => {
  const n = typeof value === "number" ? value : value == null || value === "" ? NaN : Number(value);
  if (!Number.isFinite(n) || hi <= lo) return null;
  return Math.min(100, Math.max(0, ((n - lo) / (hi - lo)) * 100));
};

/** Whether a number lies outside a range; false when it is no number. */
const outsideOf = (value: string | number | null | undefined, [lo, hi]: [number, number]): boolean => {
  const n = typeof value === "number" ? value : value == null || value === "" ? NaN : Number(value);
  return Number.isFinite(n) && (n < lo || n > hi);
};

/**
 * One calibration coefficient as a compact card (the design's `.cpar`): its label, its value in bold with the unit, its
 * init key, and a small range slider showing where the value sits on the usual range, with a dashed "was" marker once the
 * draft changed it; a key the snapshot does not set shows WBM's default with a muted "default" chip. The card is one button that opens the coefficient's drawer; a changed card has a primary ring.
 */
export function CoefficientCard({
  id,
  field,
  parent,
  help,
  eyebrow,
  value,
  unit,
  numeric,
  wasValue,
  wasNumeric,
  tree,
  custom,
  forks,
  datasetId,
  errors,
  fromCode,
  onApply,
}: {
  id: string;
  field: ParamField;
  parent: string;
  help?: HelpSection;
  eyebrow?: string;
  /** The value as a person reads it, without its unit. */
  value: string;
  unit: string | null;
  /** The value as a number or the text it came from, for the marker. */
  numeric: string | number | null;
  /** The snapshot's value, as text; shown once the draft changed it. */
  wasValue: string;
  wasNumeric: string | number | null;
  tree: ModelParameters | null;
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  datasetId: string;
  errors: Record<string, string>;
  fromCode: boolean;
  onApply: (custom: CustomParams | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const helpProps = useSectionHelp(help);
  // A draft that starts from code has no snapshot value to be "was" of, but a value it sets is not WBM's default.
  const set = isChanged(field.path, custom);
  const changed = set && !fromCode;
  const message = errors[field.path];
  const range = field.calibration;
  const at = range ? position(numeric, range) : null;
  const was = changed && range ? position(wasNumeric, range) : null;
  // The slider clamps to its track, so a value far outside the range needs its own words.
  const outside = range !== null && range !== undefined && outsideOf(numeric, range);
  return (
    <li {...helpProps} data-setting-row={id} data-changed={changed || undefined} className="min-w-0">
      <button
        type="button"
        aria-label={`Edit ${field.label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-setting-action={id}
        {...revealsDraftField("custom")}
        onClick={() => setOpen(true)}
        className={cn(
          "flex w-full flex-col gap-1.5 rounded-xl border bg-card px-3.5 py-3 text-left text-foreground outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 enabled:hover:border-primary/60 disabled:cursor-not-allowed motion-reduce:transition-none",
          changed ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border",
          message ? "border-destructive" : outside && "border-warning",
        )}
      >
        <span className="flex items-baseline justify-between gap-2.5">
          <span className="truncate text-[14.5px] font-semibold">{field.label}</span>
          <span className="flex shrink-0 items-baseline gap-1.5 text-base font-bold whitespace-nowrap tabular-nums">
            <span>
              <span>{value}</span>
              {unit && (
                <small className="text-[12.5px] font-medium text-muted-foreground">
                  {" "}
                  {unit}
                </small>
              )}
            </span>
            {changed && (
              <span className="inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-[12.5px] leading-none font-semibold text-primary">
                was {wasValue}
              </span>
            )}
          </span>
        </span>
        <span className="grid grid-cols-[minmax(0,1fr)_120px] items-center gap-3">
          <span className="flex min-w-0 items-center gap-1.5">
            <code className="truncate font-mono text-[13px] text-muted-foreground">{field.path}</code>
            {((!set && field.current === null) || isRemoved(field, custom)) && (
              <span
                aria-label="WBM default"
                className="inline-flex shrink-0 items-center rounded-full bg-muted px-1.5 text-[12px] leading-5 font-medium text-muted-foreground"
              >
                default
              </span>
            )}
          </span>
          {range && (
            <span
              role="img"
              aria-label={`${value} on the suggested range ${range[0]} to ${range[1]}`}
              className="relative h-1 rounded-full bg-muted"
            >
              {was !== null && (
                <span
                  aria-hidden="true"
                  style={{ left: `${was}%` }}
                  className="absolute -top-[3px] -ml-[5px] size-2.5 rounded-full border-[1.5px] border-dashed border-muted-foreground bg-white"
                />
              )}
              {at !== null && (
                <span
                  style={{ left: `${at}%` }}
                  className="absolute -top-[5px] -ml-[7px] size-3.5 rounded-full border-2 border-white bg-primary shadow-[0_0_0_1px_var(--color-primary)]"
                />
              )}
            </span>
          )}
        </span>
      </button>
      {message && <p className="px-1 pt-1 text-[13px] text-destructive">{message}</p>}
      {!message && outside && range && (
        <p className="px-1 pt-1 text-[13px] text-warning">
          Outside the suggested range, {range[0]} to {range[1]}.
        </p>
      )}
      {open && (
        <FieldsDrawer
          id={id}
          title={field.label}
          eyebrow={eyebrow}
          help={help}
          parent={parent}
          fields={[field]}
          tree={tree}
          custom={custom}
          forks={forks}
          datasetId={datasetId}
          errors={errors}
          onApply={onApply}
          onClose={() => setOpen(false)}
        />
      )}
    </li>
  );
}
