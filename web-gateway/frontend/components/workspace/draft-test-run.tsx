"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, FlaskConical, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActionResult, Job, JobLogChunk, TestRunRecord } from "@/lib/jobs/types";
import type { FlushResult } from "@/lib/workspace/use-draft-saver";

/** How often a running test is looked at. The job is a minute or two once SLURM starts it. */
export const TEST_POLL_MS = 5000;
/** The tail of each stream the log shows. */
const LOG_BYTES = 6000;

/** The test run's own refusal, in words: the backend's message when it has one. */
function describeFailure(result: Extract<ActionResult<Job>, { ok: false }>): string {
  if (result.reason === "session_expired") return "Your session has expired. Sign in again to run a test.";
  if (result.reason === "not_found") return "This snapshot draft no longer exists.";
  return result.message ?? "The test run could not be started.";
}

/** Whether the draft has changed since the test started: unsaved edits, or a save after it. */
function changedSince(record: TestRunRecord, savedAt: string | null): boolean {
  if (savedAt === null) return true;
  if (record.draft_updated_at === null) return false;
  const a = Date.parse(record.draft_updated_at);
  const b = Date.parse(savedAt);
  return Number.isFinite(a) && Number.isFinite(b) && a !== b;
}

function timeOf(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/**
 * "Test run", beside the submit button of the Run panel (ADR 0057): WBM's `-test` on the saved draft,
 * one time step and no output, as a short job on Anvil, so the person learns the setup starts before
 * the run uses allocation. It saves first (`flush`), as a submit does, because the test reads what the
 * server holds. It is not a run: the draft stays a draft.
 *
 * - `initial` is the draft's test run as the page loaded. While it is `testing` the card looks at the
 *   draft (`poll`) every few seconds and shows the result when there is one; `cancel` ends a test that
 *   is still queued or running. `readLog` fills the Log, which updates while the test runs.
 * - `savedAt` is the `updated_at` of what the server holds, null while edits are not saved: a result
 *   says when the draft has changed since the test.
 * - `blocked` is the same list of problems the submit has (a draft that fails them would not start,
 *   and the server refuses it too).
 * - `unsaved` is a draft that does not exist yet: the button waits for a first save.
 *
 * Everything with an effect is a prop, so this component calls no server action.
 */
export function DraftTestRun({
  jobId,
  initial,
  savedAt,
  blocked,
  unsaved = false,
  flush,
  start,
  cancel,
  poll,
  readLog,
  pollMs = TEST_POLL_MS,
}: {
  jobId: string;
  initial: TestRunRecord | null;
  savedAt: string | null;
  blocked: boolean;
  unsaved?: boolean;
  flush: () => Promise<FlushResult>;
  start: (jobId: string) => Promise<ActionResult<Job>>;
  cancel: (jobId: string) => Promise<ActionResult<Job>>;
  poll: (jobId: string) => Promise<ActionResult<Job>>;
  readLog: (jobId: string, stream: "stdout" | "stderr", offset?: number, limit?: number) => Promise<ActionResult<JobLogChunk>>;
  pollMs?: number;
}) {
  const [record, setRecord] = useState<TestRunRecord | null>(initial);
  const [stage, setStage] = useState<"idle" | "saving" | "starting" | "cancelling">("idle");
  const [error, setError] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [log, setLog] = useState<{ stdout: string; stderr: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const testing = record?.state === "testing";

  const loadLog = useCallback(async () => {
    const [out, err] = await Promise.all([
      readLog(jobId, "stdout", undefined, LOG_BYTES).catch(() => null),
      readLog(jobId, "stderr", undefined, LOG_BYTES).catch(() => null),
    ]);
    if (!mounted.current) return;
    const text = (r: typeof out) => (r?.ok && r.data.exists ? r.data.data : "");
    setLog({ stdout: text(out), stderr: text(err) });
  }, [jobId, readLog]);

  // While the test is going: look at the draft, and read the log when it is open. The last look after
  // it ends is the one that carries the result.
  useEffect(() => {
    if (!testing || !jobId) return;
    let stopped = false;
    const tick = async () => {
      const result = await poll(jobId).catch(() => null);
      if (stopped || !mounted.current) return;
      if (result?.ok && result.data.test_run) setRecord(result.data.test_run);
      if (logOpen) void loadLog();
    };
    const timer = setInterval(() => void tick(), pollMs);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [testing, jobId, poll, pollMs, logOpen, loadLog]);

  const run = async () => {
    if (stage !== "idle" || blocked || unsaved) return;
    setError(null);
    setStage("saving");
    let saved: FlushResult;
    try {
      saved = await flush();
    } catch {
      saved = { ok: false };
    }
    if (!mounted.current) return;
    if (!saved.ok) {
      setError("Your latest changes could not be saved, so no test was started. Check the save status at the top of the page.");
      setStage("idle");
      return;
    }
    if (saved.withheld.length > 0) {
      setError("Some changes are not saved, so no test was started. Fix them, then try again.");
      setStage("idle");
      return;
    }
    setStage("starting");
    const result = await start(jobId).catch(() => null);
    if (!mounted.current) return;
    setStage("idle");
    if (result === null) {
      setError("Could not confirm that the test started. Reload the page to see whether it did.");
      return;
    }
    if (!result.ok) {
      setError(describeFailure(result));
      return;
    }
    setRecord(result.data.test_run ?? null);
    setLog(null);
  };

  const stop = async () => {
    if (stage !== "idle") return;
    setError(null);
    setStage("cancelling");
    const result = await cancel(jobId).catch(() => null);
    if (!mounted.current) return;
    setStage("idle");
    if (result === null) setError("Could not confirm that the test was cancelled.");
    else if (!result.ok) setError(describeFailure(result));
    else if (result.data.test_run) setRecord(result.data.test_run);
  };

  const finished = timeOf(record?.finished_at ?? null);
  const changed = record !== null && record.state !== "testing" && changedSince(record, savedAt);

  return (
    <div className="flex flex-col gap-3 border-t pt-4">
      <Button
        type="button"
        variant="outline"
        disabled={blocked || unsaved || stage !== "idle" || testing}
        onClick={() => void run()}
        className="min-h-[42px] w-full rounded-[14px] text-[14px]"
      >
        {stage === "saving" || stage === "starting" ? (
          <>
            <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />
            {stage === "saving" ? "Saving…" : "Starting…"}
          </>
        ) : (
          <>
            <FlaskConical aria-hidden="true" />
            Test run
          </>
        )}
      </Button>
      <p className="text-[13px] leading-[1.5] text-muted-foreground">
        Runs one time step to check the setup starts. Takes a few minutes and writes no output.
        {unsaved && " Save the draft first."}
      </p>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-[13.5px] text-status-failed"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p className="min-w-0 break-words">{error}</p>
        </div>
      )}

      {record && (
        <div role="status" className="flex flex-col gap-2 text-[13.5px]">
          {record.state === "testing" && (
            <>
              <p className="flex items-start gap-2 font-medium">
                <Loader2 className="mt-0.5 size-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
                <span className="min-w-0">
                  The test run is waiting for Anvil or running. You can leave this page.
                </span>
              </p>
              <Button
                type="button"
                variant="link"
                disabled={stage !== "idle"}
                onClick={() => void stop()}
                className="h-auto min-h-8 self-start p-0 text-[13.5px]"
              >
                {stage === "cancelling" ? "Cancelling…" : "Cancel the test run"}
              </Button>
            </>
          )}
          {record.state === "passed" && (
            <p className="flex items-start gap-2 font-medium text-success">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0">{record.result?.headline ?? "The test run passed."}</span>
            </p>
          )}
          {record.state === "failed" && (
            <div className="flex flex-col gap-2 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-status-failed">
              <p className="flex items-start gap-2 font-medium">
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{record.result?.headline ?? "The test run failed."}</span>
              </p>
              {record.result && record.result.lines.length > 0 && (
                <pre className="max-h-48 overflow-auto rounded-md bg-background/60 p-2 font-mono text-[12px] leading-[1.5] whitespace-pre-wrap break-words text-foreground">
                  {record.result.lines.join("\n")}
                </pre>
              )}
            </div>
          )}
          {record.state === "cancelled" && (
            <p className="text-muted-foreground">The test run was cancelled.</p>
          )}
          {record.state !== "testing" && (
            <p className="text-[13px] text-muted-foreground">
              {finished ? `Finished at ${finished}.` : "Finished."}
              {changed && " The draft has changed since, so run the test again to check the new setup."}
            </p>
          )}
          <details
            open={logOpen}
            onToggle={(event) => {
              const open = (event.currentTarget as HTMLDetailsElement).open;
              setLogOpen(open);
              if (open) void loadLog();
            }}
          >
            <summary className="cursor-pointer text-[13px] font-[550] text-primary">Log</summary>
            {logOpen && (
              <pre className="mt-2 max-h-56 overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[12px] leading-[1.5] whitespace-pre-wrap break-words">
                {log === null
                  ? "Loading…"
                  : [log.stdout, log.stderr && `--- stderr ---\n${log.stderr}`].filter(Boolean).join("\n") ||
                    "Nothing has been written yet."}
              </pre>
            )}
          </details>
        </div>
      )}
    </div>
  );
}
