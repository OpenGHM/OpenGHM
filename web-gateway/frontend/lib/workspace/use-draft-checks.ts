"use client";

import { useEffect, useState } from "react";
import { draftChecks } from "@/lib/jobs/actions";
import type { CheckFinding, ComputeEstimate, JobParameters, StorageCheck } from "@/lib/jobs/types";

/**
 * What the wizard knows about the rules a submit of the draft on screen would check
 * (`draftChecks`).
 *
 * - `none`: nothing is known: the Review step is not showing and nothing was asked for
 *   these parameters, or the draft says too little to ask about.
 * - `loading`: asked, not answered yet.
 * - `ready`: the answer. `filesChecked` is false when the dataset files could not be read, so
 *   coverage was not judged (a warning says so).
 * - `error`: the check itself failed (the backend, the network, a session that ended). Never a
 *   reason to stop a submit: the submit asks the same questions and says what it refuses.
 */
export type DraftChecksState =
  | { status: "none" }
  | { status: "loading" }
  | { status: "ready"; errors: CheckFinding[]; warnings: CheckFinding[]; filesChecked: boolean; compute?: ComputeEstimate | null; storage?: StorageCheck | null }
  | { status: "error" };

type Settled = Extract<DraftChecksState, { status: "ready" | "error" | "none" }>;

/** The draft says enough to ask about: a start and an end. Anything less is the wizard's own
 *  problem to flag. A draft that starts from a WBM code version is always asked about: its checklist
 *  is what says a period or an input is missing. */
function askable(parameters: JobParameters, code: boolean): boolean {
  return code || (!!parameters.temporal_range_start && !!parameters.temporal_range_end);
}

/** How long a code-basis draft waits after its last change before the checks are asked: it is asked on
 *  every step, and a number being typed must not send a request for each digit. */
const CODE_DEBOUNCE_MS = 500;

/**
 * Asks the backend which rules the draft's parameters fail, for the parameters on screen,
 * saved or not.
 *
 * One request per distinct question while `enabled` (the Review step is showing): the answer is
 * kept for as long as the wizard lives, so going back to another step and returning with the same
 * parameters does not ask again, and a change of period, variables or model parameters does.
 * What was asked for the parameters now on screen is returned even while `enabled` is off, so
 * Region and period can show it beside the fields it concerns; once they change it is gone. An answer
 * that arrives after the question has changed is dropped.
 */
export function useDraftChecks({
  datasetId,
  parameters,
  modelInputIds = null,
  cores = null,
  enabled,
  code = false,
}: {
  /** A snapshot id, or the ref of a code basis (lib/jobs/basis.ts). */
  datasetId: string;
  parameters: JobParameters;
  /** The draft's own list of model inputs, whose files the rules read; null is the snapshot's. */
  modelInputIds?: string[] | null;
  /** The cores the draft sets, if any: the estimate keeps them when larger than its own. */
  cores?: number | null;
  enabled: boolean;
  /** The draft starts from a WBM code version: asked even with no period, and after a short pause. */
  code?: boolean;
}): DraftChecksState {
  // The question as one string: the effect depends on what is asked, not on the identity of an
  // object that is rebuilt on every keystroke elsewhere.
  const key = askable(parameters, code) ? JSON.stringify({ datasetId, parameters, modelInputIds, cores }) : null;
  const [settled, setSettled] = useState<{ key: string; state: Settled } | null>(null);

  useEffect(() => {
    if (!enabled || key === null) return;
    // Held in the cache already: nothing to ask. A failed check is asked again the next time
    // Review shows.
    if (settled && settled.key === key && settled.state.status !== "error") return;
    let live = true;
    const asked = JSON.parse(key) as {
      datasetId: string;
      parameters: JobParameters;
      modelInputIds: string[] | null;
      cores: number | null;
    };
    const finish = (state: Settled) => {
      if (live) setSettled({ key, state });
    };
    const run = async () => {
      try {
        const result = await draftChecks(asked.datasetId, asked.parameters, asked.modelInputIds, asked.cores);
        if (!result.ok) {
          // A draft the backend refuses as invalid is not a failed check: the wizard says what
          // is wrong with it.
          finish(result.reason === "error" && result.status === 422 ? { status: "none" } : { status: "error" });
        } else {
          finish({
            status: "ready",
            errors: result.data.errors,
            warnings: result.data.warnings,
            filesChecked: result.data.files_checked,
            compute: result.data.compute ?? null,
            storage: result.data.storage ?? null,
          });
        }
      } catch {
        finish({ status: "error" });
      }
    };
    if (!code) {
      void run();
      return () => {
        live = false;
      };
    }
    const timer = setTimeout(() => void run(), CODE_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `settled` is read to skip a question already answered; it must not restart the request it
    // is the result of.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);

  if (key === null) return { status: "none" };
  if (settled && settled.key === key) return settled.state;
  // A code basis is asked again at every change: what was last said stays up until the answer
  // comes, so the checklist beside the fields does not blink away while a number is typed.
  if (code && enabled && settled?.state.status === "ready") return settled.state;
  return enabled ? { status: "loading" } : { status: "none" };
}
