"use client";

import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { isRealDate } from "@/lib/jobs/run-start";
import { draftField } from "@/components/workspace/draft-field";
import { DraftPanel, DraftSection } from "@/components/workspace/draft-section";
import { DraftStepHeading, SectionHead, sectionHeadingId } from "@/components/workspace/draft-step-heading";
import { ModelParametersSection } from "@/components/workspace/model-parameters/model-parameters-section";
import { RunPeriodSetting } from "@/components/workspace/run-period-setting";
import { ChoiceSettingRow } from "@/components/workspace/setting-choice-row";
import { SettingsCard } from "@/components/workspace/setting-row";
import { describeRunPeriodLimits } from "@/lib/jobs/run-period";
import type { ComputeEstimate, JobParameters } from "@/lib/jobs/types";
import { chooseChange, resetChange } from "@/lib/workspace/dataset-choices";
import { stepGroup } from "@/lib/workspace/model-parameters";
import { placedFields } from "@/lib/workspace/placement";
import { codeStartAlignment, forcingCoverage, wholeYears, withDerivedCodeSpinup, withSpinupFollowingStart, withSpinupWithinRunEnd } from "@/lib/workspace/code-basis";
import type { DraftContext, DraftField } from "@/lib/workspace/draft-state";
import { SETTINGS_SECTIONS } from "@/lib/workspace/draft-wizard";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

/** The span from the earlier start to the later end of two periods (ISO dates compare as text). */
function spanOf(a: { start: string; end: string }, b: { start: string; end: string }): { start: string; end: string } {
  return { start: a.start < b.start ? a.start : b.start, end: a.end > b.end ? a.end : b.end };
}

/**
 * The "Where" and "When" sections of the draft, the two halves of the tree's `region_period` group (the page draws Climate
 * between them: the run must lie inside the period the climate data covers, so it is chosen first). Where is the river
 * network and the routing method; When is the run period and the spin-up. `part` says which one this draws (both, one under
 * the other, when it is left out).
 *
 * - **Region.** The river network, named as a region: a row whose drawer lists the published networks
 *   (`ModelParametersSection` draws it, ADR 0054).
 * - **Run period.** A row (`RunPeriodSetting`) between the region and the spin-up: its drawer holds the two dates (years to choose
 *   while the snapshot's runs start on January 1); a date that breaks the snapshot's rules says so in red, and a bad
 *   start offers the nearest good one. The dates lie within what the chosen precipitation and air temperature cover
 *   (`forcingCoverage`), and the snapshot's own period is always allowed. The line under them (`describeRunPeriodLimits`) is only there when the rules
 *   could not be read.
 * - **Spin-up.** A row of the tree's own spin-up fields (loops, start, end), edited together in its drawer.
 * - Everything else the tree places here (the calendar, grid elevation, Save_Vars) is under "More settings in this
 *   section".
 *
 * A draft that starts from a WBM code version (`ctx.code`, ADR 0050) has no snapshot to take a period
 * from: the run period is offered within the common coverage of the forcing chosen on Climate (the bar,
 * the date inputs' limits and a button for the whole years), and picking the start gives the spin-up its
 * default, ten loops over the run's first year, which stays editable.
 *
 * In both kinds of draft, moving the run start moves the spin-up with it (`withSpinupFollowingStart`): WBM repeats
 * the spin-up period before the run and does not tie it to the run, but the convention is that it covers the run's
 * first year, so its state matches the run's start. It follows only while it is attached to the old start (it starts
 * in that month): a spin-up the person set elsewhere stays, and one that would leave the forcing's coverage is cut
 * at its end.
 *
 * It also has to deal with what a draft can hold that no screen creates, so that it can be taken away (a
 * submit refuses it, ADR 0025): a stored spatial subset, shown under "Settings that can't run yet" only when
 * the draft has one, and removable. Everything is controlled: the wizard owns the values and saves them.
 */
