import { describeBytes, describeCount, usageLine, usagePercent } from "@/lib/jobs/storage";
import { cn } from "@/lib/utils";
import type { StorageCheck } from "@/lib/jobs/types";

/** Share of the limit from which the line turns to a warning. */
export const WARN_FROM_PERCENT = 90;

/**
 * The header of the runs list: how much run storage on Anvil scratch the person's runs hold against
 * their limit (ADR 0058), with a thin bar. Over 90% of either limit it says so. admin and staff are
 * measured and never limited. Renders nothing without an answer: it is information, not a gate. It sits on
 * the navy band of the Workspace header, so it takes the band's text colours.
 */
export function RunStorageUsage({ storage }: { storage: StorageCheck | null }) {
  if (!storage) return null;
  const exempt = storage.exempt;
  const bytesShare = usagePercent(storage.used_bytes, storage.quota_bytes);
  const filesShare = usagePercent(storage.used_files, storage.quota_files);
  const share = Math.max(bytesShare, filesShare);
  const warn = !exempt && share >= WARN_FROM_PERCENT;
  const filesTight = !exempt && filesShare >= WARN_FROM_PERCENT && filesShare > bytesShare;
  return (
    <div className="mb-3 flex flex-col gap-1.5 text-[13px]" data-testid="run-storage-usage">
      <p className={cn("flex flex-wrap items-baseline gap-x-2", warn ? "text-warning" : "text-hero-foreground-muted")}>
        <span className={cn("font-medium", warn ? "text-warning" : "text-hero-foreground")}>{usageLine(storage)}</span>
        {!exempt && (
          <span>
            ({describeCount(storage.used_files)} of {describeCount(storage.quota_files)} files)
          </span>
        )}
        {warn && (
          <span>
            {filesTight ? "You are close to your file limit." : "You are close to your limit."} Delete runs you no longer
            need to start new ones.
          </span>
        )}
      </p>
      {!exempt && (
        <div
          role="progressbar"
          aria-label="Run storage used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(share)}
          aria-valuetext={`${describeBytes(storage.used_bytes)} of ${describeBytes(storage.quota_bytes)}`}
          className="h-1.5 w-full max-w-sm overflow-hidden rounded-full bg-white/15"
        >
          <div
            className={cn("h-full rounded-full", warn ? "bg-warning" : "bg-hero-eyebrow")}
            style={{ width: `${Math.max(share, storage.used_bytes > 0 ? 1 : 0)}%` }}
          />
        </div>
      )}
    </div>
  );
}
