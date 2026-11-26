import Link from "next/link";
import { AlertTriangle, ArrowUpRight } from "lucide-react";
import { CoverageThumbnail } from "@/components/repository/coverage-thumbnail";
import { snapshotBox, snapshotFacts } from "@/components/workspace/snapshot-facts";
import { ClampedName, clampClass } from "@/components/common/clamped-name";
import { codeBasisTitle } from "@/lib/jobs/basis";
import { cn } from "@/lib/utils";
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
 * What the draft is based on, read-only (a draft's starting point cannot
 * change), as a small card at the top of Period & spin-up, the one that overlaps the
 * band: the snapshot's map thumbnail, its title (two lines at most, the whole
 * title on hover), one muted line of facts (model and version, years,
 * resolution), and a button to its repository page. Three states, as
 * `DraftContext.snapshotState` says:
 * - `found`: the above.
 * - `gone`: it left the repository. The draft keeps the title it was made
 *   with, and cannot be submitted.
 * - `unavailable`: the fetch failed, so nothing is known about it and the checks
 *   that need it are off (the backend still makes them).
 */
export function DraftBasis({
  ctx,
  datasetId,
  fallbackTitle,
  action,
  disabled = false,
}: {
  ctx: DraftContext;
  datasetId: string;
  /** The draft's `dataset_title`, for when there is no snapshot to read it from. */
  fallbackTitle: string;
  /** What goes after the repository link: Period & spin-up puts its Help button here. */
  action?: React.ReactNode;
  disabled?: boolean;
}) {
  // A new snapshot that starts from a WBM code version (ADR 0050): nothing of a snapshot to show.
  if (ctx.code) {
    return (
      <div className="space-y-3 rounded-card bg-card p-4 shadow-raised sm:px-6 sm:py-4">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3.5">
          <div className="min-w-[min(100%,17.5rem)] max-w-full flex-1 space-y-1">
            <p className="font-mono text-xs tracking-[0.06em] text-primary uppercase">Starting from</p>
            <ClampedName as="p" lines={2} className="text-base leading-snug font-[650] tracking-[-0.01em] text-foreground">
              {basisTitle(ctx, fallbackTitle)}
            </ClampedName>
            <p className="text-sm text-muted-foreground">
              Nothing is inherited: you choose the river network, the climate and soil data and the period.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>
        </div>
      </div>
    );
  }
  const href = snapshotHref(datasetId);
  const dataset = ctx.snapshotState === "found" ? ctx.dataset : null;
  const title = basisTitle(ctx, fallbackTitle);
  const facts = dataset ? snapshotFacts(dataset) : [];

  return (
    <div className="space-y-3 rounded-card bg-card p-4 shadow-raised sm:px-6 sm:py-4">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3.5">
        {dataset && (
          <div className="relative aspect-[2/1] w-[120px] shrink-0 overflow-hidden rounded-[10px] border-[1.5px] border-data-1 bg-secondary">
            <CoverageThumbnail
              box={snapshotBox(dataset)}
              aspect="wide"
              showLabel={false}
              className="absolute inset-0 aspect-auto rounded-none border-0"
            />
          </div>
        )}
        <div className="min-w-[min(100%,17.5rem)] max-w-full flex-1 space-y-1">
          <p className="font-mono text-xs tracking-[0.06em] text-primary uppercase">Based on</p>
          <ClampedName as="p" lines={2} className="text-base leading-snug font-[650] tracking-[-0.01em] text-foreground">
            {title}
          </ClampedName>
          {facts.length > 0 && (
            <p className={cn(clampClass(2), "text-sm text-muted-foreground")}>
              {facts.map((fact, i) => (
                <span key={fact}>
                  {i > 0 && " · "}
                  <span className="whitespace-nowrap">{fact}</span>
                </span>
              ))}
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {dataset || ctx.snapshotState === "unavailable" ? (
            <Link
              href={href}
              className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-[10px] bg-muted px-3.5 text-sm font-semibold text-foreground outline-none transition-colors hover:bg-secondary hover:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              View in repository
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </Link>
          ) : null}
          {action}
        </div>
      </div>

      {ctx.snapshotState === "gone" && (
        <p className="flex items-start gap-2 text-xs text-warning">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          This model snapshot is no longer in the repository, so this draft can&apos;t be submitted.
        </p>
      )}
      {ctx.snapshotState === "unavailable" && (
        <p className="text-xs text-muted-foreground">
          We couldn&apos;t load this model snapshot, so the checks that need it are off here (the
          period it covers, where a simulation may start, the recommended compute). Reload the page to try
          again.
        </p>
      )}
    </div>
  );
}
