"use client";

import { useEffect, useState } from "react";
import { spoolCheck } from "@/lib/jobs/actions";
import type { JobParameters, SpoolCheck } from "@/lib/jobs/types";

/**
 * What the wizard knows about whether Anvil's spool cache holds the days of the draft on screen
 * (ADR 0049).
 *
 * - `none`: not asked (the estimate is not showing, or nothing is known to ask about).
 * - `pending`: asked, not answered yet. Review shows its estimate meanwhile and Submit is never held.
 * - `ready`: the answer, whose `state` can itself be `unknown`.
 * - `failed`: the request failed (network, session, rate limit): the same as no answer.
 */
export type SpoolCheckState =
  | { status: "none" }
  | { status: "pending" }
  | { status: "ready"; check: SpoolCheck }
  | { status: "failed" };

type Settled = Extract<SpoolCheckState, { status: "ready" | "failed" }>;

/**
 * Asks the backend once per distinct draft body (dataset, parameters, list of model inputs) while
 * `enabled`, which the wizard sets once Review has an estimate to refine, so the page never waits for
 * it. An answer is kept for the wizard's life, so a render, or going back and returning with the same
 * draft, does not ask again; a failed ask is asked again the next time. An answer that arrives after
 * the draft changed or the step left is dropped (a server action cannot be aborted).
 */
export function useSpoolCheck({
  datasetId,
  parameters,
  modelInputIds = null,
  enabled,
}: {
  datasetId: string;
  parameters: JobParameters;
  modelInputIds?: string[] | null;
  enabled: boolean;
}): SpoolCheckState {
  const key =
    parameters.temporal_range_start && parameters.temporal_range_end
      ? JSON.stringify({ datasetId, parameters, modelInputIds })
      : null;
  const [settled, setSettled] = useState<{ key: string; state: Settled } | null>(null);

  useEffect(() => {
    if (!enabled || key === null) return;
    if (settled && settled.key === key && settled.state.status === "ready") return;
    let live = true;
    const asked = JSON.parse(key) as { datasetId: string; parameters: JobParameters; modelInputIds: string[] | null };
    const finish = (state: Settled) => {
      if (live) setSettled({ key, state });
    };
    (async () => {
      try {
        const result = await spoolCheck(asked.datasetId, asked.parameters, asked.modelInputIds);
        finish(result.ok ? { status: "ready", check: result.data } : { status: "failed" });
      } catch {
        finish({ status: "failed" });
      }
    })();
    return () => {
      live = false;
    };
    // `settled` is read to skip a question already answered; it must not restart the request it is
    // the result of.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);

  if (key === null || !enabled) return { status: "none" };
  if (settled && settled.key === key) return settled.state;
  return { status: "pending" };
}
