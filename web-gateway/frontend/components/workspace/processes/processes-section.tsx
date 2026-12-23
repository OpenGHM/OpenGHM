"use client";

import { allOutputNames, monthlyField, monthlyNames, withMonthly } from "@/lib/workspace/monthly-outputs";
import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { NaturalFlowPreset } from "@/components/workspace/model-parameters/natural-flow-preset";
import { ProcessRow } from "@/components/workspace/processes/process-row";
import {
  ProcessesDrawer,
  ADD_PROCESS_ID,
} from "@/components/workspace/processes/processes-drawer";
import type { ProcessCtx } from "@/components/workspace/processes/process-context";
import { SectionHeader } from "@/components/workspace/section-header";
import { isCodeRef } from "@/lib/jobs/basis";
import type { JobParameters } from "@/lib/jobs/types";
import {
  forksIfChanged,
  type DatasetFork,
} from "@/lib/workspace/dataset-forks";
import {
  naturalFlowModules,
  type CustomParams,
} from "@/lib/workspace/model-parameters";
import { placedFields } from "@/lib/workspace/placement";
import {
  processCounts,
  processEntries,
  type ProcessEntry,
} from "@/lib/workspace/process-list";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

/**
 * The Processes section of the settings page (ADR 0055): the processes that are on in this run, one row each, and
 * "Add a process", which opens the drawer that lists every process of the tree. A process is a module of the tree,
 * wherever the tree puts it (open-water evaporation under Climate, glaciers under Land surface, irrigation under Water
 * use, source water tracking under Outputs), or one an output variable turns on. The natural-flow baseline (switch off
 * human water use in one step, with Undo) is under the list while a human water-use process is on.
 *
 * Everything is controlled: the page owns the draft. A change is `custom_params[init key path]` as before: a process
 * switched off is `""` on its key, one switched on is the keys it needs, and a value equal to the snapshot's is not kept.
 */
