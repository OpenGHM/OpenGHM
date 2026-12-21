import { HardDriveDownload } from "lucide-react";
import { CopyButton } from "@/components/workspace/copy-button";
import { RunFiles } from "@/components/workspace/run-file-browser";
import { TimeStamp } from "@/components/common/time-stamp";
import type { FilesState, OutputManifest } from "@/lib/jobs/types";
import {
  describeRunSize,
  EMPTY_RETENTION,
  filesGone,
  retentionSentence,
  type RetentionFacts,
} from "@/lib/jobs/storage";
import { formatBytes, purgeAround, RETENTION_DAYS } from "@/lib/workspace/format";

/**
 * COMPLETED, under the status headline: where the result is, from the job's
 * own record of what it wrote (`output`, ADR 0026), and when Anvil may delete
 * it. Output stays on Anvil scratch (ADR 0023): nothing is uploaded, and what
 * is ticked in the browser (`RunFiles`) is streamed as one ZIP of at most 10 GB
 * (ADR 0040). A run whose files Anvil's purge has removed says that instead.
 */
export function CompletedResults({
  jobId,
  workDir,
  completedAt,
  output,
  files,
  retention,
}: {
  jobId: string;
  workDir: string | null;
  completedAt: string | null;
  output: OutputManifest | null;
  files: FilesState | null;
  /** When the gateway deletes the files, and what they hold (ADR 0058). */
  retention?: RetentionFacts;
}) {
  if (filesGone(files)) {
    return (
      <p className="mt-5 flex items-start gap-2 text-sm text-muted-foreground">
        <HardDriveDownload className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {files === "expired"
          ? (retentionSentence({ ...EMPTY_RETENTION, ...retention, files }) ?? "The files were deleted.")
          : "Anvil's scratch purge removed this simulation's files."}
      </p>
    );
  }
  const around = purgeAround(completedAt);
  const kept = retention ? retentionSentence({ ...EMPTY_RETENTION, ...retention, files }) : null;
  const size = describeRunSize(retention?.storage_bytes, retention?.storage_files);

  return (
    <div className="mt-5 space-y-5">
      {workDir && (
        <div className="space-y-2 rounded-[14px] bg-secondary p-4">
          <div className="text-[13px] font-semibold text-secondary-foreground">Results on Anvil scratch</div>
          <div className="flex items-start gap-2.5 sm:items-center">
            <code className="min-w-0 flex-1 font-mono text-[14px] break-all text-hero sm:overflow-x-auto sm:break-normal sm:whitespace-nowrap sm:[scrollbar-width:thin]">
              {workDir}
            </code>
            <CopyButton text={workDir} label="path" tone="primary" />
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-7 gap-y-2.5">
        {output ? (
          <div className="flex gap-7">
            <Stat value={output.file_count} label="files in output" />
            <Stat value={output.nc_count} label=".nc files" />
            <Stat value={formatBytes(output.total_bytes)} label="output size" />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            This simulation finished before the gateway recorded what it wrote, so its file count and size are
            not shown.
          </p>
        )}
        <RunFiles jobId={jobId} />
      </div>

      {size && (
        <p className="text-sm text-muted-foreground">
          Whole run folder on scratch (output, inputs and logs):{" "}
          <span className="font-medium text-foreground">{size}</span>
        </p>
      )}

      <p className="flex items-center gap-2.5 rounded-xl bg-warning/10 px-3.5 py-3 text-[14.5px] leading-normal text-warning">
        <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-queued" />
        <span>
          {kept ? (
            kept
          ) : around ? (
            <>
              Anvil deletes these files around{" "}
              <TimeStamp value={around} format="date" className="font-semibold" /> if unused
            </>
          ) : (
            <>Anvil deletes files that are not used for {RETENTION_DAYS} days</>
          )}
          {!kept && <> &mdash; copy what you need.</>}
        </span>
      </p>
    </div>
  );
}

/** A figure of the results: a mono value over a small label. */
function Stat({ value, label }: { value: number | string; label: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="font-mono text-xl font-medium text-foreground">{value}</span>{" "}
      <span className="text-[13px] text-muted-foreground">{label}</span>
    </div>
  );
}
