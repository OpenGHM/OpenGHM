import { AlertTriangle } from "lucide-react";
import { codeBasisTitle } from "@/lib/jobs/basis";
import type { DraftContext } from "@/lib/workspace/draft-state";

/** The title of the snapshot a draft is based on, whole: the snapshot's own
 *  (`about.name`) when it was found, else the title the draft was made with. */
export function basisTitle(ctx: DraftContext, fallbackTitle: string): string {
  if (ctx.code) return codeBasisTitle(ctx.code.title);
  return ctx.snapshotState === "found" && ctx.dataset ? ctx.dataset.about.name : fallbackTitle;
}

/** The repository page of the snapshot a draft was made from. */
export const snapshotHref = (datasetId: string) => `/repository/${encodeURIComponent(datasetId)}`;

/**
 * What is wrong with the snapshot a draft is based on, at the top of the settings page (the hero says
 * what it is based on). Nothing when it was found, or for a draft that starts from a WBM code version.
 * - `gone`: it left the repository. The draft keeps the title it was made
 *   with, and cannot be submitted.
 * - `unavailable`: the fetch failed, so nothing is known about it and the checks
 *   that need it are off (the backend still makes them).
 */
export function BasisNotice({ ctx }: { ctx: DraftContext }) {
  if (ctx.code) return null;
  if (ctx.snapshotState === "gone") {
    return (
      <p role="status" className="flex items-start gap-2 rounded-card bg-card px-5 py-4 text-sm text-warning shadow-card">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        This model snapshot is no longer in the repository, so this draft can&apos;t be submitted.
      </p>
    );
  }
  if (ctx.snapshotState === "unavailable") {
    return (
      <p role="status" className="rounded-card bg-card px-5 py-4 text-sm text-muted-foreground shadow-card">
        We couldn&apos;t load this model snapshot, so the checks that need it are off here (the period it covers,
        where a simulation may start, the recommended compute). Reload the page to try again.
      </p>
    );
  }
  return null;
}