export function ProcessesSection({
  state,
  datasetId,
  parameters,
  errors = {},
  error = null,
  disabled = false,
  opened,
  setOpened,
  onParametersChange,
  onChooseOutputs,
}: {
  state: ModelParametersState;
  datasetId: string;
  parameters: JobParameters;
  /** What the server, and for a code basis the checklist, said about each key, by init key path. */
  errors?: Record<string, string>;
  /** What the server said about the set of parameters as a whole, when its first key is a process's. */
  error?: string | null;
  disabled?: boolean;
  /** The processes switched on that have nothing chosen yet, kept by the page (`useOpenedProcesses`): a coefficient of
   *  one applies as soon as it is on. */
  opened: ReadonlySet<string>;
  setOpened: (path: string, on: boolean) => void;
  onParametersChange: (parameters: JobParameters) => void;
  /** Go to the output variables, where a process an output turns on is changed. */
  onChooseOutputs: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const tree = state.status === "ready" ? state.tree : null;
  const custom = parameters.custom_params;
  const forks = parameters.forks ?? null;
  // an output written monthly only turns on what a daily one does (WBM 26.10.0 adds `Output_vars_m` to `Output_vars`)
  const monthlyOf = monthlyField(tree);
  const monthly = monthlyNames(monthlyOf, custom);
  const monthlyKey = monthly.join(" ");
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `monthly` is a new array each render; its names are the key
  const written = useMemo(() => allOutputNames(parameters.variables, monthly), [parameters.variables, monthlyKey]);
  const coefficients = useMemo(
    () =>
      new Set(
        tree
          ? placedFields(tree)
              .filter((p) => p.place.kind === "coefficient")
              .map((p) => p.field.path)
          : [],
      ),
    [tree],
  );
  const entries = useMemo(
    () =>
      tree ? processEntries(tree, custom, written, opened) : [],
    [tree, custom, written, opened],
  );
  const set = (change: Partial<JobParameters>) =>
    onParametersChange({ ...parameters, ...change });

  if (state.status === "loading") {
    return (
      <div className="space-y-4">
        <SectionHeader section="processes">
          Parts of the model that are on in this run. Each brings the data it
          needs.
        </SectionHeader>
        <div
          role="status"
          aria-busy="true"
          className="space-y-3 rounded-2xl border border-border bg-card px-5 py-4"
        >
          <span className="sr-only">Loading the processes…</span>
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-10 w-full" />
        </div>
      </div>
    );
  }
  if (!tree) {
    return (
      <div className="space-y-4">
        <SectionHeader section="processes">
          Parts of the model that are on in this run. Each brings the data it
          needs.
        </SectionHeader>
        <p
          role="status"
          className="rounded-2xl border border-border bg-card px-5 py-4 text-sm text-muted-foreground"
        >
          {state.status === "unavailable"
            ? "The processes can't be shown right now: this snapshot's init could not be read. You can still set everything else and submit."
            : state.status === "error"
              ? state.message
              : ""}
        </p>
      </div>
    );
  }

  const ctx: ProcessCtx = {
    tree,
    custom,
    forks,
    variables: written,
    datasetId,
    errors,
    coefficients,
    opened,
    setOpened,
    update: (next: CustomParams | null, nextForks?: DatasetFork[] | null) =>
      set(
        nextForks === undefined
          ? { custom_params: next }
          : { custom_params: next, forks: nextForks },
      ),
    fromCode: isCodeRef(datasetId),
    disabled,
    onChooseOutputs,
  };
  const listed = entries.filter(
    (e) => e.state === "on" || e.state === "switched_off",
  );
  const addable = processCounts(entries).can_add;
  const natural = naturalFlowModules(tree.groups, custom, opened);
  const added = (
    entry: ProcessEntry,
    nextCustom: CustomParams | null,
    nextForks: DatasetFork[] | null,
  ) => {
    const forks = forksIfChanged(parameters.forks, nextForks);
    if (entry.mod) setOpened(entry.mod.path, true);
    set(
      forks === undefined
        ? { custom_params: nextCustom }
        : { custom_params: nextCustom, forks },
    );
  };

  return (
    <div className="space-y-4">
      <SectionHeader section="processes">
        Parts of the model that are on in this run. Each brings the data it
        needs.
      </SectionHeader>
      <fieldset disabled={disabled} className="min-w-0 space-y-3 border-0 p-0">
        {error && <p className="text-[13px] text-destructive">{error}</p>}
        <div className="grid grid-cols-1 gap-2 min-[900px]:grid-cols-2">
          <ul aria-label="Processes that are on" className="contents">
            {listed.length === 0 ? (
              <li className="col-span-full rounded-xl border border-dashed border-border px-4 py-4 text-sm text-muted-foreground">
                No processes on yet. Add one the published data supports.
              </li>
            ) : (
              listed.map((entry) => (
                <ProcessRow key={entry.id} entry={entry} ctx={ctx} />
              ))
            )}
          </ul>
          <button
            type="button"
            aria-label="Add a process"
            aria-haspopup="dialog"
            aria-expanded={adding}
            data-setting-action={ADD_PROCESS_ID}
            className="flex min-h-[58px] items-center gap-3 rounded-xl border border-dashed border-border bg-transparent px-3.5 py-[9px] text-left text-primary outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 enabled:hover:bg-primary/[0.04] disabled:opacity-50"
            onClick={() => setAdding(true)}
          >
            <span className="grid size-[26px] shrink-0 place-items-center rounded-lg bg-secondary">
              <Plus aria-hidden="true" className="size-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm leading-snug font-semibold">
                Add a process
              </span>
              <span className="block truncate text-[13.5px] leading-snug font-normal text-muted-foreground">
                {addable === 0
                  ? "No more can be added with the published data"
                  : `${addable} more can be added with the published data`}
              </span>
            </span>
          </button>
        </div>
        <p className="px-1 text-[13.5px] leading-normal text-muted-foreground">
          The trash button turns a process off. One the snapshot had on stays
          here, struck through, for as long as the draft has it off (saving
          does not remove it); Undo brings it back as it was. One you added in this draft, or that the draft starts
          without, just leaves the list. A
          process marked From an output has its trash greyed out: it is on
          because of that output, so you turn it off by removing the output in
          Outputs.
        </p>
        {/* it draws itself while a human water-use process is on, or a baseline is there to undo, and nothing else */}
        <NaturalFlowPreset
          mods={natural}
          custom={custom}
          forks={forks}
          variables={parameters.variables}
          monthly={monthly}
          opened={opened}
          onApply={(next, nextForks, nextVariables, nextMonthly) =>
            set({
              custom_params:
                monthlyOf && nextMonthly
                  ? withMonthly(monthlyOf, next, nextMonthly)
                  : next,
              forks: nextForks,
              ...(nextVariables ? { variables: nextVariables } : {}),
            })
          }
          onOpenedChange={setOpened}
        />
      </fieldset>
      {adding && (
        <ProcessesDrawer
          entries={entries}
          ctx={ctx}
          onAdd={added}
          onClose={() => setAdding(false)}
        />
      )}
    </div>
  );
}
