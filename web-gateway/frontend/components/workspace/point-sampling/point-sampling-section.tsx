"use client";

import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, Plus, RotateCw } from "lucide-react";
import { DetailSection } from "@/components/repository/detail-section";
import { Button } from "@/components/ui/button";
import { useOutputJson } from "@/components/output/use-output-json";
import { useLiveJobContext } from "@/components/workspace/live-job-provider";
import { cancelPointSampling, deletePointSampling, listPointSamplings } from "@/lib/point-sampling/api";
import {
  describePointSamplingFailure,
  isActive,
  offersPointSampling,
  variableLabel,
  variableOptions,
} from "@/lib/point-sampling/format";
import type { PointSampling, PointSamplingSupport } from "@/lib/point-sampling/types";
import { isOutputInventory, outputBase } from "@/lib/output/view";
import type { OutputInventory } from "@/lib/repository/output";
import { PointSamplingDetail } from "./point-sampling-detail";
import { PointSamplingList, PointSamplingListSkeleton } from "./point-sampling-list";
import { NewPointSamplingDrawer, type InventoryState } from "./point-sampling-new-drawer";

/** How often the list is read while a sampling is going. A sampling is seconds of work after its wait in the queue. */
export const POINT_SAMPLING_POLL_MS = 5000;

/** What a row or the opened view can do to a sampling. Each returns the problem in words, or null when it worked. */
export interface SamplingActions {
  cancel: (sampling: PointSampling) => Promise<string | null>;
  remove: (sampling: PointSampling) => Promise<string | null>;
}

/** A throw while drawing the section is this section's problem, not the run page's. */
class SectionBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <p role="alert" className="flex items-start gap-2 text-sm text-status-failed">
        <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        Point sampling could not be shown. Reload the page to try again; the run and its output are not affected.
      </p>
    );
  }
}

/**
 * The run page's "Point sampling" section, after Output (ADR 0060): only for a run that has completed
 * and still has its files, and not in a preview. The status is the live one, so it appears when the run
 * completes.
 */
export function PointSamplingSection({ jobId, preview = false, pollMs }: { jobId: string; preview?: boolean; pollMs?: number }) {
  const { status, view } = useLiveJobContext();
  if (!offersPointSampling(status, view.files, preview)) return null;
  return (
    <DetailSection title="Point sampling">
      <SectionBoundary>
        <PointSamplingPanel jobId={jobId} pollMs={pollMs} />
      </SectionBoundary>
    </DetailSection>
  );
}

