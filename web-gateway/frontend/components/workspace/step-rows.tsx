"use client";

import { Fragment, type ReactNode } from "react";
import { ChoiceSettingRow } from "@/components/workspace/setting-choice-row";
import { DatasetSettingRow } from "@/components/workspace/setting-dataset-row";
import { FieldsSettingRow } from "@/components/workspace/setting-fields-row";
import { SettingsCardNote } from "@/components/workspace/setting-row";
import type { ShowEnv } from "@/components/workspace/model-parameters/show-env";
import type { HelpSection } from "@/lib/workspace/wizard-help";
import { forkAt, type DatasetFork } from "@/lib/workspace/dataset-forks";
import { NETWORK_PATH, chooseChange, isMarked, resetChange, type DatasetRow } from "@/lib/workspace/dataset-choices";
import { networkRef } from "@/lib/workspace/dataset-coverage";
import type { Period } from "@/lib/workspace/data-view";
import { STEP_ROWS, summarizeFields, type RowPart, type RowSpec } from "@/lib/workspace/setting-rows";
import {
  effectiveValue,
  hasCandidates,
  isEditableField,
  type CustomParams,
  type ModelParameters,
  type ParamField,
} from "@/lib/workspace/model-parameters";

/** The draft's river network as the coverage check asks for it, from the row of the Network field. */
function networkOf(rows: ReadonlyMap<string, DatasetRow>) {
  const row = rows.get(NETWORK_PATH);
  return row ? networkRef(row.value ?? "", row.field.candidates) : null;
}

/** What the rows of a section are drawn from: the section's own state, as the parameter tree section holds it. */
export interface RowsContext {
  step: string;
  /** The section's name, above the title of a drawer. */
  eyebrow: string;
  tree: ModelParameters | null;
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  datasetId: string;
  errors: Record<string, string>;
  /** The new `custom_params`, and the new forks only when they change too. */
  update: (next: CustomParams | null, forks?: DatasetFork[] | null) => void;
  showEnv: ShowEnv;
  /** The fields of the section the tree has now (what does not apply to the draft's choices is already gone). */
  fields: ReadonlyMap<string, ParamField>;
  /** What the search, the filter and Show advanced leave of a field. */
  visible: (field: ParamField) => boolean;
  /** A search or a filter is on: only what matches it is shown. */
  narrowed: boolean;
  datasets: {
    rows: ReadonlyMap<string, DatasetRow>;
    period: Period | null;
    networkNote?: string;
    fromCode: boolean;
    pick: (field: ParamField) => void;
    reset: (field: ParamField) => void;
  };
  /** What the section puts above the fields of a group: the choice between the forms of a block. */
  leads: Readonly<Record<string, ReactNode>>;
  /** For the two sections of the `region_period` group (Where, When): only the rows of this part. */
  part?: RowPart;
  /** Rows the section's step draws itself, by the row's id (the run period). */
  slots?: Readonly<Record<string, ReactNode>>;
  /** Rows a draft cannot edit yet, by the row's id, with the reason. */
  locked?: Readonly<Record<string, string>>;
}

/** The help section a row brings up in the help panel: the river network's own, the spin-up's, else the section's. */
export function rowHelp(step: string, key: string): HelpSection | undefined {
  if (key === "Network") return "region";
  if (key === "spinup") return "spinup";
  return step === "climate" ? "climate" : step === "land" ? "land" : undefined;
}

/** Whether the field is what its row draws: a dataset is a row only where the repository offers a choice for it (a
 *  field that merely reads one, or takes a constant, stays with the section's other fields), a choice is an enum the
 *  draft can change. */
function isRowField(spec: RowSpec, field: ParamField): boolean {
  if (spec.kind === "dataset") return isMarked(field) && hasCandidates(field);
  if (spec.kind === "choice") return field.type === "enum" && isEditableField(field);
  return true;
}

/** The init key paths of a section that are drawn as rows (the others stay with the section's cards). */
export function drawnPaths(step: string, fields: ReadonlyMap<string, ParamField>): Set<string> {
  const drawn = new Set<string>();
  for (const spec of STEP_ROWS[step] ?? []) {
    const paths = spec.kind === "dataset" || spec.kind === "choice" ? [spec.path] : spec.kind === "fields" ? spec.paths : [];
    for (const path of paths) {
      const field = fields.get(path);
      if (field && isRowField(spec, field)) drawn.add(path);
    }
  }
  return drawn;
}

