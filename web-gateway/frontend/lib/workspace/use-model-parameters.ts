"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchModelParameters } from "@/lib/repository/actions";
import { isInitUnavailable, type ModelParameters } from "@/lib/workspace/model-parameters";

/**
 * What the wizard knows about the parameter tree of the draft's snapshot.
 *
 * - `loading`: asked, not answered yet.
 * - `ready`: the tree, resolved for the snapshot's WBM version.
 * - `unavailable`: the snapshot has none to show (it is not a snapshot, or its
 *   init could not be read: 503 `init_unavailable`). A different draft of it
 *   asks again, and an answer is not kept.
 * - `error`: the call itself failed; `message` is safe to show.
 *
 * Nothing else in the wizard waits for it.
 */
export type ModelParametersState =
  | { status: "loading" }
  | { status: "ready"; tree: ModelParameters }
  | { status: "unavailable" }
  | { status: "error"; message: string };

type Settled = Exclude<ModelParametersState, { status: "loading" }>;

/** A tree is a fact about a published snapshot and a code version, so a tree
 *  that was read is kept for the page's life: going back to the Model step, or
 *  opening another draft of the same snapshot, does not ask again. */
const kept = new Map<string, ModelParameters>();

/** What a tree is a fact about: the snapshot, and the list of model inputs asked with (ADR 0046;
 *  none is the snapshot's own). */
const keyOf = (datasetId: string, inputIds: readonly string[] | null): string =>
  inputIds && inputIds.length > 0 ? `${datasetId}\u0000${inputIds.join(",")}` : datasetId;

/** For tests. */
export function forgetModelParameters(): void {
  kept.clear();
}

async function load(datasetId: string, inputIds: readonly string[] | null): Promise<Settled> {
  const key = keyOf(datasetId, inputIds);
  const hit = kept.get(key);
  if (hit) return { status: "ready", tree: hit };
  try {
    const result = await (inputIds && inputIds.length > 0
      ? fetchModelParameters(datasetId, inputIds)
      : fetchModelParameters(datasetId));
    if (result.ok) {
      kept.set(key, result.data);
      return { status: "ready", tree: result.data };
    }
    if (result.reason === "not_found") return { status: "unavailable" };
    if (result.reason === "session_expired") {
      return { status: "error", message: "Your session ended. Sign in again to see the model parameters." };
    }
    if (isInitUnavailable(result)) return { status: "unavailable" };
    return { status: "error", message: result.message };
  } catch {
    return { status: "error", message: "Couldn't load the model parameters." };
  }
}

/**
 * Loads the parameter tree for a snapshot once, as the wizard opens, and again
 * on `retry()`. An answer that arrives after the id changed is dropped.
 */
export function useModelParameters(
  datasetId: string,
  /** The draft's own list of model inputs that the tree's datasets are the linked ones of (ADR 0046);
   *  null is the snapshot's own. */
  inputIds: readonly string[] | null = null
): {
  state: ModelParametersState;
  retry: () => void;
} {
  const [round, setRound] = useState(0);
  const key = keyOf(datasetId, inputIds);
  // Kept with the question it answers, so a different id or a retry reads as
  // "loading" without resetting state inside the effect.
  const [settled, setSettled] = useState<{ datasetId: string; key: string; round: number; state: Settled } | null>(null);

  useEffect(() => {
    let live = true;
    const ids = key === datasetId ? null : key.slice(datasetId.length + 1).split(",");
    void load(datasetId, ids).then((state) => {
      if (live) setSettled({ datasetId, key, round, state });
    });
    return () => {
      live = false;
    };
  }, [datasetId, key, round]);

  const retry = useCallback(() => setRound((n) => n + 1), []);
  let state: ModelParametersState;
  if (settled && settled.key === key && settled.round === round) state = settled.state;
  else {
    const hit = kept.get(key);
    if (hit) state = { status: "ready", tree: hit };
    // A list that changed asks again: what was on screen for the same snapshot stays until the
    // answer comes, instead of the section blinking to a skeleton at every swap.
    else if (settled && settled.datasetId === datasetId && settled.state.status === "ready") state = settled.state;
    else state = { status: "loading" };
  }
  return { state, retry };
}