export function PointSamplingPanel({ jobId, pollMs = POINT_SAMPLING_POLL_MS }: { jobId: string; pollMs?: number }) {
  const [items, setItems] = useState<PointSampling[] | null>(null);
  const [supported, setSupported] = useState<PointSamplingSupport>({ ok: true, reason: null });
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [actionProblem, setActionProblem] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const apply = useCallback(
    (answer: Awaited<ReturnType<typeof listPointSamplings>> | null) => {
      if (!mounted.current) return;
      if (answer === null) {
        // A failed look while polling keeps what is on screen.
        setLoadProblem("The point samplings could not be read. Try again in a moment.");
      } else if (!answer.ok) {
        setLoadProblem(describePointSamplingFailure(answer, "read the point samplings"));
      } else {
        setLoadProblem(null);
        setItems(answer.data.items);
        // an answer without it (an older gateway) is read as supported: the toolkit refuses the rest
        setSupported(answer.data.supported ?? { ok: true, reason: null });
      }
    },
    []
  );
  const load = useCallback(() => listPointSamplings(jobId).catch(() => null).then(apply), [jobId, apply]);

  useEffect(() => {
    let stopped = false;
    void listPointSamplings(jobId)
      .catch(() => null)
      .then((answer) => !stopped && apply(answer));
    return () => {
      stopped = true;
    };
  }, [jobId, apply, attempt]);

  const anyActive = items?.some(isActive) ?? false;
  useEffect(() => {
    if (!anyActive) return;
    const timer = setInterval(() => void load(), pollMs);
    return () => clearInterval(timer);
  }, [anyActive, load, pollMs]);

  // The run's inventory gives the variables to offer and their labels; it is asked for once something needs it.
  const needsInventory = drawer || (items?.length ?? 0) > 0;
  const inventoryLoad = useOutputJson<OutputInventory>(needsInventory ? outputBase({ kind: "job", id: jobId }) : null);
  const inventory: InventoryState = useMemo(() => {
    const body = inventoryLoad.data;
    if (body !== null && !isOutputInventory(body)) {
      return { loading: false, options: null, problem: "The run's output could not be read." };
    }
    const options = body ? variableOptions(body) : null;
    return {
      loading: inventoryLoad.loading && body === null,
      options,
      problem: inventoryLoad.problem?.message ?? (options && options.length === 0 ? "This run wrote no variable that can be sampled." : null),
    };
  }, [inventoryLoad.data, inventoryLoad.loading, inventoryLoad.problem]);

  const replace = useCallback((next: PointSampling) => {
    setItems((list) => (list ? list.map((s) => (s.id === next.id ? next : s)) : [next]));
  }, []);

  const actions: SamplingActions = useMemo(
    () => ({
      cancel: async (s) => {
        const answer = await cancelPointSampling(jobId, s.id).catch(() => null);
        if (!mounted.current) return null;
        if (answer === null) return "Could not confirm that the point sampling was cancelled. Try again in a moment.";
        if (!answer.ok) return describePointSamplingFailure(answer, "cancel the point sampling");
        replace(answer.data);
        return null;
      },
      remove: async (s) => {
        const answer = await deletePointSampling(jobId, s.id).catch(() => null);
        if (!mounted.current) return null;
        if (answer === null) return "Could not confirm that the point sampling was deleted. Try again in a moment.";
        if (!answer.ok) return describePointSamplingFailure(answer, "delete the point sampling");
        setItems((list) => (list ? list.filter((x) => x.id !== s.id) : list));
        setOpenId((id) => (id === s.id ? null : id));
        return null;
      },
    }),
    [jobId, replace]
  );

  const opened = items?.find((s) => s.id === openId) ?? null;
  // Where the sampling opened or a new one lands: the top of the section, not wherever the list was scrolled.
  const onStarted = (s: PointSampling) => {
    setItems((list) => [s, ...(list ?? []).filter((x) => x.id !== s.id)]);
    setOpenId(s.id);
  };

  return (
    <>
      <p className="text-[14px] leading-[1.55] text-muted-foreground">
        Reads the finished run&apos;s output at the points you choose, moving each onto the river network, as its own short job on Anvil. It
        differs from the instant &ldquo;nearest cell&rdquo; series in the Output card above, which does no snapping and saves nothing; a point
        sampling is saved with the run.
      </p>

      {loadProblem && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-[13.5px] text-status-failed">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <p className="min-w-0 flex-1 break-words">{loadProblem}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            <RotateCw aria-hidden="true" />
            Try again
          </Button>
        </div>
      )}
      {actionProblem && (
        <p role="alert" className="flex items-start gap-2 text-[13.5px] text-status-failed">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{actionProblem}</span>
        </p>
      )}

      {opened ? (
        <PointSamplingDetail
          sampling={opened}
          label={variableLabel(opened.variable, inventory.options)}
          units={unitsOf(opened.variable, inventory.options)}
          onBack={() => setOpenId(null)}
          actions={actions}
          pollMs={pollMs}
        />
      ) : items === null ? (
        loadProblem ? null : <PointSamplingListSkeleton />
      ) : (
        <>
          {!supported.ok && (
            <p className="text-[13.5px] leading-[1.55] text-muted-foreground">
              {supported.reason ?? "Point sampling is not available for this simulation."}
            </p>
          )}
          {supported.ok && items.length > 0 && (
            <div>
              <Button type="button" onClick={() => setDrawer(true)}>
                <Plus aria-hidden="true" />
                New point sampling
              </Button>
            </div>
          )}
          {(supported.ok || items.length > 0) && (
            <PointSamplingList
              items={items}
              options={inventory.options}
              onOpen={setOpenId}
              onNew={() => setDrawer(true)}
              actions={actions}
              onProblem={setActionProblem}
            />
          )}
        </>
      )}

      {drawer && (
        <NewPointSamplingDrawer
          jobId={jobId}
          inventory={inventory}
          onClose={() => setDrawer(false)}
          onStarted={onStarted}
        />
      )}
    </>
  );
}

/** The units of a variable (`runoff_d`) from the inventory, null when not known. */
function unitsOf(value: string, options: ReturnType<typeof variableOptions> | null): string | null {
  return options?.find((o) => o.value === value)?.units ?? null;
}
