"use client";

import type { ReactNode } from "react";
import { ParamFieldView } from "@/components/workspace/model-parameters/model-parameters-section";
import {
  pruneInapplicable,
  scopeOf,
  type ShowEnv,
} from "@/components/workspace/model-parameters/show-env";
import { SwitchBox } from "@/components/workspace/switch-box";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import { describeShowIf } from "@/lib/workspace/show-if";
import { analyzeTree, type FilterInput } from "@/lib/workspace/param-filter";
import { withoutPaths } from "@/lib/workspace/placement";
import {
  allFields,
  type CustomParams,
  type ModelParameters,
  type ParamField,
  type ParamGroup,
  type ParamModule,
  type ParamNode,
} from "@/lib/workspace/model-parameters";

/** What the fields of a process are drawn with: the staged draft, and where an edit goes. */
export interface ProcessFieldsContext {
  tree: ModelParameters | null;
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  datasetId: string;
  errors: Record<string, string>;
  /** The new `custom_params`, and the new forks only when they change too. */
  update: (next: CustomParams | null, forks?: DatasetFork[] | null) => void;
}

/** The nodes of a process the drawer shows: its settings less its calibration coefficients (a row of Model
 *  parameters), the ones that do not apply to what is chosen left out (the tree's `show_if`). */
export function processNodes(
  mod: ParamModule,
  tree: ModelParameters | null,
  custom: CustomParams | null,
  errors: Record<string, string>,
  coefficients: ReadonlySet<string>,
): ParamNode[] {
  const env: ShowEnv = { tree, custom, opened: new Set(), chosen: {} };
  return pruneInapplicable(
    withoutPaths(mod.children, coefficients),
    env,
    errors,
    mod.key,
  );
}

/** Whether the process has anything to edit in its drawer: a dataset of its own, or a setting. */
export function hasProcessSettings(
  nodes: readonly ParamNode[],
  own: ParamField | null,
): boolean {
  return own !== null || allFields(nodes).length > 0;
}

/** The "Show advanced settings" switch of a drawer, with how many advanced settings there are. */
export function ShowAdvancedSwitch({
  checked,
  total,
  onChange,
}: {
  checked: boolean;
  total: number;
  onChange: (on: boolean) => void;
}) {
  if (total === 0) return null;
  return (
    <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-[14px] font-medium text-foreground sm:min-h-8">
      <SwitchBox checked={checked} onChange={onChange} />
      <span>
        Show advanced{" "}
        <span className="font-normal text-muted-foreground tabular-nums">
          · {total}
        </span>
      </span>
    </label>
  );
}

function Heading({ group, depth }: { group: ParamGroup; depth: number }) {
  return (
    <div className="space-y-0.5">
      <h4
        className={
          depth > 1
            ? "text-[13px] font-semibold tracking-wide text-muted-foreground uppercase"
            : "text-sm font-semibold text-foreground"
        }
      >
        {group.label}
      </h4>
      {group.doc && (
        <p className="text-[14px] leading-normal text-muted-foreground">
          {group.doc}
        </p>
      )}
    </div>
  );
}

/**
 * The settings of a process, drawn as the parameter tree has them: its groups as small headings, its fields with the
 * field renderers of the section (a dataset or file is chosen with a select, a number has its limits and default), each
 * with its message from the backend and its Reset. A field whose tier is advanced is hidden until `showAdvanced`, unless
 * it holds a change or a message. `own` is the process's own dataset (`Impervious`), drawn first.
 */
export function ProcessFields({
  nodes,
  own,
  parent,
  ctx,
  showAdvanced,
  lead,
}: {
  nodes: readonly ParamNode[];
  own: ParamField | null;
  parent: string;
  ctx: ProcessFieldsContext;
  showAdvanced: boolean;
  /** Something above the fields (the datasets being chosen while a process is added). */
  lead?: ReactNode;
}) {
  const input: FilterInput = {
    query: "",
    filter: "all",
    showAdvanced,
    custom: ctx.custom,
    forks: ctx.forks,
    errors: ctx.errors,
    opened: new Set(),
  };
  const info = analyzeTree(nodes, input);
  const env: ShowEnv = {
    tree: ctx.tree,
    custom: ctx.custom,
    opened: new Set(),
    chosen: {},
  };
  const view = (
    field: ParamField,
    siblings: readonly ParamNode[],
    key: string,
  ) => (
    <ParamFieldView
      key={field.path}
      field={field}
      tree={ctx.tree}
      custom={ctx.custom}
      forks={ctx.forks}
      datasetId={ctx.datasetId}
      error={ctx.errors[field.path]}
      advanced={info.get(field)?.advanced || undefined}
      showKeys
      when={
        field.show_if
          ? describeShowIf(field.show_if, scopeOf(siblings, env, key))
          : null
      }
      update={ctx.update}
    />
  );
  const level = (
    list: readonly ParamNode[],
    key: string,
    depth: number,
  ): ReactNode[] => {
    const out: ReactNode[] = [];
    let run: ParamField[] = [];
    const flush = () => {
      if (run.length === 0) return;
      const fields = run;
      out.push(
        <div
          key={`fields-${fields[0].path}`}
          className="divide-y divide-border/60"
        >
          {fields.map((field) => view(field, list, key))}
        </div>,
      );
      run = [];
    };
    for (const node of list) {
      if (!info.get(node)?.visible) continue;
      if (node.kind === "field") run.push(node);
      else if (node.kind === "group") {
        flush();
        out.push(
          <section key={node.key} className="space-y-1.5">
            <Heading group={node} depth={depth} />
            <div className="space-y-3">
              {level(node.children, node.key, depth + 1)}
            </div>
          </section>,
        );
      }
    }
    flush();
    return out;
  };
  const blocks = level(nodes, parent, 1);
  return (
    <div className="space-y-4">
      {lead}
      {own && (
        <div className="divide-y divide-border/60">{view(own, [], parent)}</div>
      )}
      {blocks}
    </div>
  );
}

/** How many advanced settings a process's nodes have, for the switch. */
export function advancedTotal(
  nodes: readonly ParamNode[],
  ctx: Pick<ProcessFieldsContext, "custom" | "forks" | "errors">,
): number {
  const info = analyzeTree(nodes, {
    query: "",
    filter: "all",
    showAdvanced: false,
    custom: ctx.custom,
    forks: ctx.forks,
    errors: ctx.errors,
    opened: new Set(),
  });
  let total = 0;
  for (const field of allFields(nodes))
    if (info.get(field)?.advanced) total += 1;
  return total;
}
