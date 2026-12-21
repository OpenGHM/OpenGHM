"use client";

import { useId, useState, type ReactNode } from "react";
import { AlertTriangle, Minus, Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { draftField } from "@/components/workspace/draft-field";
import { DraftSection } from "@/components/workspace/draft-section";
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
    <div id={id} className="text-[13.5px] text-warning">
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
  "inline-flex h-12 w-11 shrink-0 items-center justify-center bg-muted text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-4 focus-visible:ring-primary/12 disabled:pointer-events-none disabled:opacity-40 motion-reduce:transition-none";

/** The note for cores under what the estimate asks for: the server raises them, so it says what is asked instead. */
function describeCoresRaised(cores: number | null, estimate: ComputeEstimate): { short: string; why: string } | null {
  if (cores === null || !Number.isInteger(cores) || cores < 1 || cores >= estimate.cores) return null;
  const word = cores === 1 ? "core" : "cores";
  const needed = (estimate.memory_bytes / 1e9).toFixed(1);
  return {
    short: `${cores} ${word} would be too few: Anvil is asked for ${estimate.cores}.`,
    why:
      `This run needs about ${needed} GB. On Anvil's shared partition each core brings about ${sharedMemoryGb(1)} GB, ` +
      `so ${cores} ${word} give only ${sharedMemoryGb(cores)} GB and ${estimate.cores} give ${sharedMemoryGb(estimate.cores)} GB. ` +
      `The gateway raises the request to ${estimate.cores} cores so the simulation is not stopped for running out of memory.`,
  };
}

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
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h4 className="text-[14px] font-[650] text-foreground">Memory</h4>
        <p className="text-[14px] text-muted-foreground">
          {needed} GB needed of {given} GB
        </p>
      </div>
      <div role="img" aria-label={label} className="relative h-3 overflow-hidden rounded-full bg-muted">
        <span className="absolute inset-y-0 left-0 rounded-full bg-primary/[0.22]" style={{ width: `${(givenMb / scale) * 100}%` }} />
        <span className="absolute inset-y-0 left-0 rounded-full bg-primary" style={{ width: `${(neededMb / scale) * 100}%` }} />
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-[13.5px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <i aria-hidden="true" className="size-2.5 rounded-[3px] bg-primary" />
          Needed by this run
        </span>
        <span className="inline-flex items-center gap-1.5">
          <i aria-hidden="true" className="size-2.5 rounded-[3px] bg-primary/[0.22]" />
          Given by {cores} {cores === 1 ? "core" : "cores"} ({sharedMemoryGb(1)} GB each)
        </span>
      </p>
      <p className="text-[13.5px] leading-[1.5] text-muted-foreground">
        On Anvil&apos;s shared partition each core brings its own share of memory, so fewer cores than recommended can run out of memory. More cores add memory. WBM uses at most 8 threads, so cores past 8 do not speed it up; the estimate comes from measured runs and does not change with the core count, and extra cores use up more of your allocation.
      </p>
    </div>
  );
}

