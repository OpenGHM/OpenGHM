"use client";

import { Button } from "@/components/ui/button";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { BasisNotice } from "@/components/workspace/draft-basis";
import { DraftChangesTab } from "@/components/workspace/draft-changes-tab";
import { DraftComputeStep } from "@/components/workspace/draft-compute-step";
import { scrollToStep } from "@/components/workspace/draft-field";
import { tabId, tabPanelId, type DraftTab } from "@/components/workspace/draft-hero";
import { DraftInitTab } from "@/components/workspace/draft-init-tab";
import { EssentialsBanner } from "@/components/workspace/essentials-banner";
import { DraftOutputStep } from "@/components/workspace/draft-output-step";
import { DraftRegionStep } from "@/components/workspace/draft-region-step";
import { SettingsPageProvider, sectionHeadingId } from "@/components/workspace/draft-step-heading";
import { DraftTreeStep } from "@/components/workspace/draft-tree-step";
import { ALL_PARAMETERS_ID, requestDrawerKey } from "@/components/workspace/parameters/all-parameters-drawer";
import { ParametersSection } from "@/components/workspace/parameters/parameters-section";
import { ADD_PROCESS_ID } from "@/components/workspace/processes/processes-drawer";
import { processRowId } from "@/components/workspace/processes/process-row";
import { ProcessesSection } from "@/components/workspace/processes/processes-section";
import { RunPanel } from "@/components/workspace/run-panel";
import { DraftModelInputsProvider } from "@/components/workspace/draft-model-inputs";
import { RowNotesProvider, warningsByPath } from "@/components/workspace/row-notes";
import { ShowAdvancedProvider } from "@/components/workspace/settings-advanced";
import { SettingsNav } from "@/components/workspace/settings-nav";
import { RevealProvider, type RevealRequest } from "@/components/workspace/settings-reveal";
import { SettingsSearch } from "@/components/workspace/settings-search";
import type { Recommended } from "@/lib/jobs/compute";
import type { ComputeEstimate, SlurmConfig } from "@/lib/jobs/types";
import { dateMessages } from "@/lib/workspace/draft-checks";
import type { InputInfo } from "@/lib/workspace/dataset-choices";
import type { DraftChanges } from "@/lib/workspace/draft-changes";
import { type DraftContext, type DraftField, type DraftLocal } from "@/lib/workspace/draft-state";
import { PROCESSES_ANCHOR, sectionElementId, type Anchor, type SectionId } from "@/lib/workspace/draft-wizard";
import { essentials, type Essential } from "@/lib/workspace/essentials";
import { coefficientItems } from "@/lib/workspace/parameter-list";
import { keysElsewhere } from "@/lib/workspace/placement";
import { allModules, moduleIsOn } from "@/lib/workspace/model-parameters";
import { prefersReducedMotion, revealSetting, scrollToElement } from "@/lib/workspace/reveal-setting";
import { buildSearchIndex, resolveTarget, type SearchEntry } from "@/lib/workspace/settings-search";
import { useOpenedProcesses } from "@/lib/workspace/use-opened-processes";
import type { RunFigures } from "@/lib/workspace/run-figures";
import type { SectionBadge } from "@/lib/workspace/section-badges";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";
import type { PublishedAnswerState } from "@/lib/workspace/use-published-answer";
import type { SpoolCheckState } from "@/lib/workspace/use-spool-check";

/** The section each essential is in, for the scroll when its row is not drawn. */
const ESSENTIAL_ANCHOR: Record<Essential["id"], Anchor> = {
  region: "region_period",
  precipitation: "climate",
  "air-temperature": "climate",
  "run-period": "when",
  "soil-water": "land",
  "rooting-depth": "land",
  "output-variables": "outputs",
};

