"use client";

import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, Loader2, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AnswerSkeleton } from "@/components/workspace/draft-run-notes";
import { DraftNameSection } from "@/components/workspace/draft-name-section";
import { PublishedAnswerCard, PublishedAnswerNotice } from "@/components/workspace/published-answer-card";
import type { DraftField, DraftLocal } from "@/lib/workspace/draft-state";
import type { RunFigures } from "@/lib/workspace/run-figures";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { PublishedAnswerState } from "@/lib/workspace/use-published-answer";

/** One line of the panel's list: what it is, and its value. */
function PanelRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-medium text-foreground">{children}</dd>
    </div>
  );
}

/** Whether the draft can run, in a word and a line: what is wrong is listed by the submit card below it. */
function Readiness({ blockers, checks }: { blockers: number; checks: DraftChecksState }) {
  if (blockers > 0) {
    return (
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden="true" />
        <div>
          <p className="text-[18px] font-[650] tracking-[-0.01em] text-foreground">Not ready to run</p>
          <p className="text-sm text-muted-foreground">
            {blockers === 1 ? "One thing to fix, below." : `${blockers} things to fix, below.`}
          </p>
        </div>
      </div>
    );
  }
  if (checks.status === "loading") {
    return (
      <div role="status" className="flex items-start gap-2.5">
        <Loader2 className="mt-0.5 size-5 shrink-0 text-muted-foreground motion-safe:animate-spin" aria-hidden="true" />
        <div>
          <p className="text-[18px] font-[650] tracking-[-0.01em] text-foreground">Checking the run</p>
          <p className="text-sm text-muted-foreground">Looking at whether the datasets cover it.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2.5">
      <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" aria-hidden="true" />
      <div>
        <p className="text-[18px] font-[650] tracking-[-0.01em] text-foreground">Ready to run</p>
        <p className="text-sm text-muted-foreground">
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
  publishedAnswer,
  parameters,
  submitCard,
  saveButton,
  saveStatus,
  name,
  description,
  serverErrors = {},
  onNameChange,
  onDescriptionChange,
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
  publishedAnswer: PublishedAnswerState;
  parameters: DraftLocal["parameters"];
  /** The submit card, in its panel form: for a published answer, the rerun one. */
  submitCard: ReactNode;
  saveButton: ReactNode;
  /** `SaveStatus` or `NewDraftStatus`, on a light surface. */
  saveStatus: ReactNode;
  name: string;
  description: string;
  serverErrors?: Partial<Record<DraftField, string>>;
  onNameChange: (name: string) => void;
  onDescriptionChange: (description: string) => void;
  onShowChanges: () => void;
  onChangeCores: () => void;
  disabled?: boolean;
}) {
  return (
    <section aria-labelledby="draft-run-heading" className="space-y-5 rounded-card bg-card p-5 text-card-foreground shadow-raised">
      <h2 id="draft-run-heading" tabIndex={-1} className="font-mono text-xs tracking-[0.06em] text-primary uppercase outline-none">
        Run
      </h2>

      <Readiness blockers={blockers} checks={checks} />

      <fieldset disabled={disabled} className="min-w-0 space-y-5 border-0 p-0">
        <dl className="divide-y">
          <PanelRow label="Changes">
            {changes === 0 ? (
              <span className="text-muted-foreground">None</span>
            ) : (
              <Button
                type="button"
                variant="link"
                onClick={onShowChanges}
                className="h-auto min-h-8 p-0 text-sm font-medium"
              >
                {changes} {fromCode ? "set" : "from the snapshot"}
              </Button>
            )}
          </PanelRow>
          <PanelRow label="Cores">
            <span className="font-mono">{figures.cores ?? "Not known"}</span>
            {figures.recommended && <span className="font-sans text-muted-foreground"> · recommended</span>}
          </PanelRow>
          <PanelRow label="Estimated time">
            <span className="font-mono">{figures.time}</span>
          </PanelRow>
          {figures.slurm && (
            <PanelRow label="SLURM asks for">
              <span className="font-mono">{figures.slurm}</span>
            </PanelRow>
          )}
          {figures.cache && <PanelRow label="Input cache">{figures.cache}</PanelRow>}
        </dl>

        <Button type="button" variant="link" onClick={onChangeCores} className="h-auto min-h-8 gap-1.5 p-0 text-sm">
          <Settings2 aria-hidden="true" />
          Change cores
        </Button>
      </fieldset>

      {publishedAnswer.status === "answered" && (
        <div className="space-y-3">
          <PublishedAnswerNotice />
          <PublishedAnswerCard answer={publishedAnswer.answer} draftStart={parameters.temporal_range_start} compact />
        </div>
      )}
      {publishedAnswer.status === "loading" && <AnswerSkeleton />}
      {publishedAnswer.status === "error" && (
        <p role="status" className="flex items-start gap-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          We couldn&apos;t check whether this is already published. You can still submit it.
        </p>
      )}
      {publishedAnswer.status !== "loading" && submitCard}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <div className="min-w-0">{saveStatus}</div>
        {saveButton}
      </div>

      <div className="border-t pt-4">
        <fieldset disabled={disabled} className="min-w-0 border-0 p-0">
          <DraftNameSection
            bare
            name={name}
            description={description}
            serverErrors={serverErrors}
            onNameChange={onNameChange}
            onDescriptionChange={onDescriptionChange}
          />
        </fieldset>
      </div>
    </section>
  );
}
