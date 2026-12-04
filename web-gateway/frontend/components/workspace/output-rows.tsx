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
  error,
  onChange,
}: {
  options: readonly VariableOption[];
  selected: readonly string[];
  /** The snapshot's own variables, in its order; empty for a draft from a WBM code version (nothing to change from). */
  snapshotNames: readonly string[];
  hasSnapshot: boolean;
  /** The tracking outputs offered beside the list (`trackingGroups`). */
  tracking?: readonly TrackingGroup[];
  error: string | null;
  onChange: (names: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const changed = snapshotNames.length > 0 && !sameSet(selected, snapshotNames);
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
            : `${selected.length - tracked} of ${options.length} ${options.length === 1 ? "variable" : "variables"}${tracked > 0 ? `, ${tracked} tracking` : ""}`
        }
        state={selected.length === 0 ? "required" : null}
        requiredHint="At least one variable"
        was={changed ? nameList(snapshotNames) : null}
        warning={unlisted > 0 ? `${unlisted} not in this snapshot` : null}
        error={error}
        onReset={changed ? () => onChange([...snapshotNames]) : null}
        action={
          options.length === 0 && tracking.length === 0
            ? null
            : { label: selected.length === 0 ? "Choose" : "Edit", onClick: () => setOpen(true), expanded: open, reveals: ["variables"], primary: selected.length === 0 }
        }
      />
      {open && <VariablesDrawer options={options} selected={selected} hasSnapshot={hasSnapshot} tracking={tracking} onApply={onChange} onClose={() => setOpen(false)} />}
    </>
  );
}

function VariablesDrawer({
  options,
  selected,
  hasSnapshot,
  tracking,
  onApply,
  onClose,
}: {
  options: readonly VariableOption[];
  selected: readonly string[];
  hasSnapshot: boolean;
  tracking: readonly TrackingGroup[];
  onApply: (names: string[]) => void;
  onClose: () => void;
}) {
  const [staged, setStaged] = useState<string[]>([...selected]);
  const dirty = JSON.stringify(staged) !== JSON.stringify(selected);
  return (
    <SettingDrawer
      eyebrow="Outputs"
      title="Output variables"
      help="variables"
      returnTo="variables"
      canApply={dirty}
      onApply={() => onApply(staged)}
      onClose={onClose}
    >
      {staged.length === 0 && (
        <p className="flex items-start gap-2 text-[13px] text-warning">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          Choose at least one output variable. A snapshot draft with none can&apos;t be submitted.
        </p>
      )}
      {!hasSnapshot && staged.length > 0 && (
        <p className="text-[13px] text-muted-foreground">
          Only the variables already chosen are listed: the model snapshot&apos;s own list isn&apos;t available.
        </p>
      )}
      <VariablesChooser options={options} selected={staged} hasSnapshot={hasSnapshot} tracking={tracking} onChange={setStaged} />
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
      ? "Not available yet: the gateway does not plan for its time yet."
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
