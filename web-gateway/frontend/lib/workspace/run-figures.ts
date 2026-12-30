import {
  describeDuration,
  describeEstimateWithCache,
  effectiveCompute,
  estimatedRunSeconds,
  runsClimatology,
  spoolForDisplay,
  type Recommended,
} from "@/lib/jobs/compute";
import type { DraftContext, DraftLocal } from "@/lib/workspace/draft-state";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { SpoolCheckState } from "@/lib/workspace/use-spool-check";

/** What the Run panel and the navigation say of the compute a draft asks for. */
export interface RunFigures {
  /** The cores the submit asks for, or null when not known. */
  cores: number | null;
  /** The cores come from the snapshot's recommendation (the draft sets none, and nothing was measured). */
  recommended: boolean;
  /** The checks are being asked again: the snapshot's recommendation is not what the run will ask for, so the figures
   *  that would come from it (the cores, the time) are not shown until the answer is in. The draft's own cores are. */
  checking: boolean;
  /** The estimated run time, as `describeDuration` writes it, or "Not known". */
  time: string;
  /** What SLURM is asked for as the time: the measured estimate's walltime. Null without a measured estimate. */
  slurm: string | null;
  /** Whether Anvil's spool cache holds the draft's inputs, as a phrase; null when it was not asked or not answered. */
  cache: string | null;
}

/**
 * The figures of the draft's compute, by the same rule as Compute's rows (`RunComputeRows`): the estimate
 * from the snapshot's measured run when the checks have one (ADR 0048), refined by what the spool cache
 * holds (ADR 0049), else the snapshot's recommendation.
 */
export function runFigures(
  local: DraftLocal,
  ctx: DraftContext,
  recommended: Recommended | null,
  checks: DraftChecksState,
  spool?: SpoolCheckState
): RunFigures {
  const postProcessing = runsClimatology(local.parameters.post_processing, ctx.dataset?.postProcessing);
  const compute = effectiveCompute(local.slurm, recommended, postProcessing);
  const measured = checks.status === "ready" ? checks.compute : null;
  const fallback = estimatedRunSeconds(recommended, postProcessing);
  const cached = spoolForDisplay(spool);
  const checking = checks.status === "loading";
  // asked again: the recommendation is only a guess until the measured estimate answers (it may say 4 where it says 8)
  const guessed = checking && compute.coresSource === "snapshot";
  return {
    checking: guessed,
    cores: measured ? measured.cores : guessed ? null : compute.cores,
    recommended: !measured && !guessed && compute.coresSource === "snapshot" && compute.cores !== null,
    time: measured
      ? describeEstimateWithCache(measured, cached).time
      : guessed
        ? "Checking…"
        : fallback !== null
          ? describeDuration(fallback)
          : "Not known",
    slurm: measured ? describeDuration(measured.walltime_seconds) : null,
    cache:
      cached === "pending"
        ? "Checking…"
        : cached === "unavailable"
          ? "Not checked"
        : cached === null
          ? null
          : cached.state === "cached"
            ? "Cached"
            : cached.state === "partial"
              ? "Partly cached"
              : cached.state === "unlisted"
                ? "Some cached"
              : "Not cached yet",
  };
}
