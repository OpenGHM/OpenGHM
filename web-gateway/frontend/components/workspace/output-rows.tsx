"use client";

import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { SettingDrawer } from "@/components/workspace/setting-drawer";
import { SettingRow } from "@/components/workspace/setting-row";
import {
  PostProcessingBody,
  describeOutput,
  describeProducts,
  snapshotOutput,
} from "@/components/workspace/output-choice-field";
import { VariablesChooser, type VariableOption } from "@/components/workspace/output-variables-field";
import type { TrackingGroup } from "@/lib/workspace/tracking-outputs";
import type { PostProcessingChoice } from "@/lib/jobs/types";
import type { Dataset } from "@/lib/repository/types";

/** How many names a row says before "and N more". */
const NAMES = 4;

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((name) => b.includes(name));

/** "runoff, discharge, streamAge and 2 more". */
const nameList = (names: readonly string[]): string =>
  names.length <= NAMES ? names.join(", ") : `${names.slice(0, NAMES).join(", ")} and ${names.length - NAMES} more`;

/**
 * The Output variables row of the Outputs section (ADR 0055): what is chosen as a short list and a count, the
 * snapshot's own list as "was" once the draft changes it (with Reset), a Required mark while none is chosen, and Edit,
 * which opens the chooser in a drawer. What is ticked is staged: Apply writes it, Cancel discards it. A variable the
 * snapshot does not list is marked in the chooser and counted in the row.
 */
