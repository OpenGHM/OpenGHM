"use client";

import { Button } from "@/components/ui/button";
import {
  DraftCollapsible,
  DraftPanel,
  DraftSection,
} from "@/components/workspace/draft-section";
import { SummaryRow as Row } from "@/components/workspace/draft-summary";
import { ModelInputChanges } from "@/components/workspace/model-input-changes";
import { ModelInputsSection } from "@/components/workspace/model-inputs-section";
import { ChangeList } from "@/components/workspace/model-parameters/change-list";
import {
  ModelParametersSection,
  UnplacedParameters,
} from "@/components/workspace/model-parameters/model-parameters-section";
import { listDiffers, type InputInfo } from "@/lib/workspace/dataset-choices";
import { draftChanges } from "@/lib/workspace/draft-changes";
import type {
  DraftContext,
  DraftField,
  DraftLocal,
} from "@/lib/workspace/draft-state";
import {
  DRAFT_STEPS,
  SETTINGS_SECTIONS,
  STEP_LABELS,
  sectionOfStep,
  WHEN_ANCHOR,
  type Anchor,
  type DraftStep,
} from "@/lib/workspace/draft-wizard";

/** Where the run period of a step is edited: the run period is in When, not in the section of the group's first key. */
const sectionAnchorOf = (step: DraftStep): Anchor => (step === "region_period" ? WHEN_ANCHOR : step);

/** A step as the settings page names it: its section ("Climate"), and the step too where a section holds two
 *  ("Processes · Water use"). */
function stepTitle(step: DraftStep): string {
  // the tab groups by the tree's groups: `region_period` holds the run period (When) as well as the region (Where)
  if (step === "region_period") return "Where and when";
  const section = SETTINGS_SECTIONS.find((s) => s.id === sectionOfStep(step));
  if (!section) return STEP_LABELS[step];
  return section.steps.length > 1 ? `${section.label} · ${STEP_LABELS[step]}` : section.label;
}
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

