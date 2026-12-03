"use client";

import { useId, useState, type ReactNode } from "react";
import { AlertTriangle, Minus, Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { draftField } from "@/components/workspace/draft-field";
import { DraftSection, FIELD_INPUT, FIELD_LABEL } from "@/components/workspace/draft-section";
import {
  ANVIL_SHARED_MB_PER_CORE,
  describeCoresBelowRecommended,
  describeCoresBelowRecommendedShort,
  sharedMemoryGb,
  validateSlurmConfig,
  type Recommended,
} from "@/lib/jobs/compute";
import { MAX_CORES, type ComputeEstimate, type SlurmConfig } from "@/lib/jobs/types";
import { cn } from "@/lib/utils";

/** A warning in one line, with the long explanation one click away. */
function Warning({ id, short, why }: { id?: string; short: string; why: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div id={id} className="text-xs text-warning">
      <p className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">
          {short}{" "}
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="inline-flex min-h-8 items-center rounded font-medium underline underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {open ? "Hide" : "Why?"}
          </button>
        </span>
      </p>
      {open && <p className="ml-5 mt-1 break-words text-muted-foreground">{why}</p>}
    </div>
  );
}

const STEP_BUTTON =
  "inline-flex size-[46px] shrink-0 items-center justify-center rounded-lg border-[1.5px] border-input bg-background text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-4 focus-visible:ring-primary/12 disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none";

/** The numbers the quick choices offer besides the recommendation. */
const QUICK_CORES = [2, 4, 8];

/**
 * The memory a run needs against the memory its cores give (`ANVIL_SHARED_MB_PER_CORE` each), as two layers of one
 * bar and a legend. Only drawn when an estimate says what the run needs (`memory_bytes`).
 */
function MemoryBlock({ neededBytes, cores }: { neededBytes: number; cores: number }) {
  const givenMb = cores * ANVIL_SHARED_MB_PER_CORE;
  const neededMb = neededBytes / 1e6;
  const scale = Math.max(givenMb, neededMb);
  const needed = (neededMb / 1000).toFixed(1);
  const given = sharedMemoryGb(cores);
  const label = `The run needs about ${needed} GB; ${cores} ${cores === 1 ? "core gives" : "cores give"} ${given} GB`;
  return (
    <div className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <h4 className="text-sm font-semibold text-foreground">Memory</h4>
        <p className="text-[13px] text-muted-foreground">
          {needed} GB needed of {given} GB
        </p>
      </div>
      <div role="img" aria-label={label} className="relative h-3 overflow-hidden rounded-full bg-muted">
        <span className="absolute inset-y-0 left-0 rounded-full bg-primary/20" style={{ width: `${(givenMb / scale) * 100}%` }} />
        <span className="absolute inset-y-0 left-0 rounded-full bg-primary" style={{ width: `${(neededMb / scale) * 100}%` }} />
      </div>
      <p className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <i aria-hidden="true" className="size-2.5 rounded-sm bg-primary" />
          Needed by this run
        </span>
        <span className="inline-flex items-center gap-1.5">
          <i aria-hidden="true" className="size-2.5 rounded-sm bg-primary/20" />
          Given by {cores} {cores === 1 ? "core" : "cores"} ({sharedMemoryGb(1)} GB each)
        </span>
      </p>
    </div>
  );
}

/**
 * The Compute section of the settings page: the one thing a user may change about how SLURM runs the draft, the
 * cores, as a stepper with quick choices under it (the snapshot's recommendation first, 2, 4 and 8); the memory the
 * run needs against what the cores give, when an estimate says what it needs; and `children`, the figures the
 * cores lead to (estimated time, what SLURM asks for, the input cache), then the note on what is the gateway's.
 *
 * Left empty, the cores mean the snapshot's recommendation (the placeholder, and the recommended chip, which
 * empties it). The limit is the input's own (`max`) and is spoken of only when a value is over it. The walltime is
 * not the user's (the recommendation with headroom, held to a time limit), and the account and partition are the
 * gateway's (one shared allocation, ADR 0024), so none of them is a field.
 *
 * A warning stands above the stepper, one line with the long reason behind "Why": cores below what the snapshot
 * recommends (memory comes with cores). A value that is refused (here or by the server) has its message under it.
 */
export function ComputeSection({
  config,
  recommended,
  estimate = null,
  serverErrors = {},
  onChange,
  children,
}: {
  config: SlurmConfig;
  /** The snapshot's own `recommendedCompute`; null when it could not be loaded. */
  recommended: Recommended | null;
  /** What the checks estimated for the run (ADR 0048): its memory and the cores it is asked for. */
  estimate?: ComputeEstimate | null;
  /** What the server said about a value it did not take. */
  serverErrors?: { cores?: string };
  onChange: (config: SlurmConfig) => void;
  children?: ReactNode;
}) {
  const id = useId();
  const errors = validateSlurmConfig(config);
  const coresError = errors.cores ?? serverErrors.cores;
  const coresWarning = describeCoresBelowRecommendedShort(config, recommended);
  const coresWarningId = coresWarning ? `${id}-cores-warning` : undefined;
  const errorId = coresError ? `${id}-cores-error` : undefined;
  const current = config.cores ?? recommended?.cores ?? null;
  const set = (cores: number | null) => onChange({ ...config, cores });
  const step = (by: number) => set(Math.min(MAX_CORES, Math.max(1, (Number.isInteger(current) ? (current as number) : 1) + by)));
  const quick = [...new Set(QUICK_CORES)].filter((n) => n !== recommended?.cores);
  const givenCores = estimate?.cores ?? current;
  const chip = (pressed: boolean) =>
    cn(
      "inline-flex min-h-10 items-center rounded-full border px-3.5 text-[13px] font-semibold outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none sm:min-h-8",
      pressed ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-accent-foreground"
    );

  return (
    <DraftSection help="compute" className="space-y-0 divide-y divide-border p-0 sm:p-0">
      <div className="grid gap-6 px-5 py-6 sm:px-[30px] sm:py-[26px] lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <div className="space-y-3">
          {coresWarning && (
            <Warning
              id={coresWarningId}
              short={coresWarning}
              why={describeCoresBelowRecommended(config, recommended) as string}
            />
          )}
          <Label htmlFor={`${id}-cores`} className={FIELD_LABEL}>
            Cores
          </Label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Fewer cores"
              disabled={current !== null && current <= 1}
              onClick={() => step(-1)}
              className={STEP_BUTTON}
            >
              <Minus aria-hidden="true" className="size-4" />
            </button>
            <Input
              id={`${id}-cores`}
              {...draftField("cores")}
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_CORES}
              step={1}
              className={`${FIELD_INPUT} w-24 text-center text-lg font-mono md:text-lg`}
              placeholder={recommended ? String(recommended.cores) : "Recommended"}
              value={config.cores ?? ""}
              aria-invalid={coresError !== undefined}
              aria-describedby={[errorId, coresWarningId].filter(Boolean).join(" ") || undefined}
              onChange={(e) => set(e.target.value === "" ? null : Number(e.target.value))}
            />
            <button
              type="button"
              aria-label="More cores"
              disabled={current !== null && current >= MAX_CORES}
              onClick={() => step(1)}
              className={STEP_BUTTON}
            >
              <Plus aria-hidden="true" className="size-4" />
            </button>
          </div>
          {coresError && (
            <p id={errorId} className="text-xs text-destructive">
              {coresError}
            </p>
          )}
          <div role="group" aria-label="Quick choices" className="flex flex-wrap gap-2">
            {recommended && (
              <button
                type="button"
                aria-pressed={config.cores === null || config.cores === recommended.cores}
                onClick={() => set(null)}
                className={chip(config.cores === null || config.cores === recommended.cores)}
              >
                {recommended.cores} · recommended
              </button>
            )}
            {quick.map((n) => (
              <button key={n} type="button" aria-pressed={config.cores === n} onClick={() => set(n)} className={chip(config.cores === n)}>
                {n}
              </button>
            ))}
          </div>
        </div>
        {estimate && givenCores !== null && Number.isInteger(givenCores) && givenCores >= 1 && (
          <MemoryBlock neededBytes={estimate.memory_bytes} cores={givenCores} />
        )}
      </div>
      {children}
    </DraftSection>
  );
}
