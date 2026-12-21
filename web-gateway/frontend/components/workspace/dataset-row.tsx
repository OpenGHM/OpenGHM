"use client";

import { useId, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronRight, Info, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CoverageView } from "@/components/workspace/coverage-bar";
import { cn } from "@/lib/utils";
import { initName, snapshotDatasetName, type DatasetRow } from "@/lib/workspace/dataset-choices";
import { coverageYears, describeMeta, rowName, rowTitle, type Period } from "@/lib/workspace/data-view";
import { isFileField } from "@/lib/workspace/model-parameters";
import { coverageMark, judgesCoverage, refKey, type DatasetRef } from "@/lib/workspace/dataset-coverage";
import { useDatasetCoverage } from "@/lib/workspace/use-dataset-coverage";

const MUTED = "text-[13px] leading-normal text-muted-foreground";
const PILL = "rounded-full px-2 py-0.5 text-[13px] leading-none font-semibold";

/**
 * One dataset the run reads, as a person names it: the plain title ("Precipitation"), the dataset, a
 * short line ("Daily · mm/day · 1980–2018") and, against the run period, the dataset's coverage as a
 * bar with a line in the warning colour when it does not cover the run. Change opens the picker; a
 * row the draft changed says so, names the snapshot's own dataset and has the way back.
 *
 * What an expert may want and a researcher does not (the init key, the path of the init and the
 * model input the dataset comes from) is behind Details, closed.
 *
 * `title` and `changed` are the row's own unless the step presents it as something else (the region,
 * the aggregation polygons, whose raster and table are one choice). `children` is a line under it.
 */
export function DatasetRowItem({
  row,
  title = rowTitle(row.field),
  changed = row.changed,
  period = null,
  error,
  note,
  network = null,
  children,
  onChange,
  onReset,
}: {
  row: DatasetRow;
  title?: string;
  changed?: boolean;
  /** The draft's run period, for the coverage bar. */
  period?: Period | null;
  error?: string;
  /** A line under the row: what the change means for the run. */
  note?: string;
  /** The draft's river network: a chosen dataset that covers less of it than it needs says so on the row. */
  network?: DatasetRef | null;
  children?: ReactNode;
  onChange: () => void;
  onReset: () => void;
}) {
  const { field, candidate } = row;
  const detailsId = useId();
  const [open, setOpen] = useState(false);
  const file = isFileField(field);
  const meta = describeMeta(candidate, field.unit);
  const input = candidate?.model_input;
  const ref = input && candidate?.disabled === null ? { model_input_id: input.id, value: candidate.value } : null;
  const infos = useDatasetCoverage(network, ref ? [ref] : [], judgesCoverage(field));
  const covered = ref ? coverageMark(infos[refKey(ref)]?.state) : null;
  return (
    <li
      data-dataset-path={field.path}
      data-changed={changed || undefined}
      className={cn(
        "rounded-lg px-3 py-3",
        changed && "bg-primary/[0.035] ring-1 ring-primary/20"
      )}
    >
      <div className="grid gap-x-5 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm leading-snug font-semibold text-foreground">{title}</span>
            {changed && <span className={cn(PILL, "bg-primary/10 text-primary")}>Changed</span>}
          </div>
          <p className="mt-1 text-sm leading-snug break-words text-foreground">{rowName(row)}</p>
          {meta !== "" && <p className={cn(MUTED, "mt-0.5")}>{meta}</p>}
          {!file && <CoverageView coverage={candidate?.temporal_coverage} period={period} className="mt-1.5 max-w-sm" />}
          {changed && (() => {
            const own = snapshotDatasetName(field);
            // the same name as the chosen dataset is told apart by the years it covers
            const own_c = (field.candidates ?? []).find((c) => c.current === true);
            const years = own === rowName(row) ? coverageYears(own_c?.temporal_coverage) : null;
            return <p className={cn(MUTED, "mt-0.5")}>Snapshot: {years ? `${own} (${years})` : own}</p>;
          })()}
          {children}
          {covered && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[13px] font-medium text-warning">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {covered}
            </p>
          )}
          {row.orphan && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[13px] font-medium text-warning">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {input?.name} is no longer one of this run&apos;s model inputs. Choose another dataset for it.
            </p>
          )}
          {note && (
            <p role="status" className="mt-1.5 flex items-start gap-1.5 text-[13px] text-muted-foreground">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{note}</span>
            </p>
          )}
          {error && <p className="mt-1.5 text-[13px] text-destructive">{error}</p>}
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((v) => !v)}
            className="mt-1.5 inline-flex min-h-8 items-center gap-0.5 rounded text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <ChevronRight aria-hidden="true" className={cn("size-3.5 transition-transform motion-reduce:transition-none", open && "rotate-90")} />
            Details
            <span className="sr-only"> of {title}</span>
          </button>
          {open && (
            <div id={detailsId} data-testid="dataset-details" className="space-y-0.5 pb-1">
              <code className="block font-mono text-[13px] leading-snug break-all text-muted-foreground">{field.path}</code>
              <code className="block font-mono text-[13px] leading-snug break-all text-muted-foreground">{row.value}</code>
              {file && candidate && <p className={cn(MUTED, "break-all")}>File: {initName(row.value)}</p>}
              <p className={MUTED}>
                {input ? `from ${input.name}` : "the snapshot's own file, not in the repository's list"}
              </p>
            </div>
          )}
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
          {changed && (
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
 * A dataset row that has no dataset yet (a draft from a WBM code version, whose inputs start empty): its title,
 * "Required" when the init cannot do without it, what it is (`hint`), what the checklist said (`message`), and the
 * one button that opens the picker.
 */
export function EmptyDatasetRow({
  path,
  title,
  hint,
  required,
  message,
  onChoose,
}: {
  path: string;
  title: string;
  hint?: string | null;
  required: boolean;
  /** What the backend's checklist said about it, when it did. */
  message?: string;
  onChoose: () => void;
}) {
  return (
    <li data-dataset-path={path} data-empty className="rounded-lg px-3 py-3">
      <div className="grid gap-x-5 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm leading-snug font-semibold text-foreground">{title}</span>
            {required && (
              <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-[13px] leading-none font-semibold text-destructive-text">
                Required
              </span>
            )}
          </div>
          <p className="mt-1 text-sm leading-snug text-muted-foreground">Not chosen</p>
          {hint && <p className={cn(MUTED, "mt-0.5")}>{hint}</p>}
          {message && <p className={cn("mt-1.5 text-[13px]", required ? "text-muted-foreground" : "text-destructive")}>{message}</p>}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Choose ${title}`}
          className="min-h-10 sm:min-h-8"
          onClick={onChoose}
        >
          Choose
        </Button>
      </div>
    </li>
  );
}
