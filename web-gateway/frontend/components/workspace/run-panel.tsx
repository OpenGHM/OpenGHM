"use client";

import type { ReactNode } from "react";
import { Check, ChevronRight, Info, Loader2, Settings2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AnswerSkeleton } from "@/components/workspace/draft-run-notes";
import type { RunFigures } from "@/lib/workspace/run-figures";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { PublishedAnswerState } from "@/lib/workspace/use-published-answer";

/** One line of the panel's list: what it is, and its value. */
function PanelRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-[550] text-foreground">{children}</dd>
    </div>
  );
}

/** The status disc: a ring with a mark in it, as the design's `.vd` (done: filled green; not ready: the count in warning). */
const DISC = "grid size-8 shrink-0 place-items-center rounded-full border-[1.5px] text-[14px]";
const HEADLINE = "text-[16px] font-[650] text-foreground";
const SUB = "mt-0.5 text-[13.5px] leading-[1.5] text-muted-foreground";

/** Whether the draft can run, in a word and a line: what is wrong is listed by the submit card below it. */
function Readiness({
  blockers,
  checks,
  essentialsLeft,
}: {
  blockers: number;
  checks: DraftChecksState;
  essentialsLeft?: readonly string[];
}) {
  if (blockers > 0 && essentialsLeft && essentialsLeft.length > 0) {
    return (
      <div className="flex items-start gap-3">
        <span className={`${DISC} border-warning text-warning`} aria-hidden="true">
          {essentialsLeft.length}
        </span>
        <div>
          <p className={HEADLINE}>Not ready yet</p>
          <p className={SUB}>
            {essentialsLeft.length === 1 ? "1 essential left" : `${essentialsLeft.length} essentials left`}:{" "}
            {essentialsLeft.join(", ")}.
          </p>
        </div>
      </div>
    );
  }
  if (blockers > 0) {
    return (
      <div className="flex items-start gap-3">
        <span className={`${DISC} border-warning text-warning`} aria-hidden="true">
          {blockers}
        </span>
        <div>
          <p className={HEADLINE}>Not ready to run</p>
          <p className={SUB}>{blockers === 1 ? "One thing to fix, below." : `${blockers} things to fix, below.`}</p>
        </div>
      </div>
    );
  }
  if (checks.status === "loading" || checks.status === "none") {
    return (
      <div role="status" className="flex items-start gap-3">
        <span className={`${DISC} border-input text-muted-foreground`} aria-hidden="true">
          <Loader2 className="size-4 motion-safe:animate-spin" />
        </span>
        <div>
          <p className={HEADLINE}>Checking the run</p>
          <p className={SUB}>Looking at whether the datasets cover it.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-3">
      <span className={`${DISC} border-success bg-success text-white`} aria-hidden="true">
        <Check className="size-4" />
      </span>
      <div>
        <p className={HEADLINE}>Ready to run</p>
        <p className={SUB}>
          {checks.status === "ready"
            ? "Every check passes."
            : "The datasets could not be checked here; the submit checks them too."}
        </p>
      </div>
    </div>
  );
}

/**
 * The "Run" panel beside the settings page (ADR 0053), which is the review the Review step used to be: whether
 * the draft can run and what stands in the way (`submitCard`, a `DraftSubmitCard` in its panel form, lists each
 * problem with a Fix link and has the button), how many changes it has (a button to the Changes tab), the
 * compute it asks for (`figures`), the published results when there are some for exactly these settings
 * (a draft that is answered is never offered for submission first: while that is looked up, a skeleton stands
 * where the button will be), Save draft with where saving stands, and the draft's name and description.
 * Nothing here saves by itself.
 */
export function RunPanel({
  blockers,
  checks,
  figures,
  changes,
  fromCode,
  essentialsLeft,
  wbmVersion,
  publishedAnswer,
  submitCard,
  testCard = null,
  saveButton,
  saveStatus,
  onShowChanges,
  onChangeCores,
  disabled = false,
}: {
  /** How many things stand in the way of a submit. */
  blockers: number;
  checks: DraftChecksState;
  figures: RunFigures;
  /** How many parameters the draft changes (sets, for a draft from a WBM code version). */
  changes: number;
  fromCode: boolean;
  /** The essentials a draft from a WBM code version still lacks (their names), when it has the checks. */
  essentialsLeft?: readonly string[];
  /** The WBM code version of a draft that starts from one. */
  wbmVersion?: string | null;
  publishedAnswer: PublishedAnswerState;
  /** The submit card, in its panel form: for a published answer, the rerun one. */
  submitCard: ReactNode;
  /** The test run (ADR 0057), under the submit card: one time step, no output. */
  testCard?: ReactNode;
  saveButton: ReactNode;
  /** `SaveStatus` or `NewDraftStatus`, on a light surface. */
  saveStatus: ReactNode;
  onShowChanges: () => void;
  onChangeCores: () => void;
  disabled?: boolean;
}) {
  return (
    <section aria-labelledby="draft-run-heading" className="flex flex-col gap-[18px] rounded-card bg-card px-6 py-[22px] text-card-foreground shadow-raised">
      <h2 id="draft-run-heading" tabIndex={-1} className="font-mono text-[13px] tracking-[0.06em] text-primary uppercase outline-none">
        Run
      </h2>

      <Readiness blockers={blockers} checks={checks} essentialsLeft={essentialsLeft} />
      {checks.status === "ready" && !checks.filesChecked && (
        <p role="status" className="flex items-start gap-2 text-[13.5px] leading-[1.5] text-warning">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          The dataset files could not be read, so they were not checked. The run may still fail on a missing file.
        </p>
      )}

      <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-[18px] border-0 p-0">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 border-t pt-4 text-[14.5px]">
          {wbmVersion && <PanelRow label="WBM">{wbmVersion}</PanelRow>}
          <PanelRow label="Changes">
            {changes === 0 ? (
              <span className="text-muted-foreground">None</span>
            ) : (
              <Button
                type="button"
                variant="link"
                onClick={onShowChanges}
                className="h-auto min-h-8 p-0 text-[14.5px] font-[550]"
              >
                {changes} {fromCode ? "set" : "from the snapshot"}
              </Button>
            )}
          </PanelRow>
          <PanelRow label="Cores">
            {figures.checking ? (
              <span className="text-muted-foreground">Checking…</span>
            ) : figures.cores === null && essentialsLeft && essentialsLeft.length > 0 ? (
              <span className="text-muted-foreground">Recommended after the essentials</span>
            ) : (
              <>
                <span>{figures.cores ?? "Not known"}</span>
                {figures.recommended && <span className="text-muted-foreground"> · recommended</span>}
              </>
            )}
          </PanelRow>
          <PanelRow label="Estimated time">
            {figures.cores === null && essentialsLeft && essentialsLeft.length > 0 ? (
              <span className="text-muted-foreground">After the essentials</span>
            ) : (
              <span>{figures.time}</span>
            )}
          </PanelRow>
          {figures.slurm && (
            <PanelRow label="Time limit">
              <span>{figures.slurm}</span>
            </PanelRow>
          )}
          {figures.cache && <PanelRow label="Input cache">{figures.cache}</PanelRow>}
        </dl>

        <Button type="button" variant="link" onClick={onChangeCores} className="-mt-2 h-auto min-h-8 gap-1.5 self-start p-0 text-[14.5px] font-semibold">
          <Settings2 aria-hidden="true" className="size-[15px]" />
          Change cores
          <ChevronRight aria-hidden="true" className="size-3.5" />
        </Button>
      </fieldset>

      {publishedAnswer.status === "loading" && <AnswerSkeleton />}
      {publishedAnswer.status === "error" && (
        <p role="status" className="flex items-start gap-2 text-[13.5px] leading-[1.5] text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          We couldn&apos;t check whether this is already published. You can still submit it.
        </p>
      )}
      {publishedAnswer.status !== "loading" && submitCard}
      {testCard}

      <div className="flex flex-col gap-3">
        <div className="[&>span]:flex [&>span]:w-full [&_button]:min-h-[42px] [&_button]:w-full [&_button]:rounded-[14px]">{saveButton}</div>
        <div className="min-w-0 text-[13.5px] text-muted-foreground">{saveStatus}</div>
      </div>
    </section>
  );
}
