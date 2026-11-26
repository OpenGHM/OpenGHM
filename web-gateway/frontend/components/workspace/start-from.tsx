"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CodeStartCard } from "@/components/workspace/code-start-card";
import { STEP_TITLE, StepHeaderCard } from "@/components/workspace/draft-step-heading";
import { SnapshotPicker } from "@/components/workspace/snapshot-picker";
import { WizardHelpButton } from "@/components/workspace/wizard-help-panel";
import { EMPTY_CATALOGUE } from "@/lib/repository/catalogue";
import type { CatalogueFilterState, CatalogueResponse, Dataset, WbmCodeResponse } from "@/lib/repository/types";
import { codeOptions } from "@/lib/workspace/code-start";
import { REPRODUCE_STEP, firstStepOf, newCodeStepHref, newStepHref } from "@/lib/workspace/draft-wizard";

/** What the server read for the picker: the URL's filters, the answer to them
 *  (`null` when it could not be read), and which model inputs exist. */
export interface PickerSeed {
  filters: CatalogueFilterState;
  data: CatalogueResponse | null;
  modelInputIds: Set<string> | null;
}

/**
 * Step 1 of the draft wizard (ADR 0028): choose a model snapshot. A grid of the
 * repository's snapshots under the repository's search and filters
 * (`SnapshotPicker`); choosing one opens Reproduce for a new snapshot draft
 * (`/workspace/new/<snapshot id>?step=reproduce`), which runs it as it is; "Change settings
 * and run" there goes on to Period & spin-up. Nothing is created or saved by
 * choosing: the snapshot draft exists only in the browser until "Save as draft" or
 * Submit. There is no other way in: copying a snapshot draft is done from its own
 * page ("Duplicate", or "Try again with these settings"), where the snapshot draft
 * is, not from here.
 *
 * Beside the search, "New snapshot from WBM code" (ADR 0050, `CodeStartCard`) starts a draft with no
 * snapshot behind it: choosing a WBM version opens the wizard at Data
 * (`/workspace/new/code/wbm/<version>`), also with nothing stored.
 */
export function StartFrom({
  usedIds,
  picker,
  code = null,
}: {
  usedIds: readonly string[];
  picker: PickerSeed;
  /** `GET /wbm-code` as the server read it; null when it could not be read. */
  code?: WbmCodeResponse | null;
}) {
  const router = useRouter();
  const used = useMemo(() => new Set(usedIds), [usedIds]);
  // Pending until the next page has rendered (it reads the snapshot's defaults
  // first), so a second click cannot start a second navigation.
  const [pending, startTransition] = useTransition();
  // The snapshot asked for last, for its card to say it is opening.
  const [attempt, setAttempt] = useState<string | null>(null);
  const options = useMemo(() => codeOptions(code), [code]);

  const startFromSnapshot = (dataset: Dataset) => {
    if (pending) return;
    setAttempt(dataset.id);
    startTransition(() => router.push(newStepHref(dataset.id, REPRODUCE_STEP)));
  };

  const startFromCode = (version: string) => {
    if (pending) return;
    setAttempt(`code:${version}`);
    startTransition(() => router.push(newCodeStepHref("wbm", version, firstStepOf(true))));
  };

  return (
    <div className="space-y-4">
      <StepHeaderCard>
        <div className="flex items-center justify-between gap-3">
          <h2 className={STEP_TITLE}>Choose where to start</h2>
          <WizardHelpButton />
        </div>
        <p className="text-sm text-muted-foreground">
          From a published model snapshot, to reproduce it as it is or change its settings first, or from a WBM
          version alone, to choose every input yourself.
        </p>
      </StepHeaderCard>

      <CodeStartCard
        options={options}
        readable={code?.readable === true}
        pendingVersion={pending && attempt?.startsWith("code:") ? attempt.slice("code:".length) : null}
        disabled={pending}
        onStart={startFromCode}
      />

      <SnapshotPicker
        initialFilters={picker.filters}
        initialData={picker.data ?? EMPTY_CATALOGUE}
        initialError={picker.data === null}
        initialModelInputIds={picker.modelInputIds}
        usedIds={used}
        onSelect={startFromSnapshot}
        pendingId={pending ? attempt : null}
        disabled={pending}
      />
    </div>
  );
}
