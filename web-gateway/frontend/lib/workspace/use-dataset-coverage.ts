"use client";

import { useEffect, useState } from "react";
import { fetchDatasetCoverage } from "@/lib/repository/actions";
import { refKey, type CoverageState, type DatasetRef } from "@/lib/workspace/dataset-coverage";

/** A published model input does not change under its id, so a dataset that was judged against a network is kept for
 *  the page's life, by network and dataset: the chooser opened again, or for another field, asks only for the new ones. */
const kept = new Map<string, CoverageState>();
const keyOf = (network: DatasetRef, ref: DatasetRef): string => `${refKey(network)}\u0001${refKey(ref)}`;

/** For tests. */
export function forgetDatasetCoverage(): void {
  kept.clear();
}

/**
 * How each dataset the chooser lists lies over the draft's river network, by `refKey`: `unknown` (or absent while it
 * is asked) carries no mark. Nothing is asked without a network or while `enabled` is false (the field is the network
 * itself, or one meant to cover part of it), and a dataset already judged is not asked again; a failure marks nothing.
 */
export function useDatasetCoverage(
  network: DatasetRef | null,
  refs: readonly DatasetRef[],
  enabled: boolean
): Record<string, CoverageState> {
  const [, bump] = useState(0);
  const wanted = enabled && network ? refs : [];
  const signature = network ? `${refKey(network)}\u0002${wanted.map(refKey).join("\u0003")}` : "";

  useEffect(() => {
    if (!network) return;
    const missing = wanted.filter((r) => !kept.has(keyOf(network, r)));
    if (missing.length === 0) return;
    let live = true;
    void fetchDatasetCoverage(network, missing)
      .then((result) => {
        if (!live) return;
        // a failure is kept as "unknown" for this visit only: it is asked again when the chooser is opened again
        if (!result.ok) return;
        for (const d of result.data.datasets) {
          kept.set(keyOf(network, { model_input_id: d.model_input_id, value: d.value }), d.state);
        }
        bump((n) => n + 1);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // `signature` stands for the network and the refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const out: Record<string, CoverageState> = {};
  if (network) {
    for (const r of wanted) {
      const state = kept.get(keyOf(network, r));
      if (state) out[refKey(r)] = state;
    }
  }
  return out;
}