/**
 * The Compute section of the settings page: the one thing a user may change about how SLURM runs the draft, the
 * cores, as a stepper with quick choices under it (the snapshot's recommendation first, 2, 4 and 8); the memory the
 * run needs against what the cores give, when an estimate says what it needs; and `children`, the figures the
 * cores lead to (estimated time, what Time limit, the input cache), then the note on what is the gateway's.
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
  sizing = false,
  serverErrors = {},
  onChange,
  children,
}: {
  config: SlurmConfig;
  /** The snapshot's own `recommendedCompute`; null when it could not be loaded. */
  recommended: Recommended | null;
  /** What the checks estimated for the run (ADR 0048): its memory and the cores it is asked for. */
  estimate?: ComputeEstimate | null;
  /** The checks are still being asked, so what the run needs is not known yet: the snapshot's own cores (what its
   *  reference run held) are not shown in its place, as they would flip to the estimate's a moment later. */
  sizing?: boolean;
  /** What the server said about a value it did not take. */
  serverErrors?: { cores?: string };
  onChange: (config: SlurmConfig) => void;
  children?: ReactNode;
}) {
  const id = useId();
  const errors = validateSlurmConfig(config);
  const coresError = errors.cores ?? serverErrors.cores;
  // With an estimate the run is asked for the estimate's cores (the server raises fewer), so a figure under them is
  // not "below the snapshot's recommendation" (that stands for the snapshot's own run) but a request that is raised.
  const unsized = sizing && !estimate;
  const raised = estimate ? describeCoresRaised(config.cores, estimate) : null;
  const coresWarning = estimate ? (raised?.short ?? null) : unsized ? null : describeCoresBelowRecommendedShort(config, recommended);
  const coresWarningId = coresWarning ? `${id}-cores-warning` : undefined;
  const errorId = coresError ? `${id}-cores-error` : undefined;
  // What the run is asked for is the estimate's cores (memory with headroom, ADR 0048) when the checks have one, not the
  // snapshot's recommendation: that one stands for the snapshot's own run. When the draft's cores are below what the
  // estimate asks the server raises them, so the estimate's figure is the recommendation then too; at or above, the
  // draft's own cores are what is asked and the snapshot's figure stands.
  const sized: Recommended | null = unsized ? null : estimate ? { walltime: recommended?.walltime ?? "", cores: estimate.needed_cores ?? estimate.cores } : recommended;
  const current = config.cores ?? sized?.cores ?? null;
  const set = (cores: number | null) => onChange({ ...config, cores });
  const step = (by: number) => set(Math.min(MAX_CORES, Math.max(1, (Number.isInteger(current) ? (current as number) : 1) + by)));
  const quick = [...new Set(QUICK_CORES)].filter((n) => n !== sized?.cores);
  const givenCores = estimate?.cores ?? current;
  const chip = (pressed: boolean) =>
    cn(
      "inline-flex min-h-10 items-center rounded-full border px-[11px] text-[13.5px] font-semibold outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none sm:min-h-8",
      pressed ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground hover:bg-accent hover:text-accent-foreground"
    );

  return (
    <DraftSection help="compute" className="space-y-0 divide-y divide-border p-0 sm:p-0">
      <div className="grid items-center gap-x-8 gap-y-6 px-6 py-[22px] lg:grid-cols-[auto_minmax(0,1fr)]">
        <div className="space-y-2">
          {coresWarning && (
            <Warning
              id={coresWarningId}
              short={coresWarning}
              why={(estimate ? raised?.why : describeCoresBelowRecommended(config, recommended)) as string}
            />
          )}
          <Label htmlFor={`${id}-cores`} className="text-[14px] leading-snug font-semibold text-foreground">
            Cores
          </Label>
          <div role="group" aria-label="Stepper" className="inline-flex items-center overflow-hidden rounded-xl border-[1.5px] border-input bg-card">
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
              className="h-12 w-16 rounded-none border-0 bg-card px-0 text-center text-[22px] font-bold tabular-nums shadow-none focus-visible:ring-0 md:text-[22px]"
              placeholder={sized ? String(sized.cores) : unsized ? "…" : "Auto"}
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
          {!sized && config.cores === null && (
            <p className="max-w-[16rem] text-[13.5px] leading-[1.45] text-muted-foreground">
              {unsized ? "Sizing the run…" : "Chosen for you once the run can be sized."} Type a number to choose your own.
            </p>
          )}
          {coresError && (
            <p id={errorId} className="text-[13.5px] text-destructive">
              {coresError}
            </p>
          )}
          <div role="group" aria-label="Quick choices" className="mt-2.5 flex flex-wrap gap-1.5">
            {sized && (
              <button
                type="button"
                aria-pressed={config.cores === null || config.cores === sized.cores}
                onClick={() => set(null)}
                className={chip(config.cores === null || config.cores === sized.cores)}
              >
                {sized.cores} · recommended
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
