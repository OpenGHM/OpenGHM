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
  // A module whose key holds a descriptor's path (`Reservoirs`) has its settings in that file, which the gateway does not
  // read: listing them would only say "Not set". The drawer says where they are instead.
  const descriptor = mod.candidates?.[0]?.kind === "block" ? (mod.candidates.find((c) => c.current) ?? null) : null;
  const fromDescriptor = mod.candidates?.[0]?.kind === "block";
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
          file of the model input. The run uses it as it is, so they are not listed or changed here.
        </p>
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
