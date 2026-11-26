import { basisOf, isCodeBasis } from "@/lib/jobs/basis";
import type { Job } from "@/lib/jobs/types";
import { codeBasisTitle } from "@/lib/jobs/basis";

/** What a snapshot draft is based on: a model snapshot, a WBM code version (a new snapshot built
 *  from required inputs, ADR 0050) or, one day, a model input. */
export interface DraftSource {
  kind: "snapshot" | "code" | "model-input";
  /** The snapshot's id, or for a code basis its version. */
  id: string;
  title: string;
  /** The catalogue detail page, the same URL the catalogue cards link to. Null for a code basis: a WBM
   *  code version has no page of its own to link to. */
  href: string | null;
}

/**
 * What this snapshot draft is based on, from its `basis` (a job that predates it is a snapshot basis
 * on its `dataset_id`). The single place to extend when a snapshot draft can start from a model input
 * instead: add the `"model-input"` branch here (href `/repository/model-inputs/<id>`) and every list
 * that shows the source follows.
 */
export function draftSource(job: Pick<Job, "dataset_id" | "dataset_title"> & Partial<Pick<Job, "basis">>): DraftSource {
  const basis = basisOf(job);
  if (isCodeBasis(basis)) {
    return { kind: "code", id: basis.version, title: codeBasisTitle(job.dataset_title), href: null };
  }
  return {
    kind: "snapshot",
    id: basis.id,
    title: job.dataset_title,
    href: `/repository/${encodeURIComponent(basis.id)}`,
  };
}
