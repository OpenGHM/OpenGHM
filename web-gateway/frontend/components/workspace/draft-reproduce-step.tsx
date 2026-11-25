"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DraftBasis } from "@/components/workspace/draft-basis";
import { DraftNameSection } from "@/components/workspace/draft-name-section";
import { DraftPanel, DraftSection } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { DraftSubmitSection } from "@/components/workspace/draft-submit-section";
import { SummaryRow as Row, VariablesValue } from "@/components/workspace/draft-summary";
import { describeOutput, snapshotOutput } from "@/components/workspace/output-choice-field";
import { PublishedAnswerCard, PublishedAnswerNotice } from "@/components/workspace/published-answer-card";
import { WizardHelpButton } from "@/components/workspace/wizard-help-panel";
import type { Recommended } from "@/lib/jobs/compute";
import type { SlurmConfig } from "@/lib/jobs/types";
import { dateMessages } from "@/lib/workspace/draft-checks";
import { datasetRows } from "@/lib/workspace/dataset-choices";
import { rowName, rowTitle, viewRows } from "@/lib/workspace/data-view";
import { modulesOn } from "@/lib/workspace/model-parameters";
import type { DraftContext, DraftField, DraftLocal } from "@/lib/workspace/draft-state";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";
import type { PublishedAnswerState } from "@/lib/workspace/use-published-answer";
import type { SpoolCheckState } from "@/lib/workspace/use-spool-check";

/**
 * "Reproduce", the screen a new snapshot draft opens at: run the model snapshot as it was published,
 * on one screen. In order: the snapshot it is based on, what will run (read-only: no Edit links, the
 * point is that nothing changes), the published results when there are some for exactly this
 * configuration (an unchanged reproduce usually has them, so the notice and the card come before
 * anything that spends compute), the name and description, the cores with the checks, and the submit
 * area. "Change settings and run" (`onChangeSettings`) leaves for Period & spin-up with the name and
 * description kept. What Review shares with it is `DraftNameSection`, `DraftSubmitSection` and the
 * summary rows; nothing here saves by itself. The cores and the estimated run time are in the Compute
 * section only (`DraftSubmitSection`), not repeated under "What will run"; the published results card is
 * compact (a line per time step folder, the files behind "Show files").
 */
export function DraftReproduceStep({
  datasetId,
  datasetTitle,
  ctx,
  local,
  recommended,
  onChangeSettings,
  onNameChange,
  onDescriptionChange,
  onSlurmChange,
  serverErrors = {},
  submitArea,
  publishedAnswer = { status: "none" },
  checks = { status: "none" },
  spool,
  modelParameters,
  footer,
  disabled = false,
}: {
  datasetId: string;
  datasetTitle: string;
  ctx: DraftContext;
  local: DraftLocal;
  recommended: Recommended | null;
  onChangeSettings: () => void;
  onNameChange: (name: string) => void;
  onDescriptionChange: (description: string) => void;
  onSlurmChange: (slurm: SlurmConfig) => void;
  serverErrors?: Partial<Record<DraftField, string>>;
  submitArea: ReactNode;
  publishedAnswer?: PublishedAnswerState;
  checks?: DraftChecksState;
  spool?: SpoolCheckState;
  modelParameters?: ModelParametersState;
  /** The row under the submit area (Save as draft). */
  footer?: ReactNode;
  disabled?: boolean;
}) {
  const { parameters, slurm } = local;
  const tree = modelParameters?.status === "ready" ? modelParameters.tree : null;
  const found = ctx.snapshotState === "found" ? ctx.dataset : null;
  const dataView = viewRows(
    datasetRows(tree, parameters.custom_params, local.modelInputIds ?? found?.uses.modelInputs.map((m) => m.id) ?? [])
  );
  const modules = tree ? modulesOn(tree, parameters.custom_params) : [];
  const dateErrors = dateMessages(checks.status === "ready" ? checks.errors : []);
  const answered = publishedAnswer.status === "answered";

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step="reproduce" quiet>
        Run this model snapshot exactly as it was published.
      </DraftStepHeading>

      <DraftBasis
        ctx={ctx}
        datasetId={datasetId}
        fallbackTitle={datasetTitle}
        action={<WizardHelpButton />}
        disabled={disabled}
      />

      <DraftPanel>
        <DraftSection title="What will run">
          <dl className="-my-3 divide-y">
            {dataView.region && <Row label="Region">{rowName(dataView.region)}</Row>}
            <Row mono label="Run period">
              {parameters.temporal_range_start || "No start date"} → {parameters.temporal_range_end || "No end date"}
              {Array.from(new Set([dateErrors.start, dateErrors.end])).map(
                (text) =>
                  text && (
                    <span key={text} className="mt-1 block font-sans text-[13px] text-destructive">
                      {text}
                    </span>
                  )
              )}
            </Row>
            {dataView.climate.length > 0 && (
              <Row label="Climate forcing">
                {dataView.climate.map((row) => (
                  <span key={row.field.path} className="block">
                    <span className="text-muted-foreground">{rowTitle(row.field)}: </span>
                    {rowName(row)}
                  </span>
                ))}
              </Row>
            )}
            {modules.length > 0 && <Row label="Modules on">{modules.join(", ")}</Row>}
            <Row label="Output variables">
              <VariablesValue names={parameters.variables} />
            </Row>
            <Row label="Post-processing">
              {describeOutput(parameters.post_processing ?? snapshotOutput(ctx.dataset))}
            </Row>
          </dl>
        </DraftSection>
      </DraftPanel>

      {answered && (
        <>
          <PublishedAnswerNotice reproduce />
          <PublishedAnswerCard answer={publishedAnswer.answer} draftStart={parameters.temporal_range_start} compact />
        </>
      )}

      <DraftPanel>
        <DraftNameSection
          name={local.name}
          description={local.description}
          serverErrors={serverErrors}
          onNameChange={onNameChange}
          onDescriptionChange={onDescriptionChange}
        />

        <DraftSubmitSection
          slurm={slurm}
          recommended={recommended}
          coresError={serverErrors.cores}
          onSlurmChange={onSlurmChange}
          checks={checks}
          publishedAnswer={publishedAnswer}
          submitArea={submitArea}
        />
      </DraftPanel>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <div className="min-w-0">{footer}</div>
        <Button type="button" variant="outline" onClick={onChangeSettings} className="min-h-10">
          Change settings and run
        </Button>
      </div>
    </fieldset>
  );
}