/**
 * The settings page of a draft (ADR 0053), under the hero: the list of sections on the left, the sections one
 * under the other in the middle (Where, Climate, When, Land surface and soil, Processes, Model parameters,
 * Outputs, Compute: Where and When are the two halves of one tree group, in the order things can be chosen: the run must lie
 * inside the period the climate data covers; Climate, Land surface and soil, Outputs and Compute are a group each, Processes
 * and Model parameters are the tree's processes and its coefficients wherever the tree puts them, ADR 0055), and the
 * Run panel on the right. The Changes tab shows the list that Review used to hold in the middle instead, and the Init
 * file tab the init as it will run (ADR 0056); the Run panel stays. The page also holds what spans the sections: the
 * search (`SettingsSearch`, Cmd/Ctrl+K), the one "Show advanced" switch, the essentials banner of a draft from a WBM
 * code version, and the request that opens a closed "More settings" for a key the search picked.
 *
 * Every part is controlled: the wizard owns the draft, the saving and the submit, and this lays them out. Both
 * tabs stay mounted (the inactive one is `hidden`), so what a section holds (an opened card, a half-typed
 * field) is still there when the tab comes back. Below `lg` the list is a row above the sections, and the Run
 * panel comes after them.
 */
export function DraftSettingsPage({
  tab,
  active,
  badges,
  hrefFor,
  onSelectSection,
  onEditStep,
  ctx,
  datasetId,
  local,
  modelParameters,
  onRetryModelParameters,
  inputCatalogue,
  serverErrors,
  startRefusal,
  rowErrors,
  wholeSetError,
  checks,
  spool,
  publishedAnswer,
  changes,
  figures,
  blockers,
  recommended,
  disabled,
  onParametersChange,
  onSwapModelInput,
  onSlurmChange,
  onShowChanges,
  onTabChange,
  searchOpen,
  onSearchOpenChange,
  submitCard,
  testCard,
  saveButton,
  saveStatus,
}: {
  tab: DraftTab;
  /** The section being read (the one marked in the list). */
  active: SectionId;
  badges: Partial<Record<SectionId, SectionBadge>>;
  hrefFor: (step: Anchor) => string;
  /** A section was chosen in the list. */
  onSelectSection: (step: Anchor, section: SectionId) => void;
  /** An Edit link (Changes) or a Fix link (Run panel): the step and the field to focus. */
  onEditStep: (step: Anchor, field?: DraftField) => void;
  ctx: DraftContext;
  datasetId: string;
  local: DraftLocal;
  modelParameters: ModelParametersState;
  onRetryModelParameters: () => void;
  inputCatalogue: InputInfo[];
  /** What the server said about each field it did not take (none for a draft that is not stored). */
  serverErrors: Partial<Record<DraftField, string>>;
  startRefusal: { message: string; suggestion: string | null } | null;
  /** What the server, and for a code basis the checklist, said about each parameter, by init key path. */
  rowErrors: Record<string, string> | undefined;
  /** The server's message for the whole set of parameters, for the step that holds its first key. */
  wholeSetError: (step: Anchor) => string | null;
  checks: DraftChecksState;
  spool: SpoolCheckState;
  publishedAnswer: PublishedAnswerState;
  changes: DraftChanges;
  figures: RunFigures;
  /** How many things stand in the way of a submit. */
  blockers: number;
  recommended: Recommended | null;
  /** Everything off, while a submit is under way. */
  disabled: boolean;
  onParametersChange: (parameters: DraftLocal["parameters"]) => void;
  onSwapModelInput: (parameters: DraftLocal["parameters"], modelInputIds: string[]) => void;
  onSlurmChange: (slurm: SlurmConfig) => void;
  /** The "N from the snapshot" of the Run panel: open the Changes tab. */
  onShowChanges: () => void;
  /** A pick of the search needs the Settings tab. */
  onTabChange: (tab: DraftTab) => void;
  /** The search dialog, opened by the band's button and by Cmd/Ctrl+K. */
  searchOpen: boolean;
  onSearchOpenChange: (open: boolean) => void;
  /** The Run panel's submit card, in its panel form. */
  submitCard: ReactNode;
  /** The test run under it (ADR 0057). */
  testCard?: ReactNode;
  saveButton: ReactNode;
  saveStatus: ReactNode;
}) {
  const { parameters } = local;
  const estimate: ComputeEstimate | null = (checks.status === "ready" ? checks.compute : null) ?? null;
  const setParameters = (next: DraftLocal["parameters"]) => onParametersChange(next);
  const tree = modelParameters.status === "ready" ? modelParameters.tree : null;
  // what the page draws in Processes and in Model parameters: the sections of the groups leave it out (ADR 0055)
  const elsewhere = useMemo(() => (tree ? keysElsewhere(tree) : undefined), [tree]);
  const [opened, setOpened] = useOpenedProcesses();
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [request, setRequest] = useState<RevealRequest | null>(null);
  const searchIndex = useMemo(() => buildSearchIndex(tree), [tree]);
  const ready = checks.status === "ready";
  const required = useMemo(
    () => essentials({ errors: checks.status === "ready" ? checks.errors : [], variables: parameters.variables }),
    [checks, parameters.variables]
  );

  // Cmd/Ctrl+K opens the search from anywhere on the page.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      onSearchOpenChange(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onSearchOpenChange]);

  // A key the search picked from a closed part ("More settings"): once that has opened, scroll to the key and focus it.
  useEffect(() => {
    if (!request) return;
    let tries = 0;
    let frame = 0;
    const attempt = () => {
      const found = Array.from(document.querySelectorAll<HTMLElement>("[data-param-path]")).find(
        (el) => el.getAttribute("data-param-path") === request.path
      );
      if (found) {
        scrollToElement(found);
        found.querySelector<HTMLElement>("input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])")?.focus({ preventScroll: true });
      } else if (tries++ < 30) {
        frame = requestAnimationFrame(attempt);
      }
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [request]);

  /** Bring a setting the search found into view: its row (opening its drawer where that is the way to the setting),
   *  or a key of a closed part, or its section. The settings tab is shown first; the page has drawn it a frame later. */
  const pick = useCallback(
    (entry: SearchEntry) => {
      onTabChange("settings");
      const custom = parameters.custom_params;
      const coefficients = tree ? coefficientItems(tree, custom, opened, rowErrors ?? {}) : [];
      const action = resolveTarget(entry, {
        processOn: (path) => {
          const mod = tree ? allModules(tree.groups).find((m) => m.path === path) : undefined;
          return mod !== undefined && moduleIsOn(mod, custom, opened);
        },
        applies: (path) => coefficients.find((c) => c.placed.field.path === path)?.applies === true,
        processRowId,
        addProcessId: ADD_PROCESS_ID,
        allParametersId: ALL_PARAMETERS_ID,
        coefficientRowId: (path) => `parameter:${path}`,
      });
      // the drawer lists what the init sets: a key it does not set is listed once the search asks for it
      if (entry.target.kind === "parameter" || (entry.target.kind === "coefficient" && action.kind === "row" && action.rowId === ALL_PARAMETERS_ID))
        requestDrawerKey(entry.target.path);
      if ((action.kind === "reveal" || action.kind === "row") && action.advanced) setShowAdvanced(true);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (action.kind === "reveal") setRequest((r) => ({ path: action.path, tick: (r?.tick ?? 0) + 1 }));
          else if (action.kind === "row" && revealSetting(action.rowId, { open: action.open })) return;
          else scrollToStep(entry.anchor);
        })
      );
    },
    [onTabChange, parameters.custom_params, tree, opened, rowErrors]
  );
  const continueTo = useCallback((next: Essential) => {
    if (!revealSetting(next.rowId, { open: true })) scrollToStep(ESSENTIAL_ANCHOR[next.id]);
  }, []);
  const rowNotes = useMemo(() => (checks.status === "ready" ? warningsByPath(checks.warnings) : {}), [checks]);
  const treeProps = {
    ctx,
    datasetId,
    parameters,
    modelInputIds: local.modelInputIds,
    customErrors: rowErrors,
    modelParameters,
    onRetryModelParameters,
    onParametersChange: setParameters,
    estimate,
    elsewhere,
    disabled,
  } as const;

  return (
    <SettingsPageProvider value>
      <ShowAdvancedProvider value={{ showAdvanced, setShowAdvanced }}>
      <DraftModelInputsProvider value={local.modelInputIds}>
      <RowNotesProvider value={rowNotes}>
      <RevealProvider value={request}>
      <div className="lg:grid lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-x-8 lg:gap-y-5 xl:grid-cols-[200px_minmax(0,1fr)_320px]">
        <div
          className={
            tab === "settings"
              ? "mb-4 lg:sticky lg:top-6 lg:col-start-1 lg:row-start-1 lg:mb-0 lg:self-start"
              : "hidden"
          }
        >
          <SettingsNav
            active={active}
            badges={badges}
            hrefFor={hrefFor}
            onSelect={onSelectSection}
          />
        </div>

        <div className="min-w-0 space-y-9 lg:col-start-2 lg:row-start-1 lg:col-end-3">
          <div
            role="tabpanel"
            id={tabPanelId("settings")}
            aria-labelledby={tabId("settings")}
            hidden={tab !== "settings"}
            className="space-y-9"
          >
            <BasisNotice ctx={ctx} />

            {ctx.code && ready && (
              <EssentialsBanner items={required.items} left={required.left} next={required.next} onContinue={continueTo} />
            )}

            <section id={sectionElementId("where")} aria-labelledby="draft-step-region_period-heading" className="scroll-mt-4">
              <DraftRegionStep
                part="where"
                datasetId={datasetId}
                ctx={ctx}
                parameters={parameters}
                modelInputIds={local.modelInputIds}
                serverErrors={serverErrors}
                customErrors={rowErrors}
                customError={wholeSetError("region_period")}
                startRefusal={startRefusal}
                checks={checks.status === "ready" ? dateMessages(checks.errors, tree) : undefined}
                estimate={estimate}
                modelParameters={modelParameters}
                onRetryModelParameters={onRetryModelParameters}
                onParametersChange={setParameters}
                disabled={disabled}
              />
            </section>

            <section id={sectionElementId("climate")} aria-labelledby="draft-step-climate-heading" className="scroll-mt-4">
              <DraftTreeStep step="climate" customError={wholeSetError("climate")} {...treeProps} />
            </section>

            <section id={sectionElementId("when")} aria-labelledby={sectionHeadingId("when")} className="scroll-mt-4">
              <DraftRegionStep
                part="when"
                datasetId={datasetId}
                ctx={ctx}
                parameters={parameters}
                modelInputIds={local.modelInputIds}
                serverErrors={serverErrors}
                customErrors={rowErrors}
                customError={wholeSetError("region_period")}
                startRefusal={startRefusal}
                checks={checks.status === "ready" ? dateMessages(checks.errors, tree) : undefined}
                estimate={estimate}
                modelParameters={modelParameters}
                onRetryModelParameters={onRetryModelParameters}
                onParametersChange={setParameters}
                disabled={disabled}
              />
            </section>

            <section id={sectionElementId("land")} aria-labelledby="draft-step-land-heading" className="scroll-mt-4">
              <DraftTreeStep step="land" customError={wholeSetError("land")} {...treeProps} />
            </section>

            <section
              id={sectionElementId("processes")}
              aria-labelledby={sectionHeadingId("processes")}
              className="scroll-mt-4"
            >
              <ProcessesSection
                state={modelParameters}
                datasetId={datasetId}
                parameters={parameters}
                errors={rowErrors}
                error={wholeSetError(PROCESSES_ANCHOR)}
                disabled={disabled}
                opened={opened}
                setOpened={setOpened}
                onParametersChange={setParameters}
                onChooseOutputs={() => onEditStep("outputs", "variables")}
              />
            </section>

            <section
              id={sectionElementId("parameters")}
              aria-labelledby={sectionHeadingId("parameters")}
              className="scroll-mt-4"
            >
              <ParametersSection
                state={modelParameters}
                datasetId={datasetId}
                parameters={parameters}
                errors={rowErrors}
                error={wholeSetError("parameters")}
                disabled={disabled}
                opened={opened}
                onParametersChange={setParameters}
              />
            </section>

            <section id={sectionElementId("outputs")} aria-labelledby="draft-step-outputs-heading" className="scroll-mt-4">
              <DraftOutputStep
                ctx={ctx}
                datasetId={datasetId}
                parameters={parameters}
                modelInputIds={local.modelInputIds}
                serverErrors={serverErrors}
                customErrors={rowErrors}
                customError={wholeSetError("outputs")}
                hidden={elsewhere}
                opened={opened}
                modelParameters={modelParameters}
                onRetryModelParameters={onRetryModelParameters}
                onParametersChange={setParameters}
                disabled={disabled}
              />
            </section>

            <section id={sectionElementId("compute")} aria-labelledby="draft-step-review-heading" className="scroll-mt-4">
              <DraftComputeStep
                ctx={ctx}
                local={local}
                recommended={recommended}
                serverErrors={serverErrors}
                onSlurmChange={onSlurmChange}
                checks={checks}
                spool={spool}
                disabled={disabled}
              />
            </section>
          </div>

          <div
            role="tabpanel"
            id={tabPanelId("init")}
            aria-labelledby={tabId("init")}
            hidden={tab !== "init"}
          >
            <DraftInitTab
              datasetId={datasetId}
              parameters={parameters}
              modelInputIds={local.modelInputIds}
              active={tab === "init"}
            />
          </div>

          <div
            role="tabpanel"
            id={tabPanelId("changes")}
            aria-labelledby={tabId("changes")}
            hidden={tab !== "changes"}
          >
            <DraftChangesTab
              datasetId={datasetId}
              ctx={ctx}
              local={local}
              onEditStep={onEditStep}
              onParametersChange={setParameters}
              onSwapModelInput={onSwapModelInput}
              inputCatalogue={inputCatalogue}
              customErrors={rowErrors}
              serverErrors={serverErrors}
              modelParameters={modelParameters}
              disabled={disabled}
            />
          </div>
        </div>

        <div id="draft-run-panel" className="mt-6 min-w-0 scroll-mt-4 lg:col-start-2 lg:row-start-2 lg:mt-0 xl:col-start-3 xl:row-start-1 xl:sticky xl:top-6 xl:max-h-[calc(100dvh-3rem)] xl:self-start xl:overflow-y-auto">
          <RunPanel
            blockers={blockers}
            checks={checks}
            figures={figures}
            changes={changes.count}
            fromCode={!!ctx.code}
            essentialsLeft={ctx.code && ready ? required.items.filter((item) => !item.done).map((item) => item.label) : undefined}
            wbmVersion={ctx.code?.version ?? null}
            publishedAnswer={publishedAnswer}
            submitCard={submitCard}
            testCard={testCard}
            saveButton={saveButton}
            saveStatus={saveStatus}
            onShowChanges={onShowChanges}
            onChangeCores={() => onEditStep("review", "cores")}
            disabled={disabled}
          />
        </div>
      </div>
      <SettingsSearch open={searchOpen} onOpenChange={onSearchOpenChange} index={searchIndex} onPick={pick} />
      </RevealProvider>
      </RowNotesProvider>
      </DraftModelInputsProvider>
      </ShowAdvancedProvider>
      {/* Below xl the Run panel follows the sections: this bar keeps its verdict and a way to it in reach. */}
      <div
        role="region"
        aria-label="Run summary"
        className="sticky bottom-0 z-30 -mx-4 mt-6 flex items-center gap-3 border-t bg-card px-4 py-2.5 sm:-mx-7 sm:px-7 xl:hidden"
      >
        <p className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
          {blockers > 0 ? (blockers === 1 ? "1 thing to fix" : `${blockers} things to fix`) : "All checks pass"}
        </p>
        <Button
          type="button"
          size="sm"
          className="min-h-10"
          onClick={() => document.getElementById("draft-run-panel")?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" })}
        >
          Go to Run
        </Button>
      </div>
    </SettingsPageProvider>
  );
}