function EditLink({
  step,
  label,
  field,
  onEditStep,
}: {
  step: Anchor;
  /** What it edits, for its accessible name: "Edit climate parameters". */
  label: string;
  field?: DraftField;
  onEditStep: (step: Anchor, field?: DraftField) => void;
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
 * The "Changes" tab of the settings page: what the draft changes from the snapshot, which is the list Review
 * used to hold. One line for each step that holds a change (the parameters, each with a way back to the
 * section that edits them), the model inputs the run reads when they differ from the snapshot's (a draft from
 * a WBM code version lists them all), then `ModelInputsSection`, where an input is swapped for another of its
 * category, and the init's own description and project name behind a button. Parameters that no step places
 * (`UnplacedParameters`) are shown here so they can be taken away. Nothing here is saved by itself.
 *
 * `onEditStep` receives the field too, so the page can focus it.
 */
export function DraftChangesTab({
  datasetId,
  ctx,
  local,
  onEditStep,
  onParametersChange,
  onSwapModelInput,
  inputCatalogue = [],
  customErrors,
  serverErrors = {},
  modelParameters,
  disabled = false,
}: {
  datasetId: string;
  ctx: DraftContext;
  local: DraftLocal;
  onEditStep: (step: Anchor, field?: DraftField) => void;
  onParametersChange: (parameters: DraftLocal["parameters"]) => void;
  /** A model input of the snapshot was swapped for another of its category: the new list, with the
   *  parameters repointed to it. */
  onSwapModelInput: (
    parameters: DraftLocal["parameters"],
    modelInputIds: string[],
  ) => void;
  /** Every published model input, for the swaps. */
  inputCatalogue?: InputInfo[];
  /** What the server said about each custom parameter it refused, by init key path. */
  customErrors?: Record<string, string>;
  /** What the server said about a field it did not take. */
  serverErrors?: Partial<Record<DraftField, string>>;
  /** The snapshot's parameter tree, for the names of the changed parameters; without it a change is listed by its key. */
  modelParameters?: ModelParametersState;
  /** Everything off, while a submit is under way. */
  disabled?: boolean;
}) {
  const { parameters } = local;
  const tree =
    modelParameters?.status === "ready" ? modelParameters.tree : null;
  const { byStep, run, count } = draftChanges(
    ctx,
    parameters,
    tree,
    local.modelInputIds,
  );
  const found = ctx.snapshotState === "found" ? ctx.dataset : null;
  const base = found?.uses.modelInputs.map((m) => m.id) ?? [];
  const listed = local.modelInputIds ?? base;
  const isCode = !!ctx.code;
  const setParameters = (
    custom_params: DraftLocal["parameters"]["custom_params"],
    forks?: DraftLocal["parameters"]["forks"],
  ) =>
    onParametersChange(
      forks === undefined
        ? { ...parameters, custom_params }
        : { ...parameters, custom_params, forks },
    );
  const modelInputsChanged =
    local.modelInputIds &&
    local.modelInputIds.length > 0 &&
    (isCode || (found && listDiffers(base, local.modelInputIds)));

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftPanel>
        <DraftSection title={isCode ? "What you set" : "What you changed"}>
          {count === 0 && !modelInputsChanged ? (
            <p className="text-sm text-muted-foreground">
              {isCode
                ? "Nothing is set yet. The parameters and datasets you choose are listed here."
                : "Nothing is changed: this draft runs the snapshot as it was published."}
            </p>
          ) : (
            <dl className="-my-3 divide-y">
              {modelInputsChanged && local.modelInputIds && (
                <Row
                  label="Model inputs"
                  edit={
                    <EditLink
                      step="review"
                      field="modelInput"
                      label="model inputs"
                      onEditStep={onEditStep}
                    />
                  }
                >
                  <ModelInputChanges
                    ids={local.modelInputIds}
                    base={isCode ? [] : base}
                  />
                </Row>
              )}
              {DRAFT_STEPS.map((step) => ({
                step,
                run: run.filter((r) => r.step === step),
                changes: byStep.find((e) => e.step === step)?.changes ?? [],
              }))
                .filter((e) => e.run.length > 0 || e.changes.length > 0)
                .map(({ step, run: runChanges, changes }) => (
                  <Row
                    key={step}
                    label={stepTitle(step)}
                    edit={
                      <EditLink
                        step={changes.length === 0 && runChanges.length > 0 ? sectionAnchorOf(step) : step}
                        field={
                          changes.length === 0 ? runChanges[0].field : "custom"
                        }
                        label={`${stepTitle(step).toLowerCase()} ${changes.length === 0 ? "settings" : "parameters"}`}
                        onEditStep={onEditStep}
                      />
                    }
                  >
                    <span className="font-medium">
                      {changes.length + runChanges.length}{" "}
                      {isCode ? "set" : "changed"}
                    </span>
                    {runChanges.length > 0 && (
                      <ul className="mt-1 space-y-2">
                        {runChanges.map((r) => (
                          <li
                            key={r.field}
                            className="min-w-0 text-[14px] font-normal"
                          >
                            <p className="[overflow-wrap:anywhere]">
                              <span className="mr-1.5">{r.label}</span>
                              <span className="text-muted-foreground">
                                · {r.value}
                              </span>
                            </p>
                            <p className="text-[13px] text-muted-foreground">
                              was: {r.was}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                    {changes.length > 0 && <ChangeList changes={changes} />}
                  </Row>
                ))}
            </dl>
          )}
        </DraftSection>

        <ModelInputsSection
          tree={tree}
          custom={parameters.custom_params}
          forks={parameters.forks ?? null}
          base={base}
          listed={listed}
          inputCatalogue={inputCatalogue}
          error={serverErrors.modelInput}
          onChange={({
            custom: next,
            forks: nextForks,
            modelInputIds: swapped,
          }) => {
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
          // they stay as the snapshot has them, behind a button, and the draft's Name and Description are the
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
          <p className="px-1 text-[13px] text-muted-foreground">
            After the run you can publish it as a new snapshot that is not based
            on another one; until then the results stay on Anvil until they are
            purged.
          </p>
        )}
      </DraftPanel>
    </fieldset>
  );
}