export function DraftRegionStep({
  datasetId,
  ctx,
  parameters,
  modelInputIds,
  serverErrors,
  customErrors,
  customError,
  startRefusal,
  checks,
  estimate = null,
  modelParameters,
  onRetryModelParameters,
  onParametersChange,
  disabled = false,
  part,
}: {
  /** Which section: Where, When, or both. */
  part?: "where" | "when";
  datasetId: string;
  ctx: DraftContext;
  parameters: JobParameters;
  /** The run's list of model inputs as the wizard previews it (ADR 0046); null is the snapshot's. */
  modelInputIds: string[] | null;
  /** What the server said about a field it did not take. */
  serverErrors: Partial<Record<DraftField, string>>;
  /** What the server said about each custom parameter it refused, by init key path. */
  customErrors?: Record<string, string>;
  /** What it said about the set as a whole, when its keys are in this step. */
  customError?: string | null;
  /** The server's refusal of the current start (`useDraftSaver().startRefusal`). */
  startRefusal: { message: string; suggestion: string | null } | null;
  /** What the checks of the draft as it stands say about each date: shown when nothing nearer says it. */
  checks?: { start: string | null; end: string | null };
  /** The estimate the checks gave for the draft as it stands (ADR 0048): the note on a changed river network. */
  estimate?: ComputeEstimate | null;
  /** The snapshot's parameter tree (`useModelParameters`), which the region and the spin-up come from. */
  modelParameters?: ModelParametersState;
  onRetryModelParameters?: () => void;
  onParametersChange: (parameters: JobParameters) => void;
  disabled?: boolean;
}) {
  const dataset = ctx.dataset;
  const WHEN_LABEL = SETTINGS_SECTIONS.find((section) => section.id === "when")?.label;
  const WHERE_LABEL = SETTINGS_SECTIONS.find((section) => section.id === "where")?.label;
  const isCode = !!ctx.code;
  const tree = modelParameters?.status === "ready" ? modelParameters.tree : null;
  // The run lies inside what the chosen climate data covers. A snapshot's draft is not held to the snapshot's own
  // published period: that period stays allowed (the published run had it), and the forcing's whole coverage is offered
  // beside it.
  const forcing = forcingCoverage(tree, parameters.custom_params);
  const own = isCode ? null : (dataset?.simulation.temporalCoverage ?? null);
  const coverage = isCode ? forcing : forcing && own ? spanOf(forcing, own) : (forcing ?? own);
  const set = (change: Partial<JobParameters>) => onParametersChange({ ...parameters, ...change });
  const spatial = parameters.spatial_domain;
  // Moving the start moves the spin-up with it, unless the person set a spin-up of their own.
  const startChange = (value: string): Partial<JobParameters> => ({
    temporal_range_start: value,
    custom_params: withSpinupFollowingStart(
      parameters.custom_params,
      tree,
      parameters.temporal_range_start,
      value,
      forcing,
      isCode,
      parameters.temporal_range_end,
    ),
  });
  const offered = forcing ? wholeYears(forcing) : null;

  const { temporal_range_start: start, temporal_range_end: end } = parameters;
  const limits = isCode
    ? forcing
      ? `The forcing you chose covers ${forcing.start} to ${forcing.end} (limited by ${forcing.limitedBy}). ` +
        "The run starts on January 1 and lies inside that."
      : "Choose the precipitation and air temperature on Climate: the run period is offered within their coverage."
    : describeRunPeriodLimits(dataset);
  // A draft from a code version cannot set the period before the forcing is chosen: it must lie inside its coverage.
  const needsForcing = isCode && tree !== null && forcing === null;

  // The spin-up moves with the start, then is kept from ending after the run does (the new end is the run's end).
  const changePeriod = (nextStart: string, nextEnd: string) => {
    // A code draft whose spin-up the person has not set has the default for the period, whatever the steps to it.
    const derived = isCode
      ? withDerivedCodeSpinup(parameters.custom_params, tree, { start, end }, { start: nextStart, end: nextEnd }, forcing)
      : undefined;
    if (derived !== undefined) {
      set({
        ...(nextStart !== start ? { temporal_range_start: nextStart } : {}),
        ...(derived !== parameters.custom_params ? { custom_params: derived } : {}),
        temporal_range_end: nextEnd,
      });
      return;
    }
    const moved = nextStart !== start ? startChange(nextStart) : {};
    const custom = withSpinupWithinRunEnd(
      "custom_params" in moved ? (moved.custom_params ?? null) : parameters.custom_params,
      tree,
      nextEnd,
      end
    );
    set({
      ...moved,
      ...(custom !== parameters.custom_params || "custom_params" in moved ? { custom_params: custom } : {}),
      temporal_range_end: nextEnd,
    });
  };
  // A draft built on a snapshot shows the snapshot's period once it differs; a draft from a code version has none.
  const snapshotPeriod = isCode ? null : (dataset?.simulation.temporalCoverage ?? null);
  const changedFromSnapshot = snapshotPeriod !== null && (start !== snapshotPeriod.start || end !== snapshotPeriod.end);

  const period = (
    <RunPeriodSetting
      dataset={dataset}
      start={start}
      end={end}
      coverage={coverage}
      limits={limits}
      offered={offered}
      coverageOf={isCode || forcing ? "the climate data" : "the snapshot"}
      alignment={isCode ? codeStartAlignment(parameters.custom_params) : null}
      startRefusal={startRefusal}
      serverErrors={serverErrors}
      checks={checks}
      eyebrow={WHEN_LABEL}
      lockedReason={needsForcing ? "Needs the climate data first: the run must lie inside the period it covers." : null}
      was={changedFromSnapshot ? `${snapshotPeriod!.start} → ${snapshotPeriod!.end}` : null}
      onReset={changedFromSnapshot ? () => changePeriod(snapshotPeriod!.start, snapshotPeriod!.end) : null}
      onChange={changePeriod}
    />
  );

  // the river routing method (placement.ts: its place is "routing"): a row of this section, after the region
  const routing = tree ? (placedFields(tree).find((p) => p.place.kind === "routing")?.field ?? null) : null;
  const forks = parameters.forks ?? null;
  const routingRow =
    tree && routing && routing.type === "enum" && routing.editable ? (
      <ChoiceSettingRow
        title="River routing"
        eyebrow={WHERE_LABEL}
        field={routing}
        custom={parameters.custom_params}
        fromCode={isCode}
        error={customErrors?.[routing.path]}
        onApply={(value) => {
          const change = chooseChange(tree, parameters.custom_params, forks, routing, value);
          set(change.forks === undefined ? { custom_params: change.custom } : { custom_params: change.custom, forks: change.forks });
        }}
        onReset={() => {
          const change = resetChange(tree, parameters.custom_params, forks, routing);
          set(change.forks === undefined ? { custom_params: change.custom } : { custom_params: change.custom, forks: change.forks });
        }}
      />
    ) : null;

  // The section draws the row when it has the tree's group; without it (loading, unreadable, none) the row stands alone.
  const drawn = tree !== null && stepGroup(tree.groups, "region_period") !== null;

  const datesPicked = isRealDate(start) && isRealDate(end);
  const showWhere = part !== "when";
  const showWhen = part !== "where";
  const onChange = (custom_params: JobParameters["custom_params"], forks?: JobParameters["forks"]) =>
    set(forks === undefined ? { custom_params } : { custom_params, forks });
  const listed = modelInputIds ?? dataset?.uses.modelInputs.map((m) => m.id) ?? [];

  return (
    <>
      {showWhere && (
        <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
          <DraftStepHeading step="region_period">
            Where the simulation runs: the river network fixes the grid, the extent and the resolution.
          </DraftStepHeading>

          <DraftPanel>
            {modelParameters && (
              <ModelParametersSection
                state={modelParameters}
                step="region_period"
                part="where"
                datasetId={datasetId}
                custom={parameters.custom_params}
                forks={parameters.forks ?? null}
                errors={customErrors}
                error={customError}
                listed={listed}
                period={{ start, end }}
                estimate={estimate}
                rows
                slots={{ routing: routingRow }}
                onChange={onChange}
                onRetry={onRetryModelParameters}
              />
            )}

        {spatial !== null && (
          <DraftSection title="Settings that can't run yet">
            <div className="flex flex-col gap-2 text-[13px] text-warning sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-1">
                <p className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  This draft has a spatial subset. Only the model snapshot&apos;s whole domain can run:
                  remove it to submit.
                </p>
                <p className="ml-5 font-mono text-muted-foreground">
                  N{spatial.north} S{spatial.south} E{spatial.east} W{spatial.west}
                </p>
                {serverErrors.spatial && <p className="ml-5 text-destructive">{serverErrors.spatial}</p>}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-10 shrink-0 sm:min-h-8"
                {...draftField("spatial")}
                onClick={() => set({ spatial_domain: null })}
              >
                Remove
              </Button>
            </div>
          </DraftSection>
        )}
          </DraftPanel>
        </fieldset>
      )}
      {showWhen && (
        <fieldset disabled={disabled} className={`min-w-0 space-y-4 border-0 p-0${showWhere ? " mt-9" : ""}`}>
          <SectionHead section="when" title={WHEN_LABEL} headingProps={{ id: sectionHeadingId("when"), tabIndex: -1 }}>
            When it runs, inside the period the climate data covers, and whether the model is spun up before it.
          </SectionHead>

          <DraftPanel>
            {modelParameters && (
              <ModelParametersSection
                state={modelParameters}
                step="region_period"
                part="when"
                datasetId={datasetId}
                custom={parameters.custom_params}
                forks={parameters.forks ?? null}
                errors={customErrors}
                error={customError}
                listed={listed}
                period={{ start, end }}
                estimate={estimate}
                rows
                slots={{ period }}
                locked={needsForcing ? { spinup: "Set with the run period." } : undefined}
                onChange={onChange}
                onRetry={onRetryModelParameters}
              />
            )}
            {/* The dates do not wait for the tree: while it loads, cannot be read, or has no rows, the row stands alone. */}
            {/* Until the tree has loaded, dates that are not picked yet are not called Required: nothing is drawn but a skeleton. */}
            {modelParameters?.status === "loading" && !datesPicked ? (
              <div role="status" aria-busy="true" className="space-y-3 rounded-2xl border border-border bg-card px-5 py-4">
                <span className="sr-only">Loading the run period…</span>
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-5 w-1/2" />
              </div>
            ) : (
              !(modelParameters && drawn) && <SettingsCard label="Run period">{period}</SettingsCard>
            )}
          </DraftPanel>
        </fieldset>
      )}
    </>
  );
}
