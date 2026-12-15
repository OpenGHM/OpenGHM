"use client";

import { useEffect, useState } from "react";
import { fetchDatasetInit } from "@/lib/repository/actions";
import type { DatasetInit } from "@/lib/workspace/dataset-forks";

/**
 * What the Edit dataset panel knows about the original it copies.
 *
 * - `loading`: asked, not answered yet.
 * - `ready`: the original's values.
 * - `error`: the model input could not be read or does not have the file; `message` is safe to show.
 *
 * Nothing else in the panel waits for it: the values the draft sets can be typed before it arrives.
 */
export type DatasetInitState =
  | { status: "loading" }
  | { status: "ready"; init: DatasetInit }
  | { status: "error"; message: string };

type Settled = Exclude<DatasetInitState, { status: "loading" }>;

/** A published model input does not change under its id, so a descriptor that was read is kept
 *  for the page's life, by snapshot, path and the list of model inputs it was looked up in. */
const kept = new Map<string, DatasetInit>();
const key = (datasetId: string, path: string, inputs: readonly string[] | null) =>
  `${datasetId}\u0000${path}\u0000${inputs ? inputs.join(",") : ""}`;

/** For tests. */
export function forgetDatasetInits(): void {
  kept.clear();
}

async function load(datasetId: string, path: string, inputs: readonly string[] | null): Promise<Settled> {
  const hit = kept.get(key(datasetId, path, inputs));
  if (hit) return { status: "ready", init: hit };
  try {
    const result = await fetchDatasetInit(datasetId, path, inputs);
    if (result.ok) {
      kept.set(key(datasetId, path, inputs), result.data);
      return { status: "ready", init: result.data };
    }
    if (result.reason === "session_expired") {
      return { status: "error", message: "Your session ended. Sign in again to see the original's values." };
    }
    if (result.reason === "not_found") {
      return { status: "error", message: "The snapshot's model inputs do not have this dataset." };
    }
    return { status: "error", message: result.message };
  } catch {
    return { status: "error", message: "Couldn't load the original's values." };
  }
}

/**
 * Loads the descriptor of the dataset a field reads, when `enabled` (the panel is open), and
 * again when the path or the draft's list of model inputs (`modelInputIds`, null for the snapshot's own) changes. An answer that arrives after the path changed is dropped.
 */
export function useDatasetInit(
  datasetId: string,
  path: string,
  enabled: boolean,
  modelInputIds: readonly string[] | null = null
): DatasetInitState {
  const [settled, setSettled] = useState<{ at: string; state: Settled } | null>(null);
  const at = key(datasetId, path, modelInputIds);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void load(datasetId, path, modelInputIds).then((state) => {
      if (live) setSettled({ at, state });
    });
    return () => {
      live = false;
    };
    // `at` stands for the list of model inputs, which a parent may hand over as a new array of the same ids
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasetId, path, enabled, at]);

  if (settled && settled.at === at) return settled.state;
  const hit = kept.get(at);
  return hit ? { status: "ready", init: hit } : { status: "loading" };
}
