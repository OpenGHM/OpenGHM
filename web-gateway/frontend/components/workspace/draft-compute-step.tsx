"use client";

import { ComputeSection } from "@/components/workspace/compute-fields";
import { CheckNotes } from "@/components/workspace/draft-run-notes";
import { DraftPanel } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { RunComputeTiles } from "@/components/workspace/draft-summary";
import type { Recommended } from "@/lib/jobs/compute";
import type { SlurmConfig } from "@/lib/jobs/types";
import type { DraftContext, DraftField, DraftLocal } from "@/lib/workspace/draft-state";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { SpoolCheckState } from "@/lib/workspace/use-spool-check";

/**
 * The "Compute" section of the settings page, the Review step's `review` step (ADR 0053): the cores
 * (`ComputeSection`: a stepper, quick choices and the memory they give), the estimated run time, what SLURM
 * is asked for and the input cache (`RunComputeTiles`: the snapshot's measured run when the checks have one, ADR 0048, refined by what the
 * spool cache holds, ADR 0049), and the notes of the checks (`CheckNotes`: still being asked, the warnings,
 * or that they could not be asked). The errors among the checks are the Run panel's to list. Nothing here
 * saves by itself.
 */
export function DraftComputeStep({
  ctx,
  local,
  recommended,
  serverErrors = {},
  onSlurmChange,
  checks,
  spool,
  disabled = false,
}: {
  ctx: DraftContext;
  local: DraftLocal;
  recommended: Recommended | null;
  /** What the server said about a field it did not take. */
  serverErrors?: Partial<Record<DraftField, string>>;
  onSlurmChange: (slurm: SlurmConfig) => void;
  checks: DraftChecksState;
  spool?: SpoolCheckState;
  /** Everything off, while a submit is under way. */
  disabled?: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step="review">What Anvil gives the run: cores, memory and time.</DraftStepHeading>

      <DraftPanel>
        {/* What SLURM is asked for. Account, partition and walltime are the gateway's, so only cores
            are here, beside the run time they change. */}
        <ComputeSection
          config={local.slurm}
          recommended={recommended}
          estimate={checks.status === "ready" ? checks.compute : null}
          sizing={checks.status === "loading"}
          serverErrors={{ cores: serverErrors.cores }}
          onChange={onSlurmChange}
        >
          <RunComputeTiles local={local} ctx={ctx} recommended={recommended} checks={checks} spool={spool} />
        </ComputeSection>
        <p className="px-1 text-[13.5px] leading-[1.5] text-muted-foreground">
          Account and partition are the gateway&apos;s. A run longer than one job continues in the next one.
        </p>

        <CheckNotes checks={checks} />
      </DraftPanel>
    </fieldset>
  );
}
