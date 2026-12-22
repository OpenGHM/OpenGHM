"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowLeft, Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fetchPointSamplingLog } from "@/lib/point-sampling/api";
import {
  describePointSamplingFailure,
  FOLDER_OF,
  isActive,
  kmText,
  periodText,
  pointsText,
  secondsText,
  snapText,
  stateText,
} from "@/lib/point-sampling/format";
import type { PointSampling, PointSamplingFile } from "@/lib/point-sampling/types";
import { saveBlob } from "@/components/output/series-chart";
import { StateBadge } from "./point-sampling-list";
import type { SamplingActions } from "./point-sampling-section";
import { PointSamplingResultView } from "./point-sampling-result";

const LOG_BYTES = 6000;
export const LOG_POLL_MS = 5000;

const FILES: { file: PointSamplingFile; what: string }[] = [
  { file: "series.csv", what: "the series, one column for each point" },
  { file: "points.csv", what: "each point, where it snapped and how far" },
  { file: "result.json", what: "the whole result as one JSON file" },
];

function ErrorBox({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-[13.5px] text-status-failed">
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0 break-words">{children}</p>
    </div>
  );
}

/** The live log of a sampling that is going: both streams' tails, read every few seconds. */
function LiveLog({ sampling, pollMs }: { sampling: PointSampling; pollMs: number }) {
  const [log, setLog] = useState<{ stdout: string; stderr: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const read = useCallback(async () => {
    const [out, err] = await Promise.all([
      fetchPointSamplingLog(sampling.job_id, sampling.id, "stdout", undefined, LOG_BYTES).catch(() => null),
      fetchPointSamplingLog(sampling.job_id, sampling.id, "stderr", undefined, LOG_BYTES).catch(() => null),
    ]);
    const text = (r: typeof out) => (r?.ok && r.data.exists ? r.data.data : "");
    return { stdout: text(out), stderr: text(err) };
  }, [sampling.job_id, sampling.id]);
  useEffect(() => {
    let stopped = false;
    const look = () => void read().then((next) => !stopped && mounted.current && setLog(next));
    look();
    const timer = setInterval(look, pollMs);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [read, pollMs]);
  const text = log === null ? "Loading…" : [log.stdout, log.stderr && `--- stderr ---\n${log.stderr}`].filter(Boolean).join("\n") || "Nothing has been written yet.";
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="text-[15px] font-semibold">Log</h4>
      <pre
        tabIndex={0}
        aria-label="Live log of the point sampling"
        className="max-h-56 overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[12px] leading-[1.5] whitespace-pre-wrap break-words"
      >
        {text}
      </pre>
    </div>
  );
}

/**
 * One sampling opened. Going: its state, a live log and Cancel. Failed or cancelled: the headline and the
 * last lines. Done: counts, the points, the chart and the three downloads. Finished ones can be deleted.
 * Cancel and Delete are the section's `actions`, which return the problem in words or null.
 */
export function PointSamplingDetail({
  sampling,
  label,
  units,
  onBack,
  actions,
  pollMs = LOG_POLL_MS,
}: {
  sampling: PointSampling;
  label: string;
  units: string | null;
  onBack: () => void;
  actions: SamplingActions;
  pollMs?: number;
}) {
  const [busy, setBusy] = useState<"cancel" | "delete" | "download" | null>(null);
  const [downloadingFile, setDownloadingFile] = useState<PointSamplingFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A failed download is told beside the Download buttons: the page is long, and the top of it is out of view there.
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const active = isActive(sampling);
  const result = sampling.result;

  const cancel = async () => {
    if (busy) return;
    setError(null);
    setBusy("cancel");
    const problem = await actions.cancel(sampling);
    if (!mounted.current) return;
    setBusy(null);
    setError(problem);
  };

  const remove = async () => {
    if (busy) return;
    setError(null);
    setBusy("delete");
    const problem = await actions.remove(sampling);
    if (!mounted.current) return;
    setBusy(null);
    setError(problem);
  };

  const download = async (file: PointSamplingFile) => {
    if (busy) return;
    setDownloadError(null);
    setBusy("download");
    setDownloadingFile(file);
    try {
      const url = `/api/jobs/${encodeURIComponent(sampling.job_id)}/point-sampling/${encodeURIComponent(sampling.id)}/download?file=${file}`;
      const response = await fetch(url);
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { detail?: { code?: string; message?: string }; code?: string; message?: string } | null;
        const code = body?.detail?.code ?? body?.code;
        const message = body?.detail?.message ?? body?.message;
        setDownloadError(
          describePointSamplingFailure(
            response.status === 401
              ? { ok: false, reason: "session_expired" }
              : { ok: false, reason: "error", status: response.status, code, message: message ?? "Request failed." },
            `download ${file}`
          )
        );
        return;
      }
      saveBlob(await response.blob(), `${sampling.id}-${file}`);
    } catch {
      setDownloadError(`Could not download ${file}. Try again in a moment.`);
    } finally {
      if (mounted.current) {
        setBusy(null);
        setDownloadingFile(null);
      }
    }
  };

  const seconds = secondsText(result?.seconds ?? null);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onBack} className="-ml-2">
          <ArrowLeft aria-hidden="true" />
          All point samplings
        </Button>
        <StateBadge sampling={sampling} />
      </div>

      <div>
        <h3 className="text-[17px] font-semibold tracking-[-0.01em]">{label}</h3>
        <p className="text-[13.5px] text-muted-foreground">
          {periodText(sampling)} · {pointsText(sampling.points.length)} · {snapText(sampling.snap_km)}
          {sampling.snap_km > 0 && ` (${kmText(sampling.snap_km)} at most)`}
        </p>
        <p className="mt-0.5 font-mono text-[12px] text-muted-foreground">{sampling.id}</p>
      </div>

      {error && <ErrorBox>{error}</ErrorBox>}

      <div role="status" aria-live="polite" className="flex flex-col gap-3 text-[13.5px]">
        {active && (
          <>
            <p className="flex items-start gap-2 font-medium">
              <Loader2 className="mt-0.5 size-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
              <span className="min-w-0">
                {sampling.cancel_requested
                  ? "Cancelling. Anvil is stopping the job."
                  : sampling.submitted_at
                    ? "The point sampling is waiting for Anvil or running. You can leave this page."
                    : "The point sampling is being sent to Anvil."}
              </span>
            </p>
            <div>
              <Button type="button" variant="outline" size="sm" disabled={busy !== null || sampling.cancel_requested} onClick={() => void cancel()}>
                {busy === "cancel" ? "Cancelling…" : "Cancel"}
              </Button>
            </div>
          </>
        )}
        {sampling.state === "cancelled" && <p className="text-muted-foreground">{result?.headline ?? "The point sampling was cancelled."}</p>}
        {sampling.state === "failed" && (
          <div className="flex flex-col gap-2 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-status-failed">
            <p className="flex items-start gap-2 font-medium">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{result?.headline ?? "The point sampling failed."}</span>
            </p>
            {result && result.lines.length > 0 && (
              <pre className="max-h-48 overflow-auto rounded-md bg-background/60 p-2 font-mono text-[12px] leading-[1.5] whitespace-pre-wrap break-words text-foreground">
                {result.lines.join("\n")}
              </pre>
            )}
          </div>
        )}
        {sampling.state === "done" && (
          <p className="font-medium">
            {/* The headline already says how many points were sampled and how many were outside
                (`point_sampling.summarise`), so the counts are not said again beside it. */}
            {result?.headline ?? "The point sampling is done."}
            {seconds && <span className="font-normal text-muted-foreground"> It took {seconds}.</span>}
          </p>
        )}
      </div>

      {active && <LiveLog sampling={sampling} pollMs={pollMs} />}

      {sampling.state === "done" && (
        <>
          <PointSamplingResultView sampling={sampling} units={units} label={label} />
          <div className="flex flex-col gap-2">
            <h4 className="text-[15px] font-semibold">Download</h4>
            <ul className="flex flex-wrap gap-2">
              {FILES.map(({ file, what }) => (
                <li key={file}>
                  <Button type="button" variant="outline" size="sm" disabled={busy !== null} aria-busy={downloadingFile === file} onClick={() => void download(file)} title={`Download ${what}`}>
                    {downloadingFile === file ? <Loader2 className="motion-safe:animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}
                    {file}
                  </Button>
                </li>
              ))}
            </ul>
            {downloadError && <ErrorBox>{downloadError}</ErrorBox>}
            <p className="text-[13px] text-muted-foreground">
              The files are kept on Anvil in the run&apos;s work folder, <code className="font-mono">{FOLDER_OF(sampling.id)}</code>, and are
              deleted with the run. The run&apos;s file list shows its output folder only, not this one, so download them here.
            </p>
          </div>
        </>
      )}

      {!active && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          {confirmDelete ? (
            <>
              <p className="text-[13.5px]">Delete this point sampling and its files on Anvil?</p>
              <Button type="button" variant="destructive" size="sm" disabled={busy !== null} onClick={() => void remove()}>
                {busy === "delete" ? "Deleting…" : "Delete"}
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => setConfirmDelete(false)}>
                Keep it
              </Button>
            </>
          ) : (
            <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          )}
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {stateText(sampling)}
      </p>
    </div>
  );
}
