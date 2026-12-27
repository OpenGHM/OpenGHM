"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ActionError } from "@/components/workspace/action-error";
import { focusDraftField, scrollToStep } from "@/components/workspace/draft-field";
import { DraftHero, type DraftTab } from "@/components/workspace/draft-hero";
import { DraftSettingsPage } from "@/components/workspace/draft-settings-page";
import { snapshotOutput } from "@/components/workspace/output-choice-field";
import { DraftSubmitCard } from "@/components/workspace/draft-submit-card";
import { DraftTestRun } from "@/components/workspace/draft-test-run";
import { JobDeleteButton } from "@/components/workspace/job-delete-button";
import { LeaveDraftDialog } from "@/components/workspace/leave-draft-dialog";
import { NewDraftStatus, SaveDraftButton } from "@/components/workspace/new-draft-controls";
import { PageBody } from "@/components/layout/page-hero";
import { SaveStatus } from "@/components/workspace/save-status";
import { WizardHelpProvider } from "@/components/workspace/wizard-help-context";
import { helpStepOfSection } from "@/lib/workspace/wizard-help";
import { SessionExpiredBanner } from "@/components/workspace/session-expired-banner";
import { describeSubmitFailure } from "@/components/workspace/submit-summary";
import { cancelTestRun, fetchJob, fetchTestRunLog, startTestRun, submitDraft } from "@/lib/jobs/actions";
import { validateSlurmConfig } from "@/lib/jobs/compute";
import { displayName } from "@/lib/jobs/display-name";
import { draftSource } from "@/lib/jobs/draft-source";
import type { ActionFailure, ActionResult, Job, SubmitError } from "@/lib/jobs/types";
import { newerJob, writeDraftCache } from "@/lib/workspace/draft-cache";
import {
  clampName,
  fromJob,
  isDirty,
  submitProblems,
  type DraftContext,
  type DraftField,
  type DraftLocal,
} from "@/lib/workspace/draft-state";
import {
  DRAFT_STEPS,
  describeWithheld,
  FIELD_STEP,
  SETTINGS_SECTIONS,
  isLegacyStep,
  newCodeStepHref,
  newCodeWizardPath,
  newStepHref,
  newWizardPath,
  parseAnchor,
  recommendedComputeFor,
  sectionOfStep,
  stepHref,
  type Anchor,
} from "@/lib/workspace/draft-wizard";
import { useLeaveGuard, type LeaveTarget } from "@/lib/workspace/leave-guard";
import { describeNotSaved } from "@/lib/workspace/save-new-draft";
import { checkProblems, customAnchor, withoutRepeats } from "@/lib/workspace/draft-checks";
import { basisOf, basisRef, parseBasisRef } from "@/lib/jobs/basis";
import { missingByPath, PERIOD_REQUIRED } from "@/lib/workspace/code-basis";
import { draftChanges } from "@/lib/workspace/draft-changes";
import { changedPaths, hasCandidates, indexByPath, labelOfKey } from "@/lib/workspace/model-parameters";
import { allOutputNames, monthlyField, monthlyNames } from "@/lib/workspace/monthly-outputs";
import { STEP_ROWS } from "@/lib/workspace/setting-rows";
import { runFigures } from "@/lib/workspace/run-figures";
import { sectionBadges } from "@/lib/workspace/section-badges";
import {
  categoryOfInputs,
  effectiveList,
  knownInputs,
  standingReplacements,
  storedList,
} from "@/lib/workspace/dataset-choices";
import { useActiveSection } from "@/lib/workspace/use-active-section";
import { useInputCatalogue } from "@/lib/workspace/use-input-catalogue";
import { useModelParameters } from "@/lib/workspace/use-model-parameters";
import { type FlushResult, type SaveState, useDraftSaver } from "@/lib/workspace/use-draft-saver";
import { useDraftChecks } from "@/lib/workspace/use-draft-checks";
import { useSpoolCheck } from "@/lib/workspace/use-spool-check";
import { usePublishedAnswer } from "@/lib/workspace/use-published-answer";
import { useSaveNewDraft } from "@/lib/workspace/use-save-new-draft";

/** Which draft the wizard edits: one that is stored (`/workspace/<id>`, saved as
 *  it is edited), or a new snapshot draft that exists only in this browser until
 *  the person saves it (`/workspace/new/<snapshot id>`, or for a draft that starts from a WBM code
 *  version `/workspace/new/code/<name>/<version>`: then `datasetId` is the basis ref,
 *  `code:<name>:<version>`, lib/jobs/basis.ts). */
export type WizardMode = { kind: "saved" } | { kind: "new"; datasetId: string };

const SAVED: WizardMode = { kind: "saved" };

const noop = () => {};

/** What nothing is saved for: the new mode has no server answers to show. */
const NO_ERRORS: Partial<Record<DraftField, string>> = {};
const NO_FIELDS: DraftField[] = [];
const NO_KEYS: Record<string, string> = {};

/** After a submit went through, how long Next gets to show the job's page by
 *  itself before the wizard checks the server and steps in. */
const OPEN_FALLBACK_MS = 2_500;
/** The checks after that one, and the gap between them. */
const OPEN_RETRIES = 3;
const OPEN_RETRY_MS = 2_000;

/** A submit the backend refused because the snapshot already publishes the
 *  result. */
function isAnsweredRefusal(failure: ActionFailure): boolean {
  return failure.reason === "error" && failure.code === "answered_by_published";
}

/** What the header calls a draft: the list's and the tab's `displayName` rule,
 *  applied to the name being typed first (then the slug, the name made of the
 *  snapshot's title and the run period, the run id, `Untitled (<id8>)`). Follows
 *  the input on every keystroke. `Untitled (<id8>)` is only the last display
 *  fallback: it is never stored and never put in the Name input, which stays
 *  empty until the user names it. */
