"use client";

import { useId, useState } from "react";
import { Download, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Skeleton } from "@/components/ui/skeleton";
import type { InitPreview, InitPreviewLine, JobParameters } from "@/lib/jobs/types";
import { cn } from "@/lib/utils";
import { useInitPreview } from "@/lib/workspace/use-init-preview";

type View = "changes" | "whole";

/** What the init looks like once the draft's changes are in it: every line but the ones they replace. */
export const initText = (lines: readonly InitPreviewLine[]): string =>
  lines
    .filter((line) => line.kind !== "del")
    .map((line) => line.text)
    .join("\n") + "\n";

/** The name a downloaded init gets: the snapshot's own, else a generic one for a draft that has no init yet. */
export const initFileName = (preview: InitPreview): string => preview.file ?? "wbm.init";

/** The lines of `view`: all of them, or only those the draft changes. */
export function visibleLines(lines: readonly InitPreviewLine[], view: View): InitPreviewLine[] {
  return view === "whole" ? [...lines] : lines.filter((line) => line.kind !== "same");
}

/** Hands `text` to the browser as a file; a failure of the browser to do so is not reported. */
function download(name: string, text: string) {
  try {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  } catch {
    // nothing to say: the file stays available to Copy
  }
}

const SIGN: Record<InitPreviewLine["kind"], string> = { same: "", del: "−", add: "+" };
const SIGN_NAME: Record<InitPreviewLine["kind"], string | null> = { same: null, del: "Removed: ", add: "Added: " };

/** One line of the file: its number in the snapshot's init, the sign of a change, the text, and a mark for a line the
 *  gateway writes. Added lines have no number. The diff is told in words as well as colour. */
function InitLine({ line }: { line: InitPreviewLine }) {
  return (
    <div
      className={cn(
        "flex min-w-max items-baseline gap-3 px-3 py-px",
        line.kind === "del" && "bg-destructive/10",
        line.kind === "add" && "bg-success/10",
        line.kind === "same" && line.gateway && "bg-muted/60"
      )}
    >
      <span aria-hidden="true" className="w-9 shrink-0 text-right text-muted-foreground tabular-nums select-none">
        {line.no ?? ""}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "w-3 shrink-0 text-center select-none",
          line.kind === "del" && "text-destructive",
          line.kind === "add" && "text-success"
        )}
      >
        {SIGN[line.kind]}
      </span>
      <span className="whitespace-pre text-foreground">
        {SIGN_NAME[line.kind] && <span className="sr-only">{SIGN_NAME[line.kind]}</span>}
        {line.text || " "}
      </span>
      {line.gateway && (
        <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-sans text-[13px] font-semibold text-muted-foreground">
          <Lock aria-hidden="true" className="size-3" />
          set by the gateway
        </span>
      )}
    </div>
  );
}

/**
 * The "Init file" tab (ADR 0056): the WBM init of the draft on screen as it will run, with the lines the draft
 * changes marked against the snapshot's init (`useInitPreview`, which asks the gateway for them while the tab shows).
 * Two views, the changes only or the whole file, with line numbers of the snapshot's file; Copy and Download hand over
 * the init as it will run. It is a preview: the toolkit writes the final file when the run is staged, so quoting and
 * layout may differ in a line that is not a change. There is no editing here: a value is changed on the Settings tab,
 * and what the gateway writes itself is marked.
 */
export function DraftInitTab({
  datasetId,
  parameters,
  modelInputIds,
  active,
}: {
  datasetId: string;
  parameters: JobParameters;
  modelInputIds: string[] | null;
  /** The tab is showing: nothing is asked while it is not. */
  active: boolean;
}) {
  const state = useInitPreview({ datasetId, parameters, modelInputIds, enabled: active });
  const headingId = useId();

  if (state.status === "none" || state.status === "loading") {
    return (
      <section aria-labelledby={headingId} aria-busy="true" className="space-y-3 rounded-card bg-card p-6 shadow-card">
        <h2 id={headingId} className="text-[18px] font-[650] tracking-[-0.02em] text-foreground">
          The init, as it will run
        </h2>
        <div role="status" className="space-y-2">
          <span className="sr-only">Writing the init…</span>
          {[0, 1, 2, 3, 4, 5].map((n) => (
            <Skeleton key={n} className="h-4 w-full" />
          ))}
        </div>
      </section>
    );
  }
  if (state.status === "error") {
    return (
      <section aria-labelledby={headingId} className="space-y-2 rounded-card bg-card p-6 shadow-card">
        <h2 id={headingId} className="text-[18px] font-[650] tracking-[-0.02em] text-foreground">
          The init, as it will run
        </h2>
        <p role="status" className="text-sm text-muted-foreground">
          The init can&apos;t be shown right now. {state.message ?? "Try again in a moment, or go back to Settings."} You
          can still change the settings and run.
        </p>
      </section>
    );
  }

  return <InitFileView preview={state.preview} headingId={headingId} />;
}

/** The init file of `preview`: the heading and what differs, the choice of view, Copy and Download, and the lines. */
export function InitFileView({ preview, headingId }: { preview: InitPreview; headingId: string }) {
  const [view, setView] = useState<View>("whole");
  const text = initText(preview.lines);
  const lines = visibleLines(preview.lines, view);
  const fromEmpty = preview.base === "empty";
  const differ = preview.changed;
  return (
    <section aria-labelledby={headingId} className="space-y-4 rounded-card bg-card p-5 shadow-card sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 space-y-1">
          <h2 id={headingId} className="text-[18px] font-[650] tracking-[-0.02em] break-words text-foreground">
            {preview.file ? `${preview.file}, as it will run` : "The init, as it will run"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {fromEmpty
              ? "Written from what you set on the Settings tab: every line below is new."
              : differ === 0
                ? "No line differs from the snapshot's init."
                : `${differ} ${differ === 1 ? "line differs" : "lines differ"} from the snapshot's init.`}{" "}
            A preview: the toolkit writes the final file when the run starts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!fromEmpty && (
            <div role="group" aria-label="Show" className="flex rounded-lg bg-muted p-0.5">
              {(
                [
                  ["changes", "Changes only"],
                  ["whole", "Whole file"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={view === value}
                  onClick={() => setView(value)}
                  className={cn(
                    "inline-flex min-h-10 items-center rounded-md px-3.5 text-[14px] font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8",
                    view === value ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <CopyButton
            text={text}
            label="init file"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border bg-background px-3 text-[14px] font-semibold text-foreground outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-10 sm:min-h-8"
            onClick={() => download(initFileName(preview), text)}
          >
            <Download aria-hidden="true" />
            Download
          </Button>
        </div>
      </div>

      {lines.length === 0 ? (
        <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          Nothing differs from the snapshot&apos;s init. Choose Whole file to read all of it.
        </p>
      ) : (
        <div
          role="region"
          aria-label="Init file"
          tabIndex={0}
          className="max-h-[70vh] overflow-auto rounded-xl border bg-background py-2 font-mono text-[14px] leading-6 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {lines.map((line, i) => (
            <InitLine key={`${line.kind}-${line.no ?? "n"}-${i}`} line={line} />
          ))}
        </div>
      )}

      <p className="text-[13px] text-muted-foreground">
        Lines marked set by the gateway are written when the run starts (the output folders, and the post-processing forks):
        they cannot be changed here. To change a value, use the Settings tab.
      </p>
    </section>
  );
}
