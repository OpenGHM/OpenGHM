"use client";

import { type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ClampedName } from "@/components/common/clamped-name";
import { basisTitle, snapshotHref } from "@/components/workspace/draft-basis";
import { describeOutput, snapshotOutput } from "@/components/workspace/output-choice-field";
import { snapshotFacts } from "@/components/workspace/snapshot-facts";
import { DraftNameSection } from "@/components/workspace/draft-name-section";
import { DraftCollapsible, DraftPanel, DraftSection } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { DraftSubmitSection } from "@/components/workspace/draft-submit-section";
import { RunComputeRows, SummaryRow as Row, VariablesValue } from "@/components/workspace/draft-summary";
import { PublishedAnswerCard, PublishedAnswerNotice } from "@/components/workspace/published-answer-card";
import type { Recommended } from "@/lib/jobs/compute";
import type { SlurmConfig } from "@/lib/jobs/types";
import { customStep, dateMessages } from "@/lib/workspace/draft-checks";
import { describeChanges } from "@/lib/workspace/model-parameters";
import { ChangeList } from "@/components/workspace/model-parameters/change-list";
import { ModelParametersSection, UnplacedParameters } from "@/components/workspace/model-parameters/model-parameters-section";
import { ModelInputsSection } from "@/components/workspace/model-inputs-section";
import { ModelInputChanges } from "@/components/workspace/model-input-changes";
import { datasetRows, listDiffers, type InputInfo } from "@/lib/workspace/dataset-choices";
import { rowFile, rowName, rowTitle, viewRows } from "@/lib/workspace/data-view";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { SpoolCheckState } from "@/lib/workspace/use-spool-check";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";
import type { PublishedAnswerState } from "@/lib/workspace/use-published-answer";
import type { DraftContext, DraftField, DraftLocal } from "@/lib/workspace/draft-state";
import { DRAFT_STEPS, STEP_LABELS, type DraftStep } from "@/lib/workspace/draft-wizard";

export { NAME_NUDGE } from "@/components/workspace/draft-name-section";

function EditLink({
  step,
  label,
  field,
  onEditStep,
}: {
  step: DraftStep;
  /** What it edits, for its accessible name: "Edit run period". */
  label: string;
  field?: DraftField;
  onEditStep: (step: DraftStep, field?: DraftField) => void;
}) {
  return (
    <Button
      type="button"
      variant="link"
      aria-label={`Edit ${label}`}
      onClick={() => onEditStep(step, field)}
      className="h-auto min-h-10 p-0 text-sm sm:min-h-8"
    >
      Edit
    </Button>
  );
}

/**
 * The last step, "Review": the snapshot draft's name and description, then one list that says what
 * will run, each line with a way back to the step that edits it (the changed parameters one line for each step
 * that holds a change), the model inputs the run reads (`ModelInputsSection`, where an input is swapped), the run's
 * details from the tree's `review` group, then the cores (`ComputeSection`)
 * beside the estimated run time they change, and, last, the submit area (`submitArea`, a
 * `DraftSubmitCard`: it lists what stands in the way, each with a link to fix it, and has the button).
 *
 * The name, the description and the cores are the only things edited here: the name is the first
 * thing on the step, so a draft nobody has named says why a name helps (`NAME_NUDGE`) and still
 * submits (it keeps the name the header and the list give it). "Based on" has no Edit (a draft's
 * starting point cannot change), only its repository link. `onEditStep` receives the field too so
 * the wizard can focus it.
 *
 * `publishedAnswer` is what the wizard learned about the snapshot's published
 * results for this draft (`usePublishedAnswer`). Answered: a warning notice comes first, the panel ends with
 * the summary, the published results card follows it, and `submitArea` (then the
 * secondary "Run anyway") goes under the card. Loading: a skeleton in place of
 * the submit area. Otherwise `submitArea` ends the panel as ever, with a note
 * above it when the check itself failed.
 *
 * `checks` is what the rules of the parameter tree say about the draft (`useDraftChecks`).
 * The errors are the submit card's to list (it has a Fix link for each, and its button is off);
 * the run period row also says the ones about a date, under the dates. The warnings and notes
 * are a "Heads up" card, and a check still being asked or that failed is one line.
 */
