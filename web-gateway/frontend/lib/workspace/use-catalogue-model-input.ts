"use client";

import { useEffect, useState } from "react";
import { fetchModelInputById } from "@/lib/repository/actions";
import type { Dataset, ModelInput } from "@/lib/repository/types";

/**
 * The model inputs a draft will run against: its own override (one), else the ones
 * the snapshot links, in its order. Empty when there is neither (no override, and the
 * snapshot could not be loaded).
 */
export function effectiveModelInputIds(
  override: string | null,
  snapshot: Dataset | null
): string[] {
  if (override) return [override];
  return snapshot?.uses.modelInputs.map((m) => m.id) ?? [];
}

/**
 * Whether the model-inputs catalogue holds each of `ids`: the same lookup the
 * backend makes once a draft exists (`_resolve_effective_model_input`,
 * app/api/v1/jobs.py). `undefined` is still looking; otherwise one answer per id, in
 * order: `null` is not held (or the lookup failed), a `ModelInput` is found.
 *
 * It is display only: a simulation fetches the snapshot's model inputs by id and
 * never reads the catalogue. The draft wizard calls this once, so that step 2
 * and the review step say the same thing.
 */
export function useCatalogueModelInputs(ids: string[]): (ModelInput | null)[] | undefined {
  const key = ids.join(",");
  // Kept with the ids it answers, so different ids read as "looking" without
  // resetting state inside the effect.
  const [answer, setAnswer] = useState<{ key: string; found: (ModelInput | null)[] } | null>(null);

  useEffect(() => {
    if (key === "") return;
    let cancelled = false;
    Promise.all(key.split(",").map((id) => fetchModelInputById(id).catch(() => null))).then(
      (found) => {
        if (!cancelled) setAnswer({ key, found });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [key]);

  if (key === "") return [];
  return answer?.key === key ? answer.found : undefined;
}