/** The field a row is for, when the tree has it, it is one a row draws and the filters leave it. */
const fieldAt = (ctx: RowsContext, spec: RowSpec, path: string): ParamField | undefined => {
  const field = ctx.fields.get(path);
  return field && isRowField(spec, field) && ctx.visible(field) ? field : undefined;
};

/**
 * The rows of a settings section (ADR 0054), in the order `STEP_ROWS` says: the parameters a researcher looks for
 * first, each a row with its value and one button that opens its drawer. A row follows the tree: what the tree has not
 * got, or the search, the filter and Show advanced hide, is not drawn. Returns the rows (`li`), which the section puts in
 * one `SettingsCard`; none when there is no row to draw.
 */
export function stepRowItems(ctx: RowsContext): ReactNode[] {
  const items: ReactNode[] = [];
  for (const spec of STEP_ROWS[ctx.step] ?? []) {
    if (ctx.part && "part" in spec && spec.part !== ctx.part) continue;
    if (spec.kind === "slot") {
      const slot = ctx.slots?.[spec.id];
      if (slot) items.push(<Fragment key={`slot-${spec.id}`}>{slot}</Fragment>);
    } else if (spec.kind === "lead") {
      const lead = ctx.leads[spec.id];
      if (lead && !ctx.narrowed) items.push(<SettingsCardNote key={`lead-${spec.id}`}>{lead}</SettingsCardNote>);
    } else if (spec.kind === "dataset") {
      const field = fieldAt(ctx, spec, spec.path);
      if (!field) continue;
      const row = ctx.datasets.rows.get(field.path);
      items.push(
        <DatasetSettingRow
          key={field.path}
          title={spec.title}
          field={field}
          row={row}
          period={ctx.datasets.period}
          fromCode={ctx.datasets.fromCode}
          help={rowHelp(ctx.step, field.path)}
          error={ctx.errors[field.path]}
          note={field.path === NETWORK_PATH ? ctx.datasets.networkNote : null}
          fork={forkAt(ctx.forks, field.path)}
          network={networkOf(ctx.datasets.rows)}
          onPick={() => ctx.datasets.pick(field)}
          onReset={() => ctx.datasets.reset(field)}
        />
      );
    } else if (spec.kind === "choice") {
      const field = fieldAt(ctx, spec, spec.path);
      if (!field) continue;
      items.push(
        <ChoiceSettingRow
          key={field.path}
          title={spec.title}
          eyebrow={ctx.eyebrow}
          help={rowHelp(ctx.step, field.path)}
          field={field}
          custom={ctx.custom}
          fromCode={ctx.datasets.fromCode}
          error={ctx.errors[field.path]}
          onApply={(value) => {
            const change = chooseChange(ctx.tree, ctx.custom, ctx.forks, field, value);
            ctx.update(change.custom, change.forks);
          }}
          onReset={() => {
            const change = resetChange(ctx.tree, ctx.custom, ctx.forks, field);
            ctx.update(change.custom, change.forks);
          }}
        />
      );
    } else {
      const present = spec.paths.flatMap((path) => {
        const field = ctx.fields.get(path);
        return field ? [field] : [];
      });
      if (present.length === 0 || !present.some((f) => ctx.visible(f))) continue;
      const read = (custom: CustomParams | null) => (path: string) => {
        const field = ctx.fields.get(path);
        return field ? effectiveValue(field, custom) : null;
      };
      const now = summarizeFields(spec.id, read(ctx.custom));
      const snapshot = summarizeFields(spec.id, (path) => ctx.fields.get(path)?.current ?? null);
      items.push(
        <FieldsSettingRow
          key={spec.id}
          id={spec.id}
          title={spec.title}
          eyebrow={ctx.eyebrow}
          help={rowHelp(ctx.step, spec.id)}
          parent={spec.id}
          fields={present}
          summary={now.value}
          summaryOf={snapshot.value}
          meta={now.meta}
          tree={ctx.tree}
          custom={ctx.custom}
          forks={ctx.forks}
          datasetId={ctx.datasetId}
          errors={ctx.errors}
          fromCode={ctx.datasets.fromCode}
          lockedReason={ctx.locked?.[spec.id] ?? null}
          onApply={(next) => ctx.update(next)}
        />
      );
    }
  }
  return items;
}
