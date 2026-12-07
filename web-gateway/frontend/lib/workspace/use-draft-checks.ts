"use client";

import { useEffect, useRef, useState } from "react";
import { draftChecks } from "@/lib/jobs/actions";
import { isRealDate } from "@/lib/jobs/run-start";
import type { CheckFinding, ComputeEstimate, JobParameters, StorageCheck } from "@/lib/jobs/types";
import {
  AIR_MAX_PATH,
  AIR_MEAN_PATH,
  AIR_MIN_PATH,
  PERIOD_OUTSIDE,
  PERIOD_REQUIRED,
  PRECIP_PATH,
  REQUIRED_INPUT,
  START_NOT_ALIGNED,
} from "@/lib/workspace/code-basis";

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

/** How long the checks wait after the last change of a value that is being typed: a number must not send a request for
 *  each digit. A discrete choice (a dataset, a region, a period applied from a drawer, a switch) asks at once. */
const TYPED_DEBOUNCE_MS = 500;

const isSet = (custom: Record<string, string> | null | undefined, path: string): boolean => (custom?.[path] ?? "").trim() !== "";

/** Whether the change from the previous question to this one includes a value that is being typed (`isTyped` names the
 *  init key paths that are) or the cores. With no `isTyped` every change of a model parameter counts as typing. */
function typedChange(
  before: JobParameters | null,
  now: JobParameters,
  cores: { before: number | null; now: number | null },
  isTyped: ((path: string) => boolean) | undefined
): boolean {
  if (cores.before !== cores.now) return true;
  const a = before?.custom_params ?? {};
  const b = now.custom_params ?? {};
  for (const path of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[path] === b[path]) continue;
    if (!isTyped || isTyped(path)) return true;
  }
  return false;
}

/**
 * What is said of the draft on screen, taken from the last answer, which was asked of an earlier draft: a row whose value
 * was just set must not still be called missing, so a "required" finding whose key now has a value (and the missing period
 * once both dates are real) goes at once. The findings about a period or the forcing's coverage were made for the dates
 * and the climate datasets of the earlier question, so they go when those changed.
 */
function current(state: Settled, now: JobParameters, asked: JobParameters | null): Settled {
  if (state.status !== "ready") return state;
  const custom = now.custom_params;
  const climateChanged = [PRECIP_PATH, AIR_MEAN_PATH, AIR_MIN_PATH, AIR_MAX_PATH].some(
    (path) => (asked?.custom_params?.[path] ?? "") !== (custom?.[path] ?? "")
  );
  const periodChanged =
    asked === null ||
    asked.temporal_range_start !== now.temporal_range_start ||
    asked.temporal_range_end !== now.temporal_range_end ||
    climateChanged;
  const airSet = isSet(custom, AIR_MEAN_PATH) || (isSet(custom, AIR_MIN_PATH) && isSet(custom, AIR_MAX_PATH));
  const errors = state.errors.filter((e) => {
    if (e.rule === REQUIRED_INPUT) {
      return !e.paths.every((path) => (path === AIR_MEAN_PATH ? airSet : isSet(custom, path)));
    }
    if (e.rule === PERIOD_REQUIRED) return !(isRealDate(now.temporal_range_start) && isRealDate(now.temporal_range_end));
    if (e.rule === START_NOT_ALIGNED || e.rule === PERIOD_OUTSIDE) return !periodChanged;
    return true;
  });
  return errors.length === state.errors.length ? state : { ...state, errors };
}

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
  isTyped,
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
  /** Whether an init key path is edited by typing (a number, a text): a change of one waits for a pause before the
   *  question is asked. Every other change is asked at once. Without it every model parameter counts as typed. */
  isTyped?: (path: string) => boolean;
}): DraftChecksState {
  // The question as one string: the effect depends on what is asked, not on the identity of an
  // object that is rebuilt on every keystroke elsewhere.
  const key = askable(parameters, code) ? JSON.stringify({ datasetId, parameters, modelInputIds, cores }) : null;
  const [settled, setSettled] = useState<{ key: string; state: Settled } | null>(null);
  // the question before this one, to tell a typed change from a choice
  const previous = useRef<string | null>(null);
  const typed = useRef(isTyped);
  typed.current = isTyped;

  useEffect(() => {
    if (!enabled || key === null) return;
    const before = previous.current;
    previous.current = key;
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
    const was = before ? (JSON.parse(before) as typeof asked) : null;
    const waits = typedChange(was?.parameters ?? null, asked.parameters, { before: was?.cores ?? null, now: asked.cores }, typed.current);
    if (!waits || was === null) {
      void run();
      return () => {
        live = false;
      };
    }
    const timer = setTimeout(() => void run(), TYPED_DEBOUNCE_MS);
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
  if (code && enabled && settled?.state.status === "ready") {
    return current(settled.state, parameters, (JSON.parse(settled.key) as { parameters: JobParameters }).parameters);
  }
  return enabled ? { status: "loading" } : { status: "none" };
}
