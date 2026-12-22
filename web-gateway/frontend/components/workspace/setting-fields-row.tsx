"use client";

import { useState, type ReactNode } from "react";
import type { HelpSection } from "@/lib/workspace/wizard-help";
import { SettingRow } from "@/components/workspace/setting-row";
import { SettingDrawer } from "@/components/workspace/setting-drawer";
import { ParamFieldRow, type DateRange } from "@/components/workspace/model-parameters/registry";
import { pruneInapplicable, scopeOf, type ShowEnv } from "@/components/workspace/model-parameters/show-env";
import { chooseChange, resetChange } from "@/lib/workspace/dataset-choices";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import { describeShowIf } from "@/lib/workspace/show-if";
import { fieldsProblem, spinupOrderProblem } from "@/lib/workspace/setting-rows";
import { forcingCoverage } from "@/lib/workspace/code-basis";
import { changedNumberProblems, effectiveValue, isChanged, type CustomParams, type ModelParameters, type ParamField } from "@/lib/workspace/model-parameters";

/**
 * Several scalar fields of one part of the draft (the spin-up: loops, start, end) as a row (ADR 0054): its title, a
 * summary of what they say together (`value`), and a line under it. Edit opens a drawer with the fields themselves, each
 * with its limits, its default, its message from the backend and its Reset; the fields that do not apply to what is
 * typed (the dates, while there are no loops) are left out as the tree's `show_if` says. What is typed is staged, and
 * Apply writes the new `custom_params` in one call (`onApply`); Cancel and Escape discard it.
 *
 * A row a draft cannot edit yet is Locked, with the reason in place of a button.
 */
export function FieldsSettingRow({
  id,
  title,
  eyebrow,
  help,
  parent,
  fields,
  summary,
  summaryOf,
  meta,
  tree,
  custom,
  forks,
  datasetId,
  errors,
  fromCode,
  lockedReason,
  onApply,
}: {
  id: string;
  title: string;
  eyebrow?: string;
  help?: HelpSection;
  /** The key of the group the fields are in: what the tree's expressions about them are read in. */
  parent: string;
  fields: readonly ParamField[];
  /** What the fields say together, as the row's value. */
  summary: string;
  /** The same for the snapshot's values, once the draft changed them. */
  summaryOf?: string | null;
  meta?: ReactNode;
  tree: ModelParameters | null;
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  datasetId: string;
  errors: Record<string, string>;
  fromCode: boolean;
  lockedReason?: string | null;
  onApply: (custom: CustomParams | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const paths = fields.map((f) => f.path);
  const changed = paths.some((p) => isChanged(p, custom));
  const readIn = (from: CustomParams | null) => (path: string) => {
    const field = fields.find((f) => f.path === path);
    return field ? effectiveValue(field, from) : null;
  };
  const orderOf = (from: CustomParams | null, path: string) => (path === "Spinup.End" ? spinupOrderProblem(readIn(from)) : null);
  const messages = fields.flatMap((f) => {
    const message = errors[f.path] ?? fieldsProblem(f.path, effectiveValue(f, custom)) ?? orderOf(custom, f.path);
    return message ? [message] : [];
  });
  return (
    <>
      <SettingRow
        id={id}
        help={help}
        title={title}
        value={summary}
        meta={meta}
        was={changed && !fromCode ? (summaryOf ?? null) : null}
        changed={changed && !fromCode}
        state={lockedReason ? "locked" : null}
        lockedReason={lockedReason ?? undefined}
        error={messages.length > 0 ? messages.join(" ") : null}
        action={lockedReason ? null : { label: "Edit", onClick: () => setOpen(true), expanded: open, reveals: ["custom"] }}
      />
      {open && (
        <FieldsDrawer
          id={id}
          title={title}
          eyebrow={eyebrow}
          help={help}
          parent={parent}
          fields={fields}
          tree={tree}
          custom={custom}
          forks={forks}
          datasetId={datasetId}
          errors={errors}
          onApply={onApply}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function FieldsDrawer({
  id,
  title,
  eyebrow,
  help,
  parent,
  fields,
  tree,
  custom,
  forks,
  datasetId,
  errors,
  onApply,
  onClose,
}: {
  id: string;
  title: string;
  eyebrow?: string;
  help?: HelpSection;
  parent: string;
  fields: readonly ParamField[];
  tree: ModelParameters | null;
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  datasetId: string;
  errors: Record<string, string>;
  onApply: (custom: CustomParams | null) => void;
  onClose: () => void;
}) {
  const [staged, setStagedNow] = useState<CustomParams | null>(custom);
  const [touched, setTouched] = useState(false);
  const setStaged = (next: CustomParams | null) => {
    setTouched(true);
    setStagedNow(next);
  };
  const env: ShowEnv = { tree, custom: staged, opened: new Set(), chosen: {} };
  const shown = pruneInapplicable(fields, env, errors, parent) as ParamField[];
  const scope = scopeOf(fields, env, parent);
  // The spin-up lies inside what the chosen climate data covers; its end is not before its start (Spinup.End > Spinup.Start).
  const coverage = forcingCoverage(tree, staged);
  const startField = fields.find((f) => f.path === "Spinup.Start");
  const spinupStart = startField ? effectiveValue(startField, staged) : null;
  const rangeOf = (path: string): DateRange | null => {
    if (!coverage || (path !== "Spinup.Start" && path !== "Spinup.End")) return null;
    const later = path === "Spinup.End" && spinupStart && /^\d{4}-\d{2}-\d{2}/.test(spinupStart) && spinupStart > coverage.start;
    return { start: later ? spinupStart : coverage.start, end: coverage.end };
  };
  const dirty = JSON.stringify(staged ?? null) !== JSON.stringify(custom ?? null);
  // What a field's own check refuses, said beside it; Apply waits until none is left.
  const numbers = changedNumberProblems(fields, staged);
  const problems = Object.fromEntries(
    fields.flatMap((f) => {
      const message =
        fieldsProblem(f.path, effectiveValue(f, staged)) ??
        (f.path === "Spinup.End" ? spinupOrderProblem((path) => {
          const field = fields.find((x) => x.path === path);
          return field ? effectiveValue(field, staged) : null;
        }) : null);
      return message ? [[f.path, message] as const] : [];
    })
  );
  const refused = Object.keys(problems).length + Object.keys(numbers).length > 0;
  // an emptied constant is the snapshot's dataset again, so what was typed and then cleared leaves nothing to apply
  const whyNot = refused ? "Apply is off until the field marked in red is fixed." : (touched && !dirty ? "Nothing is changed: an empty box keeps the dataset it had." : null);
  return (
    <SettingDrawer
      eyebrow={eyebrow}
      help={help}
      title={title}
      returnTo={id}
      canApply={dirty && Object.keys(problems).length === 0 && Object.keys(numbers).length === 0}
      whyNot={whyNot}
      onApply={() => onApply(staged)}
      onClose={onClose}
    >
      <div className="divide-y divide-border/60">
        {shown.map((field) => (
          <ParamFieldRow
            key={field.path}
            field={field}
            custom={staged}
            datasetId={datasetId}
            error={problems[field.path] ?? errors[field.path] ?? numbers[field.path]}
            showKeys={false}
            dateRange={rangeOf(field.path)}
            when={field.show_if ? describeShowIf(field.show_if, scope) : null}
            onChange={(value) => setStaged(chooseChange(tree, staged, forks, field, value).custom)}
            onReset={() => setStaged(resetChange(tree, staged, forks, field).custom)}
          />
        ))}
      </div>
    </SettingDrawer>
  );
}
