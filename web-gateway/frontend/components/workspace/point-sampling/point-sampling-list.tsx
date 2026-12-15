"use client";

import { useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { HUE } from "@/lib/jobs/status-hue";
import {
  isActive,
  periodText,
  pointsText,
  snapText,
  STATE_HUE,
  stateText,
  variableLabel,
  whenText,
  type VariableOption,
} from "@/lib/point-sampling/format";
import type { PointSampling } from "@/lib/point-sampling/types";
import type { SamplingActions } from "./point-sampling-section";
import { cn } from "@/lib/utils";

/** A sampling's state as a badge in the run page's status hues; a state is always named in words too. */
export function StateBadge({ sampling }: { sampling: Pick<PointSampling, "state" | "cancel_requested"> }) {
  return (
    <span
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap",
        HUE[STATE_HUE[sampling.state]].badge
      )}
    >
      {isActive(sampling) && <Loader2 className="size-3 motion-safe:animate-spin" aria-hidden="true" />}
      {stateText(sampling)}
    </span>
  );
}

export function PointSamplingListSkeleton() {
  return (
    <div role="status" aria-label="Loading point samplings" className="flex flex-col gap-2">
      {[0, 1].map((i) => (
        <Skeleton key={i} className="h-16 w-full rounded-xl" />
      ))}
    </div>
  );
}

/**
 * The run's samplings, newest first. Each row opens the sampling; the state changes in place as the
 * section polls (the list is a live region, so a change is read out).
 */
export function PointSamplingList({
  items,
  options,
  onOpen,
  onNew,
  actions,
  onProblem,
}: {
  items: PointSampling[];
  options: VariableOption[] | null;
  onOpen: (id: string) => void;
  onNew: () => void;
  actions: SamplingActions;
  /** Where a failed Cancel or Delete is said (the section shows it above the list). */
  onProblem: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const act = async (s: PointSampling, what: "cancel" | "remove") => {
    if (busy) return;
    onProblem(null);
    setBusy(s.id);
    const problem = await actions[what](s);
    setBusy(null);
    setConfirming(null);
    onProblem(problem);
  };
  if (items.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-xl bg-muted/50 p-5">
        <p className="text-[15px] font-medium">No point samplings yet</p>
        <p className="text-[13.5px] text-muted-foreground">Sample this run&apos;s output at the points you choose, for example gauging stations.</p>
        <Button type="button" onClick={onNew}>
          <Plus aria-hidden="true" />
          New point sampling
        </Button>
      </div>
    );
  }
  return (
    <ul aria-live="polite" aria-label="Point samplings of this run" className="flex flex-col divide-y rounded-xl border">
      {items.map((s) => (
        <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-3.5">
          <div className="min-w-0">
            <p className="text-[14.5px] font-semibold break-words">{variableLabel(s.variable, options)}</p>
            <p className="text-[13px] text-muted-foreground">
              {periodText(s)} · {pointsText(s.points.length)} · {snapText(s.snap_km)}
              {whenText(s.created_at) && ` · started ${whenText(s.created_at)}`}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <StateBadge sampling={s} />
            <Button type="button" variant="outline" size="sm" onClick={() => onOpen(s.id)} aria-label={`Open the ${variableLabel(s.variable, options)} point sampling started ${whenText(s.created_at) ?? s.id}`}>
              Open
            </Button>
            {isActive(s) ? (
              <Button type="button" variant="ghost" size="sm" disabled={busy !== null || s.cancel_requested} onClick={() => void act(s, "cancel")} aria-label={`Cancel the ${variableLabel(s.variable, options)} point sampling`}>
                {busy === s.id ? "Cancelling…" : "Cancel"}
              </Button>
            ) : confirming === s.id ? (
              <>
                <Button type="button" variant="destructive" size="sm" disabled={busy !== null} onClick={() => void act(s, "remove")}>
                  {busy === s.id ? "Deleting…" : "Delete"}
                </Button>
                <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={() => setConfirming(null)}>
                  Keep it
                </Button>
              </>
            ) : (
              <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={() => setConfirming(s.id)} aria-label={`Delete the ${variableLabel(s.variable, options)} point sampling`}>
                Delete
              </Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