export function OutputVariablesRow({
  options,
  selected,
  snapshotNames,
  hasSnapshot,
  tracking = [],
  monthly = null,
  snapshotMonthly = [],
  monthlyUnavailable = false,
  error,
  onChange,
}: {
  options: readonly VariableOption[];
  /** Every variable chosen, daily and monthly only. */
  selected: readonly string[];
  /** The snapshot's own variables, in its order; empty for a draft from a WBM code version (nothing to change from). */
  snapshotNames: readonly string[];
  hasSnapshot: boolean;
  /** The tracking outputs offered beside the list (`trackingGroups`). */
  tracking?: readonly TrackingGroup[];
  /** The chosen variables written monthly only (WBM 26.10.0); null where the version has no such choice. */
  monthly?: readonly string[] | null;
  /** The snapshot's own monthly-only variables, which are not in `snapshotNames`. */
  snapshotMonthly?: readonly string[];
  /** The parameter tree is loaded and this WBM version has no monthly-only list: the drawer says so. */
  monthlyUnavailable?: boolean;
  error: string | null;
  onChange: (names: string[], monthly?: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const snapshotAll = [...new Set([...snapshotNames, ...snapshotMonthly])];
  const changed =
    snapshotNames.length > 0 && (!sameSet(selected, snapshotAll) || (monthly !== null && !sameSet(monthly, snapshotMonthly)));
  const dailyCount = selected.length - (monthly?.length ?? 0);
  const trackingNames = new Set(tracking.flatMap((g) => g.options.map((o) => o.name)));
  const tracked = selected.filter((n) => trackingNames.has(n)).length;
  const unlisted = hasSnapshot ? options.filter((o) => !o.listed && selected.includes(o.name)).length : 0;
  return (
    <>
      <SettingRow
        id="variables"
        help="variables"
        title="Output variables"
        value={nameList(selected)}
        meta={
          options.length === 0
            ? "No output variables are known for this draft."
            : `${selected.length - tracked} of ${options.length} ${options.length === 1 ? "variable" : "variables"}${tracked > 0 ? `, ${tracked} tracking` : ""}${monthly && monthly.length > 0 ? `, ${monthly.length} monthly only` : ""}`
        }
        state={dailyCount === 0 ? "required" : null}
        requiredHint={monthly && monthly.length > 0 ? "At least one daily variable" : "At least one variable"}
        was={changed ? nameList(snapshotAll) : null}
        warning={unlisted > 0 ? `${unlisted} not in this snapshot` : null}
        error={error}
        onReset={changed ? () => onChange(snapshotAll, monthly === null ? undefined : [...snapshotMonthly]) : null}
        action={
          options.length === 0 && tracking.length === 0
            ? null
            : { label: selected.length === 0 ? "Choose" : "Edit", onClick: () => setOpen(true), expanded: open, reveals: ["variables"], primary: selected.length === 0 }
        }
      />
      {open && (
        <VariablesDrawer
          options={options}
          selected={selected}
          monthly={monthly}
          monthlyUnavailable={monthlyUnavailable}
          hasSnapshot={hasSnapshot}
          tracking={tracking}
          onApply={onChange}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function VariablesDrawer({
  options,
  selected,
  monthly,
  monthlyUnavailable,
  hasSnapshot,
  tracking,
  onApply,
  onClose,
}: {
  options: readonly VariableOption[];
  selected: readonly string[];
  monthly: readonly string[] | null;
  monthlyUnavailable: boolean;
  hasSnapshot: boolean;
  tracking: readonly TrackingGroup[];
  onApply: (names: string[], monthly?: string[]) => void;
  onClose: () => void;
}) {
  const [staged, setStaged] = useState<{ names: string[]; monthly: string[] | null }>({
    names: [...selected],
    monthly: monthly === null ? null : [...monthly],
  });
  // The order a name was ticked in is no change: Apply puts the names in the snapshot's order either way.
  const dirty =
    !sameSet(staged.names, selected) ||
    (staged.monthly === null) !== (monthly === null) ||
    (staged.monthly !== null && monthly !== null && !sameSet(staged.monthly, monthly));
  const monthlyCount = staged.monthly?.length ?? 0;
  return (
    <SettingDrawer
      eyebrow="Outputs"
      title="Output variables"
      help="variables"
      returnTo="variables"
      canApply={dirty}
      onApply={() => onApply(staged.names, staged.monthly ?? undefined)}
      onClose={onClose}
    >
      {staged.names.length === 0 && (
        <p className="flex items-start gap-2 text-[13px] text-warning">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          Choose at least one output variable. A snapshot draft with none can&apos;t be submitted.
        </p>
      )}
      {staged.names.length > 0 && monthlyCount === staged.names.length && (
        <p className="flex items-start gap-2 text-[13px] text-warning">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          Keep at least one variable daily. WBM needs one in its main list, so a draft with every variable monthly
          only can&apos;t be submitted.
        </p>
      )}
      {staged.monthly !== null && (
        <p className="text-[13px] text-muted-foreground">
          Each chosen variable is written daily, at the run&apos;s output time step, or Monthly only — smaller output:
          one value per month, which cuts the disk it takes.
        </p>
      )}
      {monthlyUnavailable && (
        <p className="text-[13px] text-muted-foreground">
          This WBM version writes every variable at the run&apos;s output time step. Choosing monthly only for single
          variables needs WBM 26.10.0.
        </p>
      )}
      {!hasSnapshot && staged.names.length > 0 && (
        <p className="text-[13px] text-muted-foreground">
          Only the variables already chosen are listed: the model snapshot&apos;s own list isn&apos;t available.
        </p>
      )}
      <VariablesChooser
        options={options}
        selected={staged.names}
        monthly={staged.monthly}
        hasSnapshot={hasSnapshot}
        tracking={tracking}
        onChange={(names, months) => setStaged({ names, monthly: months ?? null })}
      />
    </SettingDrawer>
  );
}

/**
 * The Post-processing row (ADR 0055): whether WBM's post-processing runs after the simulation, what it would write, and the
 * way to change it, under the rule the checkbox always had. A snapshot whose init has no post-processing block shows it
 * as not available, without a button. While climatology is not available (the backend has it switched off, or the snapshot
 * has no measured post-processing time) an unchecked box cannot be ticked: the row says "Not available yet" and its
 * drawer only explains. A stored draft that already asks for it can still be unticked.
 */
export function PostProcessingRow({
  dataset,
  value,
  variableCount,
  error,
  onChange,
}: {
  dataset: Dataset | null;
  /** The draft's own choice; null is the snapshot's. */
  value: PostProcessingChoice | null;
  variableCount: number;
  error: string | null;
  onChange: (value: PostProcessingChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const unsupported = dataset?.postProcessing === "none";
  const climatologyOff = !unsupported && dataset?.climatologyAvailable !== true;
  const shown = value ?? snapshotOutput(dataset);
  const checked = shown === "climatology";
  const blocked = unsupported || (climatologyOff && !checked);
  const was = value !== null && value !== snapshotOutput(dataset) ? describeOutput(snapshotOutput(dataset)) : null;
  const meta = unsupported
    ? "This snapshot's init has no post-processing settings."
    : climatologyOff && !checked
      ? "Not available yet: the gateway can't estimate its run time."
      : (describeProducts(dataset?.postProcessingSettings, variableCount) ?? "What it writes depends on the snapshot's init.");
  return (
    <>
      <SettingRow
        id="postprocessing"
        help="output"
        title="Post-processing"
        value={unsupported ? "Not available" : describeOutput(shown)}
        meta={meta}
        was={was}
        changed={was !== null}
        error={error}
        onReset={was !== null ? () => onChange(snapshotOutput(dataset)) : null}
        action={
          unsupported
            ? null
            : { label: blocked ? "Details" : "Change", onClick: () => setOpen(true), expanded: open, reveals: ["postProcessing"] }
        }
      />
      {open && (
        <PostProcessingDrawer
          dataset={dataset}
          value={value}
          variableCount={variableCount}
          error={error}
          onApply={onChange}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function PostProcessingDrawer({
  dataset,
  value,
  variableCount,
  error,
  onApply,
  onClose,
}: {
  dataset: Dataset | null;
  value: PostProcessingChoice | null;
  variableCount: number;
  error: string | null;
  onApply: (value: PostProcessingChoice) => void;
  onClose: () => void;
}) {
  const [staged, setStaged] = useState<PostProcessingChoice | null>(value);
  return (
    <SettingDrawer
      eyebrow="Outputs"
      title="Post-processing"
      help="output"
      returnTo="postprocessing"
      canApply={staged !== null && staged !== (value ?? snapshotOutput(dataset))}
      onApply={() => staged && onApply(staged)}
      onClose={onClose}
    >
      <PostProcessingBody dataset={dataset} value={staged} variableCount={variableCount} error={error} onChange={setStaged} />
    </SettingDrawer>
  );
}
