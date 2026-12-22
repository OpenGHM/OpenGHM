"use client";

import { useState } from "react";
import { SettingDrawer } from "@/components/workspace/setting-drawer";
import {
  ProcessFields,
  ShowAdvancedSwitch,
  advancedTotal,
  type ProcessFieldsContext,
} from "@/components/workspace/processes/process-fields";
import { sameColumnProblems } from "@/lib/workspace/process-list";
import { blockRows, descriptorOf } from "@/lib/workspace/block-settings";
import { forksHaveProblems, withTrimmedUnits, type DatasetFork } from "@/lib/workspace/dataset-forks";
import {
  allFields,
  changedNumberProblems,
  type CustomParams,
  type ParamField,
  type ParamModule,
  type ParamNode,
} from "@/lib/workspace/model-parameters";

/**
 * The settings of a process that is on, in a drawer (ADR 0055): its own dataset and its settings, drawn with the
 * section's field renderers. What is typed or chosen is staged: nothing changes until Apply, and Cancel, Escape and a
 * click outside discard it. Apply writes the `custom_params` and the forks (the copies of datasets the run edits) in one
 * call. Focus goes back to the row's Edit button.
 */
export function ProcessSettingsDrawer({
  mod,
  nodes,
  own,
  eyebrow,
  returnTo,
  ctx,
  onApply,
  onClose,
}: {
  mod: ParamModule;
  /** The process's settings (`processNodes`): its coefficients and what does not apply are already left out. */
  nodes: readonly ParamNode[];
  own: ParamField | null;
  eyebrow: string;
  returnTo: string;
  ctx: Omit<ProcessFieldsContext, "update">;
  onApply: (custom: CustomParams | null, forks: DatasetFork[] | null) => void;
  onClose: () => void;
}) {
  const [staged, setStaged] = useState<{
    custom: CustomParams | null;
    forks: readonly DatasetFork[] | null;
  }>({
    custom: ctx.custom,
    forks: ctx.forks,
  });
  const [showAdvanced, setShowAdvanced] = useState(false);
  const staging: ProcessFieldsContext = {
    ...ctx,
    custom: staged.custom,
    forks: staged.forks,
    update: (custom, forks) =>
      setStaged((now) => ({
        custom,
        forks: forks === undefined ? now.forks : forks,
      })),
  };
  // A module whose key holds a descriptor's path (`Reservoirs`) has its settings in that file: the run reads them as
  // they are, so the drawer shows the descriptor's values and edits none of them.
  const fromDescriptor = mod.candidates?.[0]?.kind === "block" || mod.block != null;
  const descriptor = fromDescriptor ? descriptorOf(mod, staged.custom) : null;
  const descriptorRows = descriptor ? blockRows(mod, descriptor.block ?? null) : [];
  const dirty =
    JSON.stringify(staged.custom ?? null) !==
      JSON.stringify(ctx.custom ?? null) ||
    JSON.stringify(staged.forks ?? null) !== JSON.stringify(ctx.forks ?? null);
  return (
    <SettingDrawer
      eyebrow={eyebrow}
      title={mod.name}
      subtitle={mod.path}
      help="rivers"
      className="sm:max-w-[720px]"
      returnTo={returnTo}
      canApply={
        dirty &&
        Object.keys(changedNumberProblems(allFields(nodes), staged.custom)).length === 0 &&
        Object.keys(sameColumnProblems(allFields(nodes), staged.custom)).length === 0 &&
        !forksHaveProblems(staged.forks)
      }
      onApply={() =>
        onApply(
          staged.custom,
          staged.forks === null ? null : (withTrimmedUnits(staged.forks) ?? []),
        )
      }
      onClose={onClose}
    >
      {fromDescriptor && (
        <p role="note" className="text-[14px] leading-normal text-muted-foreground">
          {mod.name} reads its settings (the file, its columns, the search distance) from{" "}
          {descriptor ? <span className="font-medium text-foreground">{descriptor.name}</span> : "its descriptor"}, a
          file of the model input. The run uses them as they are, so they are shown here and not changed.
        </p>
      )}
      {descriptorRows.length > 0 && (
        <dl
          aria-label={`Settings of ${descriptor?.name ?? mod.name}`}
          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-x-4 gap-y-2 rounded-card bg-muted/40 p-4 text-[14px]"
        >
          {descriptorRows.map(({ path, label, value }) => (
            <div key={path} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words font-mono text-[13px] text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <ShowAdvancedSwitch
        checked={showAdvanced}
        total={fromDescriptor ? 0 : advancedTotal(nodes, ctx)}
        onChange={setShowAdvanced}
      />
      <ProcessFields
        nodes={fromDescriptor ? [] : nodes}
        own={own}
        parent={mod.key}
        ctx={staging}
        showAdvanced={showAdvanced}
      />
    </SettingDrawer>
  );
}
