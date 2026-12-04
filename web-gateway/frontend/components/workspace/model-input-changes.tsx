"use client";

import { useEffect, useState } from "react";
import { fetchDatasetById } from "@/lib/repository/actions";
import { describeInputs, listDiffers, type InputInfo } from "@/lib/workspace/dataset-choices";
import { useCatalogueModelInputs } from "@/lib/workspace/use-catalogue-model-input";

/** The model inputs the snapshot links, by id; null while looking or when it cannot be read. */
function useSnapshotInputs(datasetId: string | undefined, skip: boolean): string[] | null {
  const [found, setFound] = useState<{ datasetId: string; ids: string[] } | null>(null);
  useEffect(() => {
    if (skip || !datasetId) return;
    let live = true;
    fetchDatasetById(datasetId)
      .then((dataset) => {
        if (live && dataset) setFound({ datasetId, ids: dataset.uses.modelInputs.map((m) => m.id) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [datasetId, skip]);
  return found && found.datasetId === datasetId ? found.ids : null;
}

/**
 * The run's list of model inputs when it differs from the snapshot's (ADR 0046): one line each with
 * its name and category, marking the ones the draft added and the ones that stand in for an input of
 * the snapshot, and a note that such a run builds its own spool. Draws nothing for the snapshot's own
 * list, which is what most runs use.
 *
 * `base` is the snapshot's list where the caller has the snapshot (Review); the job page gives
 * `datasetId` and the snapshot is read here. Used by Review, the submit confirmation and the job
 * page, next to `ChangeList`, so the three say the same.
 */
export function ModelInputChanges({
  ids,
  base,
  datasetId,
}: {
  /** The run's list; null or empty is the snapshot's own. */
  ids: readonly string[] | null | undefined;
  base?: readonly string[];
  datasetId?: string;
}) {
  const fetched = useSnapshotInputs(datasetId, base !== undefined);
  const snapshot = base ?? fetched;
  const own = ids && ids.length > 0 ? ids : null;
  const wanted = own ? [...own, ...(snapshot ?? []).filter((id) => !own.includes(id))] : [];
  const found = useCatalogueModelInputs(wanted);
  if (!own || snapshot === null || !listDiffers(snapshot, own)) return null;

  const known = new Map<string, InputInfo>();
  wanted.forEach((id, i) => {
    const input = found?.[i];
    if (input) known.set(id, { id, name: input.about.name, category: input.category });
  });
  const categoryOf = (id: string) => known.get(id)?.category ?? "";
  const lines = describeInputs(snapshot, own, known, categoryOf);
  return (
    <>
      <span>{snapshot.length === 0 ? "Chosen for this draft" : "Different from the snapshot's"}</span>
      <ul className="mt-1 space-y-1">
        {lines.map((line) => (
          <li key={line.id} className="min-w-0 text-[14px] font-normal break-words">
            {line.name}
            {line.category ? <span className="text-muted-foreground"> ({line.category})</span> : null}
            {line.kind === "added" && <span className="text-muted-foreground"> · added by this draft</span>}
            {line.kind === "replaces" && <span className="text-muted-foreground"> · replaces {line.replaces}</span>}
          </li>
        ))}
      </ul>
      {snapshot.length > 0 && (
        <span className="mt-1 block text-[13px] font-normal text-muted-foreground">
          It builds its own spool, so it takes longer.
        </span>
      )}
    </>
  );
}