function liveName(name: string, job: Job): string {
  return displayName({ ...job, about: { name: name.trim() } });
}

/** The path of the wizard without its query: what its own step links share. */
function wizardPath(isNew: boolean, datasetId: string, jobId: string): string {
  if (!isNew) return `/workspace/${encodeURIComponent(jobId)}`;
  const basis = parseBasisRef(datasetId);
  return basis.kind === "code" ? newCodeWizardPath(basis.name, basis.version) : newWizardPath(datasetId);
}

/** The address of a section of a new draft (the page's top for null), by the ref of its basis. */
function newHrefFor(ref: string, step: Anchor | null): string {
  const basis = parseBasisRef(ref);
  return basis.kind === "snapshot" ? newStepHref(ref, step) : newCodeStepHref(basis.name, basis.version, step);
}

/** Why a stored draft's Save button is off, for its tooltip, by what the save
 *  status says. */
function whyNotSaveable(kind: SaveState["kind"]): string | undefined {
  switch (kind) {
    case "saved":
      return "No changes to save";
    case "refused":
      return "Fix the settings that can't be saved first";
    case "session-expired":
      return "Sign in again to save";
    case "conflict":
    case "gone":
      return "This draft can't be saved any more";
    case "suspended":
      return "Finish or close what is open first";
    default:
      return undefined;
  }
}

/** The section the address bar names right now, or null for the top. */
function anchorFromLocation(): Anchor | null {
  return parseAnchor(new URLSearchParams(window.location.search).get("step"));
}

/** Where a field is edited, by the tab that has it: the model inputs are on the Changes tab, everything
 *  else on Settings (the name and the cores are in the Run panel and Compute). */
const tabOfField = (field: DraftField | undefined): DraftTab => (field === "modelInput" ? "changes" : "settings");

/**
 * A draft, edited in place: the settings page behind `/workspace/<id>` (ADR
 * 0053, which replaced the step-by-step wizard of ADR 0028). It owns the local copy of the draft, which tab
 * and section are showing, the checks and the saving (`useDraftSaver`), and hands them to the page
 * (`DraftSettingsPage`) and its hero (`DraftHero`).
 * Nothing is saved by itself: the Save draft button (or Ctrl/Cmd+S), Submit and
 * the leave dialog are the only things that send, and leaving with unsaved
 * changes asks first (`useLeaveGuard`).
 *
 * - **Starting point.** The job the server rendered, or the copy of it this tab
 *   last saw saved when that is newer (Next can restore a page from its
 *   back/forward cache with props that predate it). When the server sends a
 *   different job later (after Reload), or the tab comes back into view with
 *   nothing unsaved and the server's copy has moved on, the wizard starts over
 *   from it.
 * - **Sections.** One page holds every section (the tree's groups, then Compute) and the Run panel. `?step=`
 *   (a tree group, or `review` for Compute) is an anchor: opening the address scrolls to that section, and
 *   the list of sections, an Edit or Fix link (`goTo`, which also focuses the field) and the browser's
 *   back/forward do the same with `history.pushState`, so there is no server round trip. Nothing blocks
 *   a section: what stands in the way of a submit is flagged in the list and listed in the Run panel. An
 *   address that still says a retired step (`?step=period|data|model|output|run|reproduce`) is rewritten
 *   (`parseAnchor`).
 *
 * `mode` `new` is a snapshot draft nobody has saved: `job` is the draft the server
 * would create (it has no id), everything stays in the browser, and "Save as
 * draft" (or Submit) creates the stored draft.
 */
export function DraftWizard({
  job,
  ctx,
  blockedReason,
  initialStep,
  mode = SAVED,
}: {
  /** The draft as the server page read it. */
  job: Job;
  ctx: DraftContext;
  /** Why this user cannot submit (ADR 0024), or null. */
  blockedReason: string | null;
  /** The section the address named, or null for the top of the page. */
  initialStep: Anchor | null;
  mode?: WizardMode;
}) {
  const [seen, setSeen] = useState(job);
  const [start, setStart] = useState(() => ({ job: newerJob(job), step: initialStep, epoch: 0 }));
  // The server page rendered again with another copy (Reload, a refresh); its
  // `initialStep` is the address bar's as of then.
  if (job !== seen) {
    setSeen(job);
    if (job.updated_at !== seen.updated_at) setStart((s) => ({ job, step: initialStep, epoch: s.epoch + 1 }));
  }
  // Back in view with the server's copy moved on: start over from it, on the
  // step the address bar shows now.
  const reload = useCallback((fresh: Job) => {
    writeDraftCache(fresh);
    setStart((s) => ({ job: fresh, step: anchorFromLocation(), epoch: s.epoch + 1 }));
  }, []);

  if (mode.kind === "new") {
    // The preview is the baseline for good: no cache, no reload.
    return (
      <WizardBody
        key={mode.datasetId}
        initialJob={job}
        mode={mode}
        ctx={ctx}
        blockedReason={blockedReason}
        initialStep={initialStep}
        onReload={reload}
      />
    );
  }

  return (
    <WizardBody
      key={start.epoch}
      initialJob={start.job}
      mode={mode}
      ctx={ctx}
      blockedReason={blockedReason}
      initialStep={start.step}
      onReload={reload}
    />
  );
}