export function DraftReviewStep({
  datasetId,
  datasetTitle,
  ctx,
  local,
  recommended,
  onEditStep,
  onNameChange,
  onDescriptionChange,
  onSlurmChange,
  onParametersChange,
  onSwapModelInput,
  inputCatalogue = [],
  customErrors,
  serverErrors = {},
  submitArea,
  publishedAnswer = { status: "none" },
  checks = { status: "none" },
  spool,
  modelParameters,
  disabled = false,
}: {
  datasetId: string;
  datasetTitle: string;
  ctx: DraftContext;
  local: DraftLocal;
  recommended: Recommended | null;
  onEditStep: (step: DraftStep, field?: DraftField) => void;
  onNameChange: (name: string) => void;
  onDescriptionChange: (description: string) => void;
  onSlurmChange: (slurm: SlurmConfig) => void;
  onParametersChange: (parameters: DraftLocal["parameters"]) => void;
  /** A model input of the snapshot was swapped for another of its category: the new list, with the
   *  parameters repointed to it. */
  onSwapModelInput: (parameters: DraftLocal["parameters"], modelInputIds: string[]) => void;
  /** Every published model input, for the swaps. */
  inputCatalogue?: InputInfo[];
  /** What the server said about each custom parameter it refused, by init key path. */
  customErrors?: Record<string, string>;
  /** What the server said about a field it did not take. */
  serverErrors?: Partial<Record<DraftField, string>>;
  submitArea: ReactNode;
  publishedAnswer?: PublishedAnswerState;
  /** The rules of the parameter tree the draft fails, for the notes and the date errors. */
  checks?: DraftChecksState;
  /** Whether the spool cache holds this draft's days (`useSpoolCheck`, ADR 0049); refines the run time. */
  spool?: SpoolCheckState;
  /** The snapshot's parameter tree, for the names of the changed parameters;
   *  without it a change is listed by its key. */
  modelParameters?: ModelParametersState;
  /** Everything off, while a submit is under way. */
  disabled?: boolean;
}) {
  const { parameters, slurm } = local;
  const spatial = parameters.spatial_domain;
  const tree = modelParameters?.status === "ready" ? modelParameters.tree : null;
  const changes = describeChanges(parameters.custom_params, tree, parameters.forks, !!ctx.code);
  // The changes by the step that holds each key, in the steps' order
  const changesByStep = DRAFT_STEPS.map((step) => ({
    step,
    changes: changes.filter((c) => customStep([c.path], tree) === step),
  })).filter((entry) => entry.changes.length > 0);
  const found = ctx.snapshotState === "found" ? ctx.dataset : null;
  const base = found?.uses.modelInputs.map((m) => m.id) ?? [];
  const listed = local.modelInputIds ?? base;
  const title = basisTitle(ctx, datasetTitle);
  const facts = found ? snapshotFacts(found) : [];
  // The data the draft reads, by name: the region and the climate forcing (the rest is the snapshot's
  // unless the draft changed it, which the model inputs and the changed parameters say).
  const dataView = viewRows(datasetRows(tree, parameters.custom_params, listed));
  const setParameters = (custom_params: DraftLocal["parameters"]["custom_params"], forks?: DraftLocal["parameters"]["forks"]) =>
    onParametersChange(forks === undefined ? { ...parameters, custom_params } : { ...parameters, custom_params, forks });
  const dateErrors = dateMessages(checks.status === "ready" ? checks.errors : []);
  // A draft that starts from a WBM code version (ADR 0050): every dataset is the draft's own choice, so
  // all of them are listed, and nothing of a snapshot is linked or has a post-processing to inherit.
  const isCode = !!ctx.code;

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step="review">
        {publishedAnswer.status === "answered"
          ? "Check what you asked for, then download the published results."
          : "Check what will run, then submit it to Anvil."}
      </DraftStepHeading>

      {publishedAnswer.status === "answered" && <PublishedAnswerNotice />}

      <DraftPanel>
        <DraftNameSection
          name={local.name}
          description={local.description}
          serverErrors={serverErrors}
          onNameChange={onNameChange}
          onDescriptionChange={onDescriptionChange}
        />

        <DraftSection>
          <dl className="-my-3 divide-y">
            <Row
              label="Based on"
              edit={
                !isCode && (found || ctx.snapshotState === "unavailable") ? (
                  <Link
                    href={snapshotHref(datasetId)}
                    className="inline-flex min-h-10 items-center gap-1 rounded text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8"
                  >
                    View
                    <ArrowUpRight className="size-3.5" aria-hidden="true" />
                    <span className="sr-only"> {title} in the repository</span>
                  </Link>
                ) : undefined
              }
            >
              <ClampedName lines={2} className="font-medium">
                {title}
              </ClampedName>
              {facts.length > 0 && <span className="block text-[13px] text-muted-foreground">{facts.join(" · ")}</span>}
              {isCode && (
                <span className="block text-[13px] text-muted-foreground">
                  Built from WBM code alone: every input below was chosen for this draft.
                </span>
              )}
            </Row>
            {dataView.region && (
              <Row
                label="Region"
                edit={<EditLink step="region_period" field="custom" label="region" onEditStep={onEditStep} />}
              >
                {rowName(dataView.region)}
              </Row>
            )}
            <Row
              mono
              label="Run period"
              edit={<EditLink step="region_period" field="start" label="run period" onEditStep={onEditStep} />}
            >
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
              <Row
                label="Climate forcing"
                edit={<EditLink step="climate" field="custom" label="climate forcing" onEditStep={onEditStep} />}
              >
                {dataView.climate.map((row) => (
                  <span key={row.field.path} className="block">
                    <span className="text-muted-foreground">{rowTitle(row.field)}: </span>
                    {rowName(row)}
                    {rowFile(row) && <span className="ml-1 font-mono text-xs text-muted-foreground">({rowFile(row)})</span>}
                  </span>
                ))}
              </Row>
            )}
            <Row
              label="Output variables"
              edit={<EditLink step="outputs" field="variables" label="output variables" onEditStep={onEditStep} />}
            >
              <VariablesValue names={parameters.variables} />
            </Row>
            {isCode && dataView.others.length > 0 && (
              <Row label="Soil & other data" edit={<EditLink step="land" field="custom" label="soil and other data" onEditStep={onEditStep} />}>
                {dataView.others.flatMap((group) => group.rows).map((row) => (
                  <span key={row.field.path} className="block">
                    <span className="text-muted-foreground">{rowTitle(row.field)}: </span>
                    {rowName(row)}
                    {rowFile(row) && <span className="ml-1 font-mono text-xs text-muted-foreground">({rowFile(row)})</span>}
                  </span>
                ))}
              </Row>
            )}
            {!isCode && (
              <Row
                label="Post-processing"
                edit={<EditLink step="outputs" field="postProcessing" label="post-processing" onEditStep={onEditStep} />}
              >
                {describeOutput(parameters.post_processing ?? snapshotOutput(ctx.dataset))}
              </Row>
            )}
            <RunComputeRows local={local} ctx={ctx} recommended={recommended} checks={checks} spool={spool} />
            {spatial && (
              <Row
                label="Spatial subset"
                edit={<EditLink step="region_period" field="spatial" label="spatial subset" onEditStep={onEditStep} />}
              >
                <span className="font-mono text-xs">
                  N{spatial.north} S{spatial.south} E{spatial.east} W{spatial.west}
                </span>
              </Row>
            )}
            {isCode && local.modelInputIds && local.modelInputIds.length > 0 && (
              <Row
                label="Model inputs"
                edit={<EditLink step="review" field="modelInput" label="model inputs" onEditStep={onEditStep} />}
              >
                <ModelInputChanges ids={local.modelInputIds} base={[]} />
              </Row>
            )}
            {local.modelInputIds && found && listDiffers(base, local.modelInputIds) && (
              <Row
                label="Model inputs"
                edit={<EditLink step="review" field="modelInput" label="model inputs" onEditStep={onEditStep} />}
              >
                <ModelInputChanges ids={local.modelInputIds} base={base} />
              </Row>
            )}
            {changesByStep.map(({ step, changes: stepChanges }) => (
              <Row
                key={step}
                label={STEP_LABELS[step]}
                edit={
                  <EditLink step={step} field="custom" label={`${STEP_LABELS[step].toLowerCase()} parameters`} onEditStep={onEditStep} />
                }
              >
                <span className="font-medium">
                  {stepChanges.length} {ctx.code ? "set" : "changed"}
                </span>
                <ChangeList changes={stepChanges} />
              </Row>
            ))}
          </dl>
        </DraftSection>

        <ModelInputsSection
          tree={tree}
          custom={parameters.custom_params}
          forks={parameters.forks ?? null}
          base={base}
          listed={listed}
          inputCatalogue={inputCatalogue}
          error={serverErrors.modelInput}
          onChange={({ custom: next, forks: nextForks, modelInputIds: swapped }) => {
            const nextParameters =
              nextForks === undefined
                ? { ...parameters, custom_params: next }
                : { ...parameters, custom_params: next, forks: nextForks };
            if (swapped) onSwapModelInput(nextParameters, swapped);
            else onParametersChange(nextParameters);
          }}
        />

        {modelParameters?.status === "ready" && (
          // The init's own description and project name: the gateway does not write the draft's name into them, so
          // they stay as the snapshot has them, behind a button, and the draft's Name and Description above are the
          // only name and description a person is asked for.
          <DraftCollapsible
            title="Description in the init"
            summary="The Comment and Project keys of the init keep what the snapshot has unless you change them."
            fields={["custom"]}
            openLabel="Show"
            closeLabel="Hide"
          >
            <ModelParametersSection
              state={modelParameters}
              step="review"
              toolbar={false}
              datasetId={datasetId}
              custom={parameters.custom_params}
              forks={parameters.forks ?? null}
              errors={customErrors}
              onChange={setParameters}
            />
          </DraftCollapsible>
        )}

        {modelParameters && (
          <UnplacedParameters
            state={modelParameters}
            custom={parameters.custom_params}
            forks={parameters.forks ?? null}
            errors={customErrors}
            onChange={setParameters}
          />
        )}

        {isCode && (
          <p className="px-1 text-xs text-muted-foreground">
            After the run you can publish it as a new snapshot that is not based on another one; until then the
            results stay on Anvil until they are purged.
          </p>
        )}

        <DraftSubmitSection
          slurm={slurm}
          recommended={recommended}
          coresError={serverErrors.cores}
          onSlurmChange={onSlurmChange}
          checks={checks}
          publishedAnswer={publishedAnswer}
          submitArea={submitArea}
          submitInPanel={publishedAnswer.status !== "answered"}
        />
      </DraftPanel>

      {publishedAnswer.status === "answered" && (
        <>
          <PublishedAnswerCard
            answer={publishedAnswer.answer}
            draftStart={parameters.temporal_range_start}
          />
          {submitArea}
        </>
      )}
    </fieldset>
  );
}
