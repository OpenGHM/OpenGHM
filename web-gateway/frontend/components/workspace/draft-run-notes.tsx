"use client";

import { AlertTriangle, Info, Loader2 } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { DraftSection } from "@/components/workspace/draft-section";
import { cn } from "@/lib/utils";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";

/** While the published results are being looked up: the shape of what will replace it, in the place of
 *  the submit area in the Run panel. Submitting waits for it, so
 *  a draft that is answered is never offered for submission first. */
export function AnswerSkeleton() {
  return (
    <div className="space-y-3">
      <h3 className="text-sm font-[650] tracking-[-0.01em] text-foreground">Published results</h3>
      <div role="status" aria-busy="true" className="space-y-3">
        <span className="sr-only">Checking whether this is already published…</span>
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-10 w-full" />
      </div>
    </div>
  );
}

/** What the checks of the run say that a summary does not: still being asked, the
 *  warnings and notes, or that they could not be asked. The errors are not here: the submit
 *  card lists them, each with a way to fix it. */
export function CheckNotes({ checks }: { checks: DraftChecksState }) {
  if (checks.status === "loading") {
    return (
      <p role="status" className="flex items-start gap-2 px-1 text-[13px] text-muted-foreground">
        <Loader2 className="mt-0.5 size-3.5 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
        Checking that the datasets cover the run…
      </p>
    );
  }
  if (checks.status === "error") {
    return (
      <p role="status" className="flex items-start gap-2 px-1 text-[13px] text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        We couldn&apos;t check the run against its datasets. You can still submit it; the submit checks it too.
      </p>
    );
  }
  if (checks.status !== "ready" || checks.warnings.length === 0) return null;
  return (
    <DraftSection title="Heads up">
      <ul className="space-y-2">
        {checks.warnings.map((note) => (
          <li
            key={note.rule}
            className={cn(
              "flex items-start gap-2 text-sm",
              note.level === "info" ? "text-muted-foreground" : "text-warning"
            )}
          >
            {note.level === "info" ? (
              <Info className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="min-w-0 break-words">{note.message}</span>
          </li>
        ))}
      </ul>
    </DraftSection>
  );
}