function WizardBody({
  initialJob,
  mode,
  ctx,
  blockedReason,
  initialStep,
  onReload,
}: {
  initialJob: Job;
  mode: WizardMode;
  ctx: DraftContext;
  blockedReason: string | null;
  initialStep: Anchor | null;
  onReload: (job: Job) => void;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const newDatasetId = mode.kind === "new" ? mode.datasetId : null;
  const isNew = newDatasetId !== null;
  // A draft that starts from a WBM code version (ADR 0050): the checks say what is still missing, and
  // there is nothing of a snapshot to read.
  const code = ctx.code ?? null;
  const isCode = code !== null;
  // A new snapshot draft has no job id (the preview's is meaningless): its sections
  // are addressed by its basis.
  const jobId = isNew ? "" : initialJob.id;
  // What stands where a snapshot id is taken: the snapshot's id, or the ref of a code basis.
  const datasetId = newDatasetId ?? basisRef(basisOf(initialJob));
  const hrefFor = useCallback(
    (target: Anchor | null) => (newDatasetId !== null ? newHrefFor(newDatasetId, target) : stepHref(jobId, target)),
    [newDatasetId, jobId]
  );

  const [local, setLocal] = useState<DraftLocal>(() => fromJob(initialJob));
  const [submitting, setSubmitting] = useState(false);
  const [lastSubmitError, setLastSubmitError] = useState<SubmitError | null>(
    initialJob.last_submit_error ?? null
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteExpired, setDeleteExpired] = useState(false);
  const deleted = useRef(false);
  // The address of the job's page once a submit went through; the card offers a
  // link to it when the page did not follow.
  const [pageStuck, setPageStuck] = useState<string | null>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (openTimer.current !== null) clearTimeout(openTimer.current);
    };
  }, []);

  // Nothing is saved by itself, in either mode: `saver.flush()` is the one thing that
  // sends, from a button. A new snapshot draft is not stored, so the hook is off for it.
  const saver = useDraftSaver({ jobId, initialSaved: initialJob, local, ctx, disabled: isNew });
  const { flush, suspend, resume } = saver;
  // The model inputs the run reads (ADR 0046): the snapshot's, the ones a chosen dataset adds and an
  // input swapped for another of its category. `local.modelInputIds` is the wizard's preview of the
  // server's list (null: the snapshot's own); the checks, the published answer and the parameter tree
  // are asked about it before anything is saved.
  const baseInputIds = useMemo(() => ctx.dataset?.uses.modelInputs.map((m) => m.id) ?? [], [ctx.dataset]);
  const inputCatalogue = useInputCatalogue(true);
  const catalogueCategory = useMemo(
    () => (id: string) => inputCatalogue.find((i) => i.id === id)?.category ?? "",
    [inputCatalogue]
  );
  // The tree's datasets are "linked" or not by the run's inputs: only a swap changes which, so the
  // tree is asked again for a swap and not for each dataset a choice adds.
  const treeInputIds = useMemo(() => {
    if (!local.modelInputIds) return null;
    const stands = standingReplacements(baseInputIds, local.modelInputIds, catalogueCategory);
    return stands.size === 0 ? null : baseInputIds.map((b) => stands.get(b) ?? b);
  }, [local.modelInputIds, baseInputIds, catalogueCategory]);
  // The snapshot's parameter tree: the sections render it, and
  // the Changes tab names the changed parameters with it. Nothing else waits for it.
  const { state: modelParameters, retry: retryModelParameters } = useModelParameters(datasetId, treeInputIds);
  const tree = modelParameters.status === "ready" ? modelParameters.tree : null;
  // New parameters for the draft, and the list of model inputs that follows them.
  const withParameters = useCallback(
    (l: DraftLocal, parameters: DraftLocal["parameters"], own: string[] | null = l.modelInputIds): DraftLocal => {
      const known = knownInputs(tree, inputCatalogue);
      const list = effectiveList(baseInputIds, own, tree, parameters.custom_params, parameters.forks, categoryOfInputs(known));
      return { ...l, parameters, modelInputIds: storedList(baseInputIds, list) };
    },
    [tree, inputCatalogue, baseInputIds]
  );

  // ── The section and the tab ───────────────────────────────────────────────
  // `target` is the section the page was last asked to scroll to (`tick` makes a second request for the same
  // section count). The server's reading first. Afterwards the URL is the truth: our own pushes set the
  // target directly (Next's router follows a native pushState, so `useSearchParams` catches up with
  // them), and anything else that moves the URL, the browser's back/forward included, comes through
  // `useSearchParams`. Back/forward is also heard directly, so the page does not wait for Next.
  const [tab, setTab] = useState<DraftTab>("settings");
  // The page's search (ADR 0056): opened by the band's button and by Cmd/Ctrl+K.
  const [searchOpen, setSearchOpen] = useState(false);
  const [target, setTarget] = useState<{ step: Anchor | null; tick: number }>({ step: initialStep, tick: 0 });
  const urlStep = parseAnchor(searchParams.get("step"));
  const [seenUrlStep, setSeenUrlStep] = useState(urlStep);
  if (urlStep !== seenUrlStep) {
    setSeenUrlStep(urlStep);
    if (urlStep !== target.step) {
      setTab("settings");
      setTarget((t) => ({ step: urlStep, tick: t.tick + 1 }));
    }
  }
  const ownPath = wizardPath(isNew, datasetId, jobId);
  useEffect(() => {
    const onPopState = () => {
      // A move out of the wizard is not a move to a section.
      if (window.location.pathname === ownPath) {
        setTab("settings");
        setTarget((t) => ({ step: anchorFromLocation(), tick: t.tick + 1 }));
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [ownPath]);
  const [active, chooseSection] = useActiveSection(sectionOfStep(initialStep ?? DRAFT_STEPS[0]), tab === "settings");

  // The snapshot's published results for what is on screen (saved or not: the question is the
  // parameters). A code basis has no published answer: nothing was published for what it starts from.
  const { state: publishedState, refresh: refreshAnswer } = usePublishedAnswer({
    datasetId,
    parameters: local.parameters,
    modelInputIds: local.modelInputIds,
    enabled: !isCode,
  });

  // What the rules of the parameter tree say about the draft on screen (a dataset that ends
  // before the run does, an output that needs a block): for the Run panel, and kept for
  // the same parameters so Where and when can show a date error beside its input.
  // A value typed into a number or a text field waits for a pause before the checks are asked; a choice (a dataset, a
  // method, a switch, what a drawer applies) asks at once.
  const isTyped = useMemo(() => {
    const index = tree ? indexByPath(tree) : null;
    const rowPaths = new Set(
      Object.values(STEP_ROWS).flatMap((specs) =>
        specs.flatMap((spec) =>
          spec.kind === "dataset" || spec.kind === "choice" ? [spec.path] : spec.kind === "fields" ? [...spec.paths] : []
        )
      )
    );
    return (path: string): boolean => {
      const node = index?.get(path);
      if (!node || node.kind !== "field" || rowPaths.has(path) || hasCandidates(node)) return false;
      return node.type === "number" || node.type === "int" || node.type === "string";
    };
  }, [tree]);
  const checks = useDraftChecks({
    isTyped,
    datasetId,
    parameters: local.parameters,
    modelInputIds: local.modelInputIds,
    // A figure the cores field refuses is not sent: the backend would answer 422 and the checks, the
    // estimate and the storage figure would all go with it, for a typo the field already names.
    cores: validateSlurmConfig(local.slurm).cores ? null : local.slurm.cores,
    enabled: true,
    code: isCode,
  });

  // Whether Anvil's spool cache holds the draft's days (ADR 0049): asked once the checks have an
  // estimate, so the page never waits for it and Submit is never held by it.
  const spool = useSpoolCheck({
    datasetId,
    parameters: local.parameters,
    modelInputIds: local.modelInputIds,
    // The cache holds days of snapshot runs: a code basis has no spool to ask about yet.
    enabled: !isCode && checks.status === "ready" && !!checks.compute,
  });

  // The field an Edit link or a "fix <field>" link asked to focus, until the
  // effect below has done it.
  const focusRequest = useRef<DraftField | null>(null);
  const goTo = useCallback(
    (wanted: Anchor, field?: DraftField) => {
      const url = hrefFor(wanted);
      // A native pushState adds an entry even for the URL we are on.
      if (url !== window.location.pathname + window.location.search) {
        window.history.pushState(null, "", url);
      }
      focusRequest.current = field ?? null;
      // The navigation's highlight follows, as when its own link is clicked.
      chooseSection(sectionOfStep(wanted));
      setTab(tabOfField(field));
      setTarget((t) => ({ step: wanted, tick: t.tick + 1 }));
    },
    [hrefFor, chooseSection]
  );
  const selectSection = useCallback(
    (step: Anchor, section: (typeof SETTINGS_SECTIONS)[number]["id"]) => {
      chooseSection(section);
      goTo(step);
    },
    [chooseSection, goTo]
  );

  // A section or a field was asked for: once its tab has rendered, scroll to the section and focus
  // its heading, or the field (the heading when the section has no such control). Not for the page opening
  // (below). Once per request.
  useEffect(() => {
    if (target.tick === 0) return;
    const field = focusRequest.current;
    focusRequest.current = null;
    if (field !== null) focusDraftField(field, target.step ?? "review");
    else if (target.step !== null) scrollToStep(target.step);
  }, [target]);

  // The page opens at the section its address names (the model's parameters are drawn when they have
  // loaded, which moves everything under them: so once more then). Nothing moves once the person scrolls or
  // types, and focus stays where it is.
  const interacted = useRef(false);
  useEffect(() => {
    const stop = () => {
      interacted.current = true;
    };
    const events = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
    for (const event of events) window.addEventListener(event, stop, { passive: true });
    if (initialStep !== null) scrollToStep(initialStep, { focus: false });
    return () => {
      for (const event of events) window.removeEventListener(event, stop);
    };
  }, [initialStep]);
  const treeReady = modelParameters.status === "ready";
  useEffect(() => {
    if (treeReady && initialStep !== null && !interacted.current) scrollToStep(initialStep, { focus: false });
  }, [treeReady, initialStep]);

  // A retired step name opens the page; say so in the address bar.
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("step");
    if (!isLegacyStep(raw)) return;
    window.history.replaceState(null, "", hrefFor(parseAnchor(raw)));
  }, [hrefFor]);

  // ── Back in view ──────────────────────────────────────────────────────────
  // Another tab or a submit elsewhere may have moved the draft on while this
  // one was away. Only when nothing here is unsaved, so nothing is lost.
  const clean = saver.state.kind === "saved";
  const latest = useRef({ clean, savedAt: saver.saved.updated_at });
  useEffect(() => {
    latest.current = { clean, savedAt: saver.saved.updated_at };
  });
  // Set when a look at the server finds the record is no longer a draft while edits here are unsaved:
  // the page is not swapped under them; the banner says they cannot be saved and offers the job page.
  const [submittedElsewhere, setSubmittedElsewhere] = useState(false);
  useEffect(() => {
    // Nothing is stored for a new snapshot draft: there is nothing to go stale.
    if (isNew) return;
    const onBack = async () => {
      if (document.visibilityState !== "visible") return;
      const result = await fetchJob(jobId).catch(() => null);
      if (!result || !result.ok) return;
      if (result.data.status !== "DRAFT") {
        // Submitted elsewhere. Nothing unsaved: show the job page. Otherwise keep what was typed in view
        // and say it cannot be saved.
        if (latest.current.clean) router.refresh();
        else setSubmittedElsewhere(true);
        return;
      }
      // Edited while it was out: the next save settles it.
      if (!latest.current.clean) return;
      if (result.data.updated_at !== latest.current.savedAt) onReload(result.data);
    };
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("focus", onBack);
    return () => {
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("focus", onBack);
    };
  }, [isNew, jobId, router, onReload]);

  // ── What is wrong with the draft ──────────────────────────────────────────
  // Where the model parameters the server refused are edited: by the first key it named.
  const refusedKeys = isNew ? NO_KEYS : saver.customErrors;
  const stepOfCustom = useMemo(() => customAnchor(Object.keys(refusedKeys), tree), [refusedKeys, tree]);
  // `saving` is left out: Submit saves first, so a pause in the middle of a
  // save is not something to fix, and it must not flash a warning on every key.
  const problems = useMemo(
    () =>
      submitProblems(
        local,
        ctx,
        blockedReason,
        { withheld: isNew ? NO_FIELDS : saver.withheld, saving: false },
        checks.status === "ready" ? (checks.compute ?? null) : null,
        checks.status === "ready" ? (checks.storage ?? null) : null
      ).map((problem) =>
        // A model parameter the server refused: the step of the key it refused (a spin-up key is on
        // Region and period, a dataset in Climate), else Land surface and soil.
        problem.field === "custom" ? { ...problem, step: stepOfCustom } : problem
      ),
    [local, ctx, blockedReason, isNew, saver.withheld, checks, stepOfCustom]
  );
  // The errors among the checks stop a submit like the problems above do, and are listed with
  // them; the steps' strip is about what the client knows, so they stay out of it.
  const submitBlockers = useMemo(() => {
    const findings = checks.status === "ready" ? checks.errors : [];
    // The checklist's "choose the run's dates" says what the date fields' own problems say.
    const kept = isCode && problems.some((p) => p.field === "start" || p.field === "end")
      ? findings.filter((f) => f.rule !== PERIOD_REQUIRED)
      : findings;
    return withoutRepeats(problems, checkProblems(kept, changedPaths(local.parameters), tree));
  }, [problems, checks, local.parameters, tree, isCode]);
  // The list of sections flags the steps that hold something wrong. It is about what the client knows; a
  // code-basis draft is checked as it is edited, so there it follows what a submit would refuse (a
  // snapshot's init is complete, a code basis's is not).
  const flagged = isCode ? submitBlockers : problems;
  const problemSteps = useMemo(() => [...new Set(flagged.map((p) => p.step))], [flagged]);
  // What the code basis's checklist says is missing is under the empty rows, with what the server refused.
  const rowErrors = useMemo(
    () =>
      isCode && checks.status === "ready"
        ? { ...missingByPath(checks.errors), ...saver.customErrors }
        : isNew
          ? undefined
          : saver.customErrors,
    [isCode, isNew, checks, saver.customErrors]
  );
  // The server's message for the whole set of parameters goes to the step of the first key it refused.
  const wholeSetError = (of: Anchor) => (!isNew && of === stepOfCustom ? (saver.serverErrors.custom ?? null) : null);

  const recommended = recommendedComputeFor(ctx.dataset);
  const source = draftSource(isCode ? initialJob : { dataset_id: datasetId, dataset_title: initialJob.dataset_title });
  const name = isNew ? local.name.trim() || "New snapshot" : liveName(local.name, saver.saved);
  // The tab follows the saved name (the page's metadata was made at load), by the same rule as the header.
  const savedName = displayName(saver.saved);
  useEffect(() => {
    if (!isNew) document.title = `${savedName} | OpenGHM`;
  }, [isNew, savedName]);
  const figures = useMemo(() => runFigures(local, ctx, recommended, checks, spool), [local, ctx, recommended, checks, spool]);
  const changes = useMemo(() => draftChanges(ctx, local.parameters, tree, local.modelInputIds), [ctx, local.parameters, tree, local.modelInputIds]);
  const badges = useMemo(
    () =>
      sectionBadges({
        tree,
        custom: local.parameters.custom_params,
        errors: checks.status === "ready" ? checks.errors : [],
        isCode,
        cores: figures.cores,
        problemSteps,
        periodChanged: changes.run.some((r) => r.field === "start"),
        variables: allOutputNames(
          local.parameters.variables,
          monthlyNames(monthlyField(tree), local.parameters.custom_params)
        ),
      }),
    [tree, local.parameters.custom_params, local.parameters.variables, checks, isCode, figures.cores, problemSteps, changes.run]
  );

  // ── Saving, and leaving ───────────────────────────────────────────────────
  // Saving is always a button: nothing is sent by itself. A new snapshot draft is
  // created by `newDraft` (inert for a stored draft); a stored one is saved by
  // `saver.flush()`. Once a save created the new draft, `saved` is what the
  // server holds, and "unsaved" is measured against that.
  const newDraft = useSaveNewDraft({ datasetId, ctx });
  const baseline = newDraft.saved ?? initialJob;
  const dirty = isNew && isDirty(local, baseline, ctx);
  // Set once a save or a submit went through and the page is on its way to the
  // draft: from then on nothing is asked about leaving, and nothing is saved twice.
  const [departing, setDeparting] = useState(false);
  // Unsaved work is what leaving would lose: a new snapshot draft that differs from
  // what the server would create, a stored draft with a difference waiting or a
  // withheld field. The wizard's own step links are not leaving. A stored
  // draft's saver already asks the browser; a new snapshot draft's guard does.
  const guard = useLeaveGuard({
    active: (isNew ? dirty : saver.unsaved) && !departing,
    ownPath,
    beforeUnload: isNew,
  });
  // The reason the last submit gave, for the toast of one that did not go through.
  const submitFailure = useRef<ActionFailure | null>(null);

  /** Where a held-back move goes once it is allowed: a link is pushed, the
   *  browser's Back or Forward is traversed to. */
  const follow = (go: LeaveTarget) => guard.proceed(go, (href) => router.push(href));

  /** Save the new snapshot draft and go on: to its own page (`go` null,
   *  on the section showing) or to `go`. A draft that came out without some of the
   *  settings is still the draft: it opens, and a toast says what is missing.
   *  False when nothing was created, and the page then says why. */
  const saveAndGo = async (go: LeaveTarget | null): Promise<boolean> => {
    const result = await newDraft.save(local);
    if (result === null || !result.ok) return false;
    writeDraftCache(result.job);
    if (result.notSaved.length > 0) toast.error(describeNotSaved(result.notSaved, result.customKeys, (key) => labelOfKey(tree, key)));
    else toast.success("Snapshot draft saved");
    setDeparting(true);
    guard.stay();
    if (go === null) router.replace(stepHref(result.job.id, target.step));
    else follow(go);
    return true;
  };
  const discardAndGo = (go: LeaveTarget) => {
    setDeparting(true);
    guard.stay();
    follow(go);
  };

  /** Save the stored draft now: the Save draft button, Ctrl/Cmd+S, the leave
   *  dialog. True when the server holds everything on screen. A save that did
   *  not go through shows in the status (and Retry); one that left settings out
   *  says which. */
  const storing = useRef(false);
  const saveStored = async (): Promise<boolean> => {
    // One at a time: a second press before the first has answered is the first.
    if (storing.current) return false;
    storing.current = true;
    saver.signedInAgain();
    let result: FlushResult;
    try {
      result = await flush();
    } finally {
      storing.current = false;
    }
    if (!result.ok) return false;
    if (result.withheld.length > 0) {
      toast.error(describeWithheld(result.withheld, result.customKeys, (key) => labelOfKey(tree, key)));
      return false;
    }
    toast.success("Snapshot draft saved");
    return true;
  };
  const saveStoredAndGo = async (go: LeaveTarget) => {
    if (!(await saveStored())) {
      guard.stay();
      return;
    }
    setDeparting(true);
    guard.stay();
    follow(go);
  };

  const saving = isNew ? newDraft.saving : saver.state.kind === "saving";
  // The stored draft's button is on only when a save has something to do or to
  // try again; otherwise it says why not.
  const savedKind = saver.state.kind;
  // An expired sign-in can be renewed in another tab (the banner opens one), so Save is tried again, not shut.
  const storedCanSave = savedKind === "unsaved" || savedKind === "failed" || savedKind === "session-expired";
  const saveDisabled = isNew ? departing || submitting : !storedCanSave || submitting;
  const saveReason = isNew ? undefined : whyNotSaveable(savedKind);
  const saveLabel = isNew ? "Save as draft" : "Save draft";
  const newStatus = newDraft.saving ? "saving" : newDraft.saved && !dirty ? "saved" : "unsaved";
  const storedStatus = (tone: "on-dark" | "on-light") => (
    <SaveStatus
      tone={tone}
      state={state}
      onRetry={saver.retry}
      onGoToField={(field) => goTo(field === "custom" ? stepOfCustom : FIELD_STEP[field], field)}
    />
  );
  const saveNow = () => {
    if (saving) return;
    if (saveDisabled) {
      // the shortcut gives the reason the disabled button gives, and for a setting that cannot be saved, which one
      if (!isNew && state.kind === "refused") toast.error(`${saveReason}: ${state.message}`);
      else if (saveReason && savedKind !== "saved") toast.error(saveReason);
      return;
    }
    if (isNew) void saveAndGo(null);
    else void saveStored();
  };
  // Ctrl/Cmd+S is the Save button, and the browser's own "save page" is not
  // wanted here whether or not there is anything to save.
  const saveNowRef = useRef(saveNow);
  useEffect(() => {
    saveNowRef.current = saveNow;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      saveNowRef.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // Submit from Review: the first press creates the draft (once: a retry after a
  // failed submit finds it), and what the confirmation shows is what it holds.
  const newFlush = async (): Promise<FlushResult> => {
    const result = await newDraft.ensureSaved(local);
    if (!result.ok) return { ok: false };
    if (result.patchError !== null) {
      toast.error(`The snapshot draft was created, but its settings could not be saved: ${result.patchError}`);
      return { ok: false };
    }
    return { ok: true, job: result.job, withheld: result.notSaved, customKeys: result.customKeys };
  };
  const newSubmit = async (opts?: { rerun?: boolean }): Promise<ActionResult<Job>> => {
    submitFailure.current = null;
    const id = newDraft.created()?.id;
    if (!id) return { ok: false, reason: "error", message: "The snapshot draft was not created." };
    const result = opts ? await submitDraft(id, opts) : await submitDraft(id);
    if (!result.ok) {
      submitFailure.current = result;
      if (isAnsweredRefusal(result)) refreshAnswer();
    }
    return result;
  };
  // A stored draft's submit. Refused as answered means the Review step did not
  // know (the check was out of date or had failed): ask again, and the answer
  // card replaces the submit card.
  const storedSubmit = async (id: string, opts?: { rerun?: boolean }): Promise<ActionResult<Job>> => {
    const result = opts ? await submitDraft(id, opts) : await submitDraft(id);
    if (!result.ok && isAnsweredRefusal(result)) refreshAnswer();
    return result;
  };
  // The draft exists, so a failed submit goes on to it: it shows the reason the
  // server stored, and the person continues there.
  const onNewSubmitFailed = () => {
    const created = newDraft.created();
    if (!created) return;
    const failure = submitFailure.current;
    const why =
      failure === null
        ? null
        : failure.reason === "error"
          ? describeSubmitFailure(failure)
          : failure.reason === "session_expired"
            ? "Your session has expired."
            : "The snapshot draft no longer exists.";
    toast.error(`Your snapshot draft was saved, but it was not submitted.${why ? ` ${why}` : ""}`);
    setDeparting(true);
    router.replace(stepHref(created.id, "review"));
  };

  // ── Submit and delete ─────────────────────────────────────────────────────
  const onSubmitted = (submitted: Job) => {
    const url = `/workspace/${encodeURIComponent(submitted.id)}`;
    setDeparting(true);
    setLastSubmitError(null);
    router.replace(url);
    router.refresh();

    // Next should now swap this page for the job's. If this wizard is still on
    // screen a moment later it did not (a real browser did this once):
    // ask the server, and when the job has left DRAFT load its page the hard
    // way, which always shows what the server holds. When it cannot be
    // confirmed, say so and link to the page.
    if (openTimer.current !== null) clearTimeout(openTimer.current);
    const check = async (retriesLeft: number) => {
      openTimer.current = null;
      const result = await fetchJob(submitted.id).catch(() => null);
      if (!mounted.current) return;
      if (result?.ok && result.data.status !== "DRAFT") {
        // A full load on purpose: the router already failed to move us.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign(url);
        return;
      }
      if (retriesLeft > 0) openTimer.current = setTimeout(() => void check(retriesLeft - 1), OPEN_RETRY_MS);
      else setPageStuck(url);
    };
    openTimer.current = setTimeout(() => void check(OPEN_RETRIES), OPEN_FALLBACK_MS);
  };
  // For a submit whose answer was lost: the job, if it is no longer a draft.
  const checkSubmitted = async (id: string): Promise<Job | null> => {
    const result = await fetchJob(id).catch(() => null);
    return result?.ok && result.data.status !== "DRAFT" ? result.data : null;
  };
  const onSubmitFailed = () => {
    // Still a draft, and saving was suspended for the submit.
    resume();
    void fetchJob(jobId)
      .then((result) => {
        if (!result.ok) return;
        if (result.data.status !== "DRAFT") router.refresh();
        else setLastSubmitError(result.data.last_submit_error ?? null);
      })
      .catch(() => {});
  };

  const state = saver.state;

  /** The submit card, or, for results that are already published, the same
   *  card as a rerun: the same save, confirm and submit, asking the backend to
   *  run it anyway. */
  const submitCard = (rerun: boolean) =>
    isNew ? (
      // Nothing is stored yet: Submit creates the draft first, once.
      <DraftSubmitCard
        jobId=""
        problems={submitBlockers}
        onFix={goTo}
        lastSubmitError={null}
        recommended={recommended}
        estimate={checks.status === "ready" ? checks.compute : null}
        storage={checks.status === "ready" ? (checks.storage ?? null) : null}
        spool={spool}
        snapshotOutput={snapshotOutput(ctx.dataset)}
        modelParameters={modelParameters}
        flush={newFlush}
        suspend={noop}
        submit={() => newSubmit(rerun ? { rerun: true } : undefined)}
        onSubmitted={onSubmitted}
        onSubmitFailed={onNewSubmitFailed}
        onSubmittingChange={setSubmitting}
        checkSubmitted={() => checkSubmitted(newDraft.created()?.id ?? "")}
        openJobHref={pageStuck}
        rerun={rerun}
        unchanged={changes.count === 0}
        snapshotHref={source.href}
        panel
      />
    ) : (
      <DraftSubmitCard
        jobId={jobId}
        problems={submitBlockers}
        onFix={goTo}
        lastSubmitError={lastSubmitError}
        recommended={recommended}
        estimate={checks.status === "ready" ? checks.compute : null}
        storage={checks.status === "ready" ? (checks.storage ?? null) : null}
        spool={spool}
        snapshotOutput={snapshotOutput(ctx.dataset)}
        modelParameters={modelParameters}
        flush={flush}
        suspend={suspend}
        submit={(id) => storedSubmit(id, rerun ? { rerun: true } : undefined)}
        onSubmitted={onSubmitted}
        onSubmitFailed={onSubmitFailed}
        onSubmittingChange={setSubmitting}
        checkSubmitted={checkSubmitted}
        openJobHref={pageStuck}
        rerun={rerun}
        unchanged={changes.count === 0}
        snapshotHref={source.href}
        panel
      />
    );

  const saveButton = (variant: "outline" | "on-dark") => (
    <SaveDraftButton
      variant={variant}
      saving={saving}
      disabled={saveDisabled}
      reason={saveReason}
      label={saveLabel}
      onClick={saveNow}
    />
  );

  return (
    <WizardHelpProvider
      step={helpStepOfSection(active)}
      facts={{ climatologyAvailable: ctx.dataset?.climatologyAvailable === true }}
    >
      <DraftHero
        name={name}
        isNew={isNew}
        source={source}
        wbmVersion={ctx.dataset?.uses.modelCode.version ?? ctx.code?.version ?? null}
        tab={tab}
        changes={changes.count}
        onTabChange={setTab}
        rawName={local.name}
        onRename={(value) => setLocal((l) => ({ ...l, name: clampName(value) }))}
        rawDescription={local.description}
        onDescriptionChange={(value) => setLocal((l) => ({ ...l, description: value }))}
        nameError={isNew ? null : (saver.serverErrors.name ?? null)}
        descriptionError={isNew ? null : (saver.serverErrors.description ?? null)}
        onSearch={() => setSearchOpen(true)}
        banners={
          <>
            {newDraft.error?.reason === "session_expired" && <SessionExpiredBanner className="w-full sm:max-w-md" />}
            {newDraft.error?.reason === "error" && (
              <ActionError>Couldn&apos;t save the snapshot draft: {newDraft.error.message}</ActionError>
            )}
            {deleteExpired && <SessionExpiredBanner className="w-full sm:max-w-md" />}
            {deleteError && <ActionError>{deleteError}</ActionError>}
          </>
        }
        actions={
          isNew ? (
            <>
              <Button
                asChild
                variant="on-dark"
                className="min-h-10 rounded-xl bg-transparent px-4 text-[14px] font-semibold hover:bg-white/10"
              >
                <Link href="/workspace">Cancel</Link>
              </Button>
              {saveButton("on-dark")}
            </>
          ) : (
            <>
              {saveButton("on-dark")}
              <JobDeleteButton
                jobId={jobId}
                isDraft
                workDir={null}
                remoteJobDir={null}
                files={null}
                onOpen={() => {
                  setDeleteError(null);
                  setDeleteExpired(false);
                }}
                onOpenChange={(open) => {
                  // Nothing is saved behind a Delete that may go through. A
                  // dialog that closes without deleting gives saving back.
                  if (open) suspend();
                  else if (!deleted.current) resume();
                }}
                onDeleted={() => {
                  deleted.current = true;
                  suspend();
                  // In place of the editor, and with the pages the browser kept dropped: Back must not show it again.
                  router.replace("/workspace");
                  router.refresh();
                }}
                onError={setDeleteError}
                onSessionExpired={() => setDeleteExpired(true)}
              />
            </>
          )
        }
      />

      <PageBody overlap={false} className="flex-1">
        {state.kind === "session-expired" && <SessionExpiredBanner className="mb-5 shadow-card" newTab />}
        {(state.kind === "conflict" || submittedElsewhere) && (
          <div
            role="alert"
            className="mb-5 flex flex-col gap-3 rounded-2xl border border-warning/30 bg-card p-4 text-sm text-warning shadow-card sm:flex-row sm:items-center sm:justify-between"
          >
            <p className="flex items-start gap-2 font-medium">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                <span className="block">This snapshot draft was submitted or changed elsewhere</span>
                {!clean && (
                  <span className="block font-normal">
                    Your unsaved changes could not be saved because it is no longer a draft.
                  </span>
                )}
              </span>
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => router.refresh()}
              className="min-h-10 shrink-0 border-warning/30 bg-background text-warning hover:bg-warning/10 sm:min-h-8"
            >
              {submittedElsewhere ? "Open the job" : "Reload"}
            </Button>
          </div>
        )}
        {state.kind === "gone" && (
          <div
            role="alert"
            className="mb-5 flex flex-col gap-3 rounded-2xl border border-warning/30 bg-card p-4 text-sm text-warning shadow-card sm:flex-row sm:items-center sm:justify-between"
          >
            <p className="flex items-start gap-2 font-medium">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              This snapshot draft was deleted
            </p>
            <Button
              asChild
              size="sm"
              variant="outline"
              className="min-h-10 shrink-0 border-warning/30 bg-background text-warning hover:bg-warning/10 sm:min-h-8"
            >
              <Link href="/workspace">Go to Snapshot drafts</Link>
            </Button>
          </div>
        )}

        <DraftSettingsPage
          tab={tab}
          active={active}
          badges={badges}
          hrefFor={hrefFor}
          onSelectSection={selectSection}
          onEditStep={goTo}
          ctx={ctx}
          datasetId={datasetId}
          local={local}
          modelParameters={modelParameters}
          onRetryModelParameters={retryModelParameters}
          inputCatalogue={inputCatalogue}
          serverErrors={isNew ? NO_ERRORS : saver.serverErrors}
          startRefusal={isNew ? null : saver.startRefusal}
          rowErrors={rowErrors}
          wholeSetError={wholeSetError}
          checks={checks}
          spool={spool}
          publishedAnswer={publishedState}
          changes={changes}
          figures={figures}
          blockers={submitBlockers.length}
          recommended={recommended}
          disabled={submitting}
          onParametersChange={(parameters) => setLocal((l) => withParameters(l, parameters))}
          onSwapModelInput={(parameters, list) =>
            setLocal((l) => withParameters(l, parameters, storedList(baseInputIds, list)))
          }
          onSlurmChange={(slurm) => setLocal((l) => ({ ...l, slurm }))}
          onShowChanges={() => setTab("changes")}
          onTabChange={setTab}
          searchOpen={searchOpen}
          onSearchOpenChange={setSearchOpen}
          submitCard={submitCard(publishedState.status === "answered")}
          testCard={
            <DraftTestRun
              jobId={jobId}
              initial={initialJob.test_run ?? null}
              savedAt={saver.state.kind === "saved" ? saver.state.at : null}
              blocked={submitBlockers.length > 0}
              unsaved={isNew}
              flush={flush}
              start={startTestRun}
              cancel={cancelTestRun}
              poll={fetchJob}
              readLog={fetchTestRunLog}
            />
          }
          saveButton={saveButton("outline")}
          saveStatus={isNew ? <NewDraftStatus tone="on-light" state={newStatus} /> : storedStatus("on-light")}
        />
      </PageBody>

      <LeaveDraftDialog
        stored={!isNew}
        open={guard.target !== null}
        saving={saving}
        onSave={() => {
          const target = guard.target;
          if (target === null) return;
          if (isNew) {
            void saveAndGo(target).then((saved) => {
              if (!saved) guard.stay();
            });
          } else void saveStoredAndGo(target);
        }}
        onDiscard={() => {
          if (guard.target !== null) discardAndGo(guard.target);
        }}
        onKeep={guard.stay}
      />
    </WizardHelpProvider>
  );
}
