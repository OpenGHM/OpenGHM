import { useId, useState } from "react";
import { ChevronRight, Download, TriangleAlert } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { PublishedAnswer, PublishedFile, PublishedFileGroup } from "@/lib/jobs/types";
import { cn } from "@/lib/utils";
import { formatBytes } from "@/lib/workspace/format";

const GROUPS: { group: PublishedFileGroup; title: string }[] = [
  { group: "daily", title: "Daily" },
  { group: "monthly", title: "Monthly" },
  { group: "yearly", title: "Yearly" },
];

/** A file's rows are `variable` sub-lists for monthly and yearly, one list for
 *  daily (a daily file holds every published variable). */
interface Block {
  /** Null for the daily list. */
  variable: string | null;
  files: PublishedFile[];
}

function blocksOf(files: readonly PublishedFile[]): Block[] {
  const byVariable = new Map<string | null, PublishedFile[]>();
  for (const file of files) {
    const list = byVariable.get(file.variable);
    if (list) list.push(file);
    else byVariable.set(file.variable, [file]);
  }
  return [...byVariable.entries()].map(([variable, list]) => ({
    variable,
    files: [...list].sort((a, b) => a.year - b.year),
  }));
}

function FileRow({ file, label }: { file: PublishedFile; label: string }) {
  return (
    <li className="flex min-h-10 items-center justify-between gap-3 border-t border-border/60 px-1 first:border-t-0 sm:min-h-9">
      <span className="font-mono text-sm text-foreground">{file.year}</span>
      <span className="ml-auto text-xs text-muted-foreground">{formatBytes(file.size)}</span>
      <a
        href={file.url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Download ${label} ${file.year}`}
        className="inline-flex min-h-10 items-center gap-1.5 rounded px-1 text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8"
      >
        <Download className="size-3.5" aria-hidden="true" />
        Download
      </a>
    </li>
  );
}

/**
 * The warning at the top of Review when the published results already answer the
 * draft: it has been run and published, so running it again is optional. A static
 * notice (`role="status"`, not an alert), in the `warning` tokens like the other
 * cautions. The files themselves are in `PublishedAnswerCard`.
 */
export function PublishedAnswerNotice({ reproduce = false }: { reproduce?: boolean }) {
  return (
    <section
      role="status"
      aria-labelledby="published-notice-title"
      className="flex items-start gap-3 rounded-card border border-warning/30 bg-warning/10 p-5 text-warning sm:gap-4 sm:px-7"
    >
      <TriangleAlert className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 space-y-1">
        <h3 id="published-notice-title" className="text-base font-[650] tracking-[-0.01em]">
          This simulation has already been run
        </h3>
        <p className="break-words text-sm">
          {reproduce
            ? "This model snapshot already publishes the results of running it as it is, so there is usually no need to run it again. Download the published files below. Reproduce it only to check that the results come out the same: that uses compute time on your allocation."
            : "This model snapshot already publishes the results these settings would compute, so there is no need to run it again. Download the published files below. Run it again only to check that the results reproduce: that uses compute time on your allocation."}
        </p>
      </div>
    </section>
  );
}

/**
 * Review, when the snapshot's published results already answer the draft:
 * which run they come from and for which period,
 * and every file that answers it (daily, then monthly and yearly by variable)
 * with its year, its size and a plain link to the public file. Nothing here
 * runs anything. The card says that files are per year and that a daily file
 * holds every published variable, so what is listed can be wider than what the
 * draft asked for; and, when the draft starts later than the published simulation, that
 * these years come from that run.
 */
export function PublishedAnswerCard({
  answer,
  draftStart,
  compact = false,
}: {
  answer: PublishedAnswer;
  /** The run period start on the draft being reviewed. */
  draftStart: string;
  /** One summary line per time step folder (files and size), the files behind "Show files": Reproduce
   *  uses it, where a long list would push the name and the submit area down. */
  compact?: boolean;
}) {
  const [showFiles, setShowFiles] = useState(false);
  const listId = useId();
  const grouped = GROUPS.map(({ group, title }) => ({
    group,
    title,
    files: answer.files.filter((f) => f.group === group),
  })).filter((g) => g.files.length > 0);
  const startsLater = !!answer.period && !!draftStart && draftStart > answer.period.start;

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="border-b !py-4 !gap-0 grid-rows-1 items-center">
        <CardTitle className="flex items-center gap-2.5 text-[17px] font-[650] tracking-[-0.02em] text-foreground">
          <div className="flex size-8 items-center justify-center rounded-[10px] bg-secondary">
            <Download className="size-4 text-secondary-foreground" aria-hidden="true" />
          </div>
          <h3>Published results</h3>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5 pt-5 pb-6">
        <dl className="grid gap-2 sm:grid-cols-2">
          {answer.period && (
            <div className="rounded-xl bg-muted px-3.5 py-3">
              <dt className="text-xs text-muted-foreground">Published period</dt>
              <dd className="font-mono text-sm font-medium text-foreground">
                {answer.period.start} → {answer.period.end}
              </dd>
            </div>
          )}
          {answer.run_id && (
            <div className="rounded-xl bg-muted px-3.5 py-3">
              <dt className="text-xs text-muted-foreground">Simulation</dt>
              <dd className="break-all font-mono text-sm font-medium text-foreground">{answer.run_id}</dd>
            </div>
          )}
        </dl>

        {startsLater && (
          <p className="text-sm text-muted-foreground">
            Your simulation starts later than the published one. These years come from the published simulation, whose
            spinup began earlier.
          </p>
        )}

        {compact && (
          <div className="space-y-2">
            <ul className="space-y-1 text-sm text-foreground">
              {grouped.map(({ group, title, files }) => (
                <li key={group}>
                  {title} · {files.length} {files.length === 1 ? "file" : "files"} ·{" "}
                  {formatBytes(files.reduce((n, f) => n + f.size, 0))}
                </li>
              ))}
            </ul>
            <button
              type="button"
              aria-expanded={showFiles}
              aria-controls={listId}
              onClick={() => setShowFiles((v) => !v)}
              className="flex min-h-10 items-center gap-1.5 rounded-md px-1 text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8"
            >
              <ChevronRight
                className={cn(
                  "size-4 shrink-0 transition-transform motion-reduce:transition-none",
                  showFiles && "rotate-90",
                )}
                aria-hidden="true"
              />
              {showFiles ? "Hide files" : "Show files"}
            </button>
          </div>
        )}

        {(!compact || showFiles) && (
          <div id={listId} className="space-y-5">
            <div className="space-y-4">
              {grouped.map(({ group, title, files }) => (
                <section key={group} aria-label={`${title} files`} className="space-y-2">
                  <h4 className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm font-semibold text-foreground">
                    <span>{title}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      {files.length} {files.length === 1 ? "file" : "files"} ·{" "}
                      {formatBytes(files.reduce((n, f) => n + f.size, 0))}
                    </span>
                  </h4>
                  <div className="space-y-3 rounded-xl bg-muted px-3.5 py-1">
                    {blocksOf(files).map((block) => (
                      <div key={block.variable ?? "all"}>
                        {block.variable && (
                          <div className="pt-2 font-mono text-xs font-semibold text-muted-foreground">
                            {block.variable}
                          </div>
                        )}
                        <ul>
                          {block.files.map((file) => (
                            <FileRow
                              key={file.key}
                              file={file}
                              label={block.variable ? `${group} ${block.variable}` : group}
                            />
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>

            <p className="text-xs text-muted-foreground">
              Files are per year, and a daily file holds every published variable, not only the ones you chose.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
