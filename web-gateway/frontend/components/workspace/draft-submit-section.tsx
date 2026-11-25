"use client";

import type { ReactNode } from "react";
import { AlertTriangle, Info, Loader2 } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { ComputeSection } from "@/components/workspace/compute-fields";
import { DraftSection } from "@/components/workspace/draft-section";
import type { Recommended } from "@/lib/jobs/compute";
import type { SlurmConfig } from "@/lib/jobs/types";
import { cn } from "@/lib/utils";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { PublishedAnswerState } from "@/lib/workspace/use-published-answer";

/** While the published results are being looked up: the shape of the card that
 *  will replace it, in the place of the submit area. Submitting waits for it, so
 *  a draft that is answered is never offered for submission first. */
function AnswerSkeleton() {
  return (
    <DraftSection title="Published results">
      <div role="status" aria-busy="true" className="space-y-3">
        <span className="sr-only">Checking whether this is already published…</span>
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    </DraftSection>
  );
}

/** What the checks of the run say that a summary does not: still being asked, the
 *  warnings and notes, or that they could not be asked. The errors are not here: the submit
 *  card lists them, each with a way to fix it. */
function CheckNotes({ checks }: { checks: DraftChecksState }) {
  if (checks.status === "loading") {
    return (
      <p role="status" className="flex items-start gap-2 px-1 text-xs text-muted-foreground">
        <Loader2 className="mt-0.5 size-3.5 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
        Checking that the datasets cover the run…
      </p>
    );
  }
  if (checks.status === "error") {
    return (
      <p role="status" className="flex items-start gap-2 px-1 text-xs text-muted-foreground">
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

/**
 * What ends a run screen, shared by Review and Reproduce: the cores (`ComputeSection`), the notes
 * of the checks (`CheckNotes`), the skeleton or the one-line note of the published-results lookup,
 * and the submit area. The submit area waits for the lookup (a draft that is answered is never
 * offered for submission first); `submitInPanel` false leaves it to the caller, which puts it after
 * the published results card (Review, when answered).
 */
export function DraftSubmitSection({
  slurm,
  recommended,
  coresError,
  onSlurmChange,
  checks,
  publishedAnswer,
  submitArea,
  submitInPanel = true,
}: {
  slurm: SlurmConfig;
  recommended: Recommended | null;
  /** What the server said about the cores. */
  coresError?: string;
  onSlurmChange: (slurm: SlurmConfig) => void;
  checks: DraftChecksState;
  publishedAnswer: PublishedAnswerState;
  submitArea: ReactNode;
  submitInPanel?: boolean;
}) {
  return (
    <>
      {/* What SLURM is asked for. Account, partition and walltime are the gateway's, so only cores
          are here, beside the run time they change. */}
      <ComputeSection config={slurm} recommended={recommended} serverErrors={{ cores: coresError }} onChange={onSlurmChange} />

      <CheckNotes checks={checks} />

      {publishedAnswer.status === "loading" && <AnswerSkeleton />}
      {publishedAnswer.status === "error" && (
        <p role="status" className="flex items-start gap-2 px-1 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          We couldn&apos;t check whether this is already published. You can still submit it.
        </p>
      )}
      {submitInPanel && publishedAnswer.status !== "loading" && submitArea}
    </>
  );
}
