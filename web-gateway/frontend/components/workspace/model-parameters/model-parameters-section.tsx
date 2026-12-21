"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronRight, Info, RotateCcw } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DatasetRowItem, EmptyDatasetRow } from "@/components/workspace/dataset-row";
import { draftField } from "@/components/workspace/draft-field";
import { DraftSection } from "@/components/workspace/draft-section";
import type { HelpSection } from "@/lib/workspace/wizard-help";
import { describeShowIf } from "@/lib/workspace/show-if";
import { FORMS, formOf, formUnset, offeredForms, pruneInapplicable, scopeOf, type FormSpec, type ShowEnv } from "@/components/workspace/model-parameters/show-env";
import { DatasetForkPanel, isDataInit } from "@/components/workspace/model-parameters/dataset-fork-panel";
import { ParamFieldRow } from "@/components/workspace/model-parameters/registry";
import { useDatasetPicker } from "@/components/workspace/use-dataset-picker";
import { MoreSettings } from "@/components/workspace/more-settings";
import { SwitchBox } from "@/components/workspace/switch-box";
import { useShowAdvanced } from "@/components/workspace/settings-advanced";
import { SettingsCard } from "@/components/workspace/setting-row";
import { drawnPaths, rowHelp, stepRowItems, type RowsContext } from "@/components/workspace/step-rows";
import { SETTINGS_SECTIONS, sectionOfStep, type DraftStep } from "@/lib/workspace/draft-wizard";
import { withoutPaths } from "@/lib/workspace/placement";
import { ownDatasetField } from "@/lib/workspace/process-list";
import { STEP_ROWS, hasRows, rowLeads, type RowPart } from "@/lib/workspace/setting-rows";
import { isCodeRef } from "@/lib/jobs/basis";
import { SLOT_HINTS } from "@/lib/workspace/code-basis";
import type { ComputeEstimate } from "@/lib/jobs/types";
import { cn } from "@/lib/utils";
import {
  canonicalForks,
  forkAt,
  forkPaths,
  forkSummary,
  withFork,
  withoutFork,
  withoutForks,
  type DatasetFork,
} from "@/lib/workspace/dataset-forks";
import {
  NETWORK_CODE_NOTE,
  NETWORK_NOTE,
  NETWORK_PATH,
  NETWORK_SCALED_NOTE,
  chooseFile,
  datasetRows,
  isMarked,
  mixedProducts,
  networkChanged,
  resetFile,
  type DatasetRow,
} from "@/lib/workspace/dataset-choices";
import { presentedAsRow, rowTitle, type Period } from "@/lib/workspace/data-view";
import {
  changedBelow,
  chooseDataset,
  derivedModuleOn,
  indexByPath,
  isFileField,
  isSwitchedOn,
  moduleIsOn,
  allFields,
  effectiveValue,
  hasCandidates,
  isEditableField,
  pathsBelow,
  resetModule,
  resetPath,
  setFieldValue,
  stepGroup,
  switchOffModule,
  switchOnModule,
  type CustomParams,
  type DerivedModule,
  type ModelParameters,
  type ParamField,
  type ParamGroup,
  type ParamModule,
  type ParamNode,
  allModules,
} from "@/lib/workspace/model-parameters";
import { gridContext, networkRef } from "@/lib/workspace/dataset-coverage";
import {
  analyzeTree,
  canToggleModule,
  isUnavailableModule,
  isFieldChanged,
  isModuleChanged,
  type FilterInput,
  type NodeInfo,
} from "@/lib/workspace/param-filter";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

/** What every node of the tree is drawn with. */
interface Ctx {
  /** The parameter tree (null while it is not read). */
  tree: ModelParameters | null;
  custom: CustomParams | null;
  /** The datasets the draft edits as its own copy, by field. */
  forks: readonly DatasetFork[] | null;
  /** The snapshot, for the Edit dataset panel to read the originals of. */
  datasetId: string;
  /** The backend's message by init key path. */
  errors: Record<string, string>;
  /** Set the new `custom_params`, and the new forks when they change too (one call: two would
   *  each be written over the other). */
  update: (next: CustomParams | null, forks?: DatasetFork[] | null) => void;
  /** The modules the person switched on and has chosen nothing for yet: a block module is
   *  on in the draft by what it sets, so these are on only while the section is. */
  opened: ReadonlySet<string>;
  setOpened: (path: string, on: boolean) => void;
  /** What "Show advanced" leaves of every node. */
  info: ReadonlyMap<ParamNode, NodeInfo>;
  /** What `info` was made from. */
  input: FilterInput;
  /** The processes of the step that are off and cannot be switched on: the step lists them once, at its end. */
  unavailable: ReadonlySet<ParamNode>;
  /** The datasets the step shows as rows of their own (`presentedAsRow`). */
  datasets: DatasetRows;
  /** The init key paths the section draws as rows of its own (ADR 0054): not drawn again in the cards. */
  skip: ReadonlySet<string>;
  /** What a group of the step opens with, by the group's key (the run period's dates above its calendar). */
  leads: Readonly<Record<string, ReactNode>>;
  /** Show advanced is on: the init keys and the tree's own expressions are shown too. */
  showKeys: boolean;
  /** When a field applies, for its row: in words, or (with the init keys shown) the expression; null for nothing. */
  when: (field: ParamField, siblings: readonly ParamNode[], parent: string) => string | null;
}

/** The draft's river network as the coverage check asks for it, from the row of the Network field. */
function networkOfRows(rows: ReadonlyMap<string, DatasetRow>) {
  const row = rows.get(NETWORK_PATH);
  return row ? networkRef(row.value ?? "", row.field.candidates) : null;
}

/** The choice between the forms of a block, as a small selector: shown only while nothing of the block is set. */
function FormChoice({
  spec,
  value,
  onChange,
}: {
  spec: FormSpec;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div role="group" aria-label={spec.label} className="flex flex-wrap items-center gap-2">
      <span className="text-[13px] leading-normal text-muted-foreground">{spec.label}</span>
      {offeredForms(spec).map((o) => (
        <Button
          key={o.value}
          type="button"
          size="sm"
          variant={value === o.value ? "default" : "outline"}
          aria-pressed={value === o.value}
          className="min-h-10 sm:min-h-8"
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </Button>
      ))}
    </div>
  );
}

/** The dataset rows of a step: which fields read a dataset now, the run period their coverage is drawn against,
 *  and how a choice is made (the picker the section renders once). */
interface DatasetRows {
  rows: ReadonlyMap<string, DatasetRow>;
  period: Period | null;
  /** The line under a changed river network: what the change means for the estimate. */
  networkNote?: string;
  /** A draft from a WBM code version has no snapshot to change from or go back to. */
  fromCode: boolean;
  pick: (field: ParamField) => void;
  reset: (field: ParamField) => void;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const FOCUS_RING = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** Whether anything below `node` has a message from the backend. */
const hasErrorBelow = (node: ParamNode, errors: Record<string, string>) =>
  pathsBelow(node).some((path) => path in errors);

/**
 * A level of the tree: its visible nodes in order, the fields of a run in one list divided by
 * thin lines, a group as a heading over what is in it, a process (a module) as a row. The processes
 * that are off and cannot be switched on are left out: the step gathers them in one list at its end
 * (`UnavailableProcesses`). `depth` is how many headings deep the level is.
 */
function Level({
  nodes,
  ctx,
  depth,
  parent,
}: {
  nodes: readonly ParamNode[];
  ctx: Ctx;
  depth: number;
  /** The key of the group or process these nodes are in: what the tree's expressions are read in. */
  parent: string;
}) {
  const shown = nodes.filter(
    (node) => hasContent(node, ctx) || (node.kind === "group" && ctx.leads[node.key] !== undefined)
  );
  const blocks: ReactNode[] = [];
  let run: ParamField[] = [];
  const flush = () => {
    if (run.length === 0) return;
    blocks.push(
      <div key={`fields-${run[0].path}`} className="divide-y divide-border/60">
        {run.map((field) => (
          <FieldView key={field.path} field={field} ctx={ctx} siblings={nodes} parent={parent} />
        ))}
      </div>
    );
    run = [];
  };
  for (const node of shown) {
    if (node.kind === "field") run.push(node);
    else {
      flush();
      blocks.push(
        node.kind === "module" ? (
          <ModuleRow key={node.path} mod={node} ctx={ctx} depth={depth} listed />
        ) : (
          <SubGroup key={node.key} group={node} ctx={ctx} depth={depth + 1} />
        )
      );
    }
  }
  flush();
  return <div className="space-y-4">{blocks}</div>;
}

/**
 * A field, wired to the draft: a value goes to `custom_params` (and, for a dataset chosen from the
 * model input, to the copy it needs), and its copy to `forks`. `update` gets the new `custom_params`,
 * and the new forks only when they change too. The tree's own rows and the Period step's Spin-up
 * section both draw their fields with it, so a key is written, validated and reset one way.
 */
export function ParamFieldView({
  field,
  tree = null,
  custom,
  forks,
  datasetId,
  error,
  warning,
  highlight,
  advanced,
  showKeys,
  when,
  update,
}: {
  field: ParamField;
  /** The parameter tree, to drop the columns chosen of a table that a new file choice leaves (`chooseFile`). */
  tree?: ModelParameters | null;
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  datasetId: string;
  error?: string;
  warning?: string;
  showKeys?: boolean;
  when?: string | null;
  highlight?: string;
  advanced?: boolean;
  update: (next: CustomParams | null, forks?: DatasetFork[] | null) => void;
}) {
  return (
    <ParamFieldRow
      field={field}
      custom={custom}
      grid={hasCandidates(field) ? gridContext(tree, custom, field) : undefined}
      fork={forkAt(forks, field.path)}
      datasetId={datasetId}
      error={error}
      warning={warning}
      showKeys={showKeys}
      when={when}
      highlight={highlight}
      advanced={advanced}
      onChange={(value) => {
        if (isFileField(field)) {
          // a file is written with the file it is paired with (ADR 0047); a file field has no fork
          update(chooseFile(tree, custom, field, value));
          return;
        }
        if (field.type === "column") {
          update(setFieldValue(custom, field, value));
          return;
        }
        const next = chooseDataset(custom, forks, field, value);
        if (JSON.stringify(next.forks) === JSON.stringify(canonicalForks(forks))) update(next.custom);
        else update(next.custom, next.forks);
      }}
      onReset={() => {
        if (isFileField(field)) {
          update(resetFile(tree, custom, field));
          return;
        }
        const had = forkAt(forks, field.path) !== null;
        if (had) update(resetPath(custom, field.path), withoutFork(forks, field.path));
        else update(resetPath(custom, field.path));
      }}
      onForkChange={(fork) => update(custom, fork === null ? withoutFork(forks, field.path) : withFork(forks, fork))}
    />
  );
}

/** What a field that reads a dataset of a model input the run no longer uses says under its control. */
const orphanText = (row: DatasetRow): string =>
  `${row.candidate?.model_input?.name ?? "The dataset's model input"} is no longer one of this run's model inputs. ` +
  "Choose another dataset for it.";

/**
 * A field of the tree. A dataset the step presents as a row of its own (the river network, the climate forcing:
 * its name, time step, unit and, against the run period, its coverage) is one, with the picker that lists the
 * datasets and the copy of it the run may edit; an empty one of those is a line with the one button that
 * chooses it. Every other field is the tree's own row, a dataset or file among them chosen there, with a select.
 */
function FieldView({
  field,
  ctx,
  plain = false,
  siblings = [],
  parent = "",
}: {
  field: ParamField;
  ctx: Ctx;
  plain?: boolean;
  siblings?: readonly ParamNode[];
  parent?: string;
}) {
  const datasets = ctx.datasets;
  const row = datasets.rows.get(field.path);
  if (!plain && isMarked(field) && hasCandidates(field) && presentedAsRow(field, row)) {
    const error = ctx.errors[field.path];
    if (!row) {
      return (
        <ul>
          <EmptyDatasetRow
            path={field.path}
            title={rowTitle(field)}
            hint={SLOT_HINTS[field.path] ?? field.doc}
            required={field.required === true}
            message={error}
            onChoose={() => datasets.pick(field)}
          />
        </ul>
      );
    }
    return (
      <ul>
        <DatasetRowItem
          row={row}
          changed={row.changed && !datasets.fromCode}
          period={datasets.period}
          error={error}
          note={field.path === NETWORK_PATH ? datasets.networkNote : undefined}
          network={networkOfRows(datasets.rows)}
          onChange={() => datasets.pick(field)}
          onReset={() => datasets.reset(field)}
        >
          {field.forkable === true && isDataInit(row.value) && (
            <div className="mt-1.5">
              <DatasetForkPanel
                datasetId={ctx.datasetId}
                path={field.path}
                original={row.value}
                fork={forkAt(ctx.forks, field.path)}
                repair={field.candidates?.find((c) => c.value === row.value)?.repair ?? null}
                error={error}
                onChange={(fork) =>
                  ctx.update(ctx.custom, fork === null ? withoutFork(ctx.forks, field.path) : withFork(ctx.forks, fork))
                }
              />
            </div>
          )}
        </DatasetRowItem>
      </ul>
    );
  }
  return (
    <ParamFieldView
      field={field}
      tree={ctx.tree}
      custom={ctx.custom}
      forks={ctx.forks}
      datasetId={ctx.datasetId}
      error={ctx.errors[field.path]}
      warning={row?.orphan ? orphanText(row) : undefined}
      advanced={ctx.info.get(field)?.advanced || undefined}
      showKeys={ctx.showKeys}
      when={ctx.when(field, siblings, parent)}
      update={ctx.update}
    />
  );
}

/**
 * A group inside a step's card: not a disclosure but a small heading (the group's label, its help under it) over
 * what is in it, and what the step opens it with (`leads`). A group inside it is the same, one size smaller and a
 * little indented. `depth` is the heading's own depth (2 for the first inside a card).
 */
function SubGroup({ group, ctx, depth }: { group: ParamGroup; ctx: Ctx; depth: number }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className={cn(depth > 2 && "pl-3")}>
      <h4
        id={headingId}
        className={cn(
          "font-semibold text-foreground",
          depth > 2 ? "text-[13px] tracking-wide text-muted-foreground uppercase" : "text-[14px]"
        )}
      >
        {group.label}
      </h4>
      {group.doc && <p className="mt-0.5 text-[14px] leading-normal text-muted-foreground">{group.doc}</p>}
      <div className="mt-1.5 space-y-3">
        {ctx.leads[group.key]}
        <Level nodes={group.children} ctx={ctx} depth={depth} parent={group.key} />
      </div>
    </section>
  );
}

/** The fields the wizard can never change (the tree marks them not editable) and that are not part of a process: on a
 *  step of rows they are not drawn, since "More settings" would hold only locked lines nobody can use. */
function readOnlyPaths(nodes: readonly ParamNode[]): string[] {
  return nodes.flatMap((node) =>
    node.kind === "field" ? (isEditableField(node) || (node.forkable === true && isDataInit(node.current ?? "")) ? [] : [node.path]) : node.kind === "group" ? readOnlyPaths(node.children) : []
  );
}

/** Whether anything under the node is drawn here: a visible field or process, not one of the processes the step
 *  gathers at its end. */
function hasContent(node: ParamNode, ctx: Ctx): boolean {
  if (!ctx.info.get(node)?.visible || ctx.unavailable.has(node)) return false;
  if (node.kind === "field" && ctx.skip.has(node.path)) return false;
  return node.kind === "group" ? node.children.some((child) => hasContent(child, ctx)) : true;
}

/**
 * A top-level child of a step as a white card: the group's label and help, what the step opens it with
 * (`leads`), and its nodes. A node that is not in a group (a field or a process the tree puts straight under the
 * step) has a card without a title.
 */
function StepCard({ node, ctx, help }: { node: ParamNode; ctx: Ctx; help?: HelpSection }) {
  if (node.kind !== "group") {
    return hasContent(node, ctx) ? (
      <DraftSection help={help}>
        <Level nodes={[node]} ctx={ctx} depth={1} parent="" />
      </DraftSection>
    ) : null;
  }
  const lead = ctx.leads[node.key];
  if (!hasContent(node, ctx) && lead === undefined) return null;
  return (
    <DraftSection title={node.label} help={help}>
      {node.doc && <p className="text-sm leading-snug text-muted-foreground">{node.doc}</p>}
      {lead}
      <Level nodes={node.children} ctx={ctx} depth={1} parent={node.key} />
    </DraftSection>
  );
}

/** A process's help: the first sentence, which says what it simulates, and the rest (the WBM details) behind More. */
function ClampedText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const first = text.split(/(?<=[.!?])\s+/)[0] ?? text;
  const more = first.length < text.length;
  return (
    <div>
      <p className="text-[14px] leading-normal text-muted-foreground">{expanded || !more ? text : first}</p>
      {more && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className={cn(
            "inline-flex min-h-8 items-center rounded px-0.5 text-[13px] font-medium text-primary hover:underline",
            FOCUS_RING
          )}
        >
          {expanded ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}

/**
 * A process (a module of the init) as a row: its name, its init key and a state pill ("On",
 * "Switched on", "Switched off", "Off"), a "Changed" marker when the draft changes it, and a
 * switch. The switch is on while the module is on. On a module the snapshot has on and the tree
 * lets be switched off, turning it off writes `""` on the module's key. On a module the draft
 * switched off, turning it on is a Reset. On a module the snapshot has off, turning it on is
 * allowed when the backend says everything it requires can be chosen from the model input
 * (`switch_on`): its parameters appear, its required datasets to be chosen. Turning off a
 * module the draft switched on is a Reset: everything set of it goes, and the copies of its
 * datasets. The switch is disabled where none applies.
 *
 * While it is on, the module's own dataset (`Impervious`, `openWaterEvap`) and its settings are drawn
 * under it, in place; the dataset of a module the snapshot has on is the snapshot's, to be changed to another.
 */
function ModuleRow({
  mod,
  ctx,
  depth,
  listed = false,
}: {
  mod: ParamModule;
  ctx: Ctx;
  depth: number;
  listed?: boolean;
}) {
  const on = moduleIsOn(mod, ctx.custom, ctx.opened);
  const switchedOff = mod.state === "on" && !on;
  const switchedOn = isSwitchedOn(mod, ctx.custom, ctx.opened);
  const error = ctx.errors[mod.path];
  const changed = switchedOff || switchedOn || changedBelow(mod, ctx.custom, ctx.forks).length > 0;
  const status = on ? (switchedOn ? "Switched on" : "On") : switchedOff ? "Switched off" : "Off";
  // The dataset of a module that is itself one: chosen while the draft switches the module on, and, for a module
  // the snapshot has on, changed to another (its key keeps the module on; a block module is only switched off)
  const own =
    switchedOn || (on && mod.state === "on" && mod.candidates?.[0]?.kind !== "block") ? ownDatasetField(mod) : null;
  const hasSettings = on && mod.children.some((child) => ctx.info.get(child)?.visible);
  const toggleable = canToggleModule(mod, ctx.custom, ctx.opened);
  const panelId = useId();
  const changedCount = changedBelow(mod, ctx.custom, ctx.forks).length;
  const failed = hasErrorBelow(mod, ctx.errors);
  const [initiallyOpen] = useState(changedCount > 0);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const expandable = Boolean(own) || hasSettings;
  // Settings start closed; the draft's changes, a message from the backend, a module just switched on
  // and a search that finds something inside open them, and after that the person's own clicks decide.
  const open = expandable && (failed || (chosen ?? (initiallyOpen || switchedOn)));
  const settingCount = (ctx.info.get(mod)?.fields ?? 0) + (own ? 1 : 0);
  const summary = [count(settingCount, "setting"), changedCount > 0 ? `${changedCount} changed` : null]
    .filter(Boolean)
    .join(" · ");
  // A process that is off is one quiet line (no path, no help), and one that cannot be switched on says why
  // instead of having a switch.
  const compact = listed && !on;
  const reason = compact && !toggleable ? (mod.switch_on_reason ?? "Can't be switched on here.") : null;

  // a module with no category in the list is not shown while it is off: nothing can be chosen for it
  if (mod.switch_on_hidden === true && !on) return null;

  const toggle = (next: boolean) => {
    if (next) {
      if (switchedOff) ctx.update(resetPath(ctx.custom, mod.path));
      else if (mod.state === "off" && mod.switch_on) {
        setChosen(true);
        ctx.setOpened(mod.path, true);
        ctx.update(switchOnModule(ctx.custom, mod));
      }
    } else if (switchedOn) {
      ctx.setOpened(mod.path, false);
      updateBelow(ctx, resetModule(ctx.custom, mod), mod);
    } else if (on && mod.switch_off) {
      updateBelow(ctx, switchOffModule(ctx.custom, mod), mod);
    }
  };

  return (
    <div
      data-param-path={mod.path}
      data-changed={changed || undefined}
      className={cn(
        "rounded-xl border px-3.5",
        compact ? "py-2.5" : "py-3",
        changed ? "border-primary/50 bg-primary/[0.03]" : "border-border/70 bg-muted/20"
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[13px] font-medium text-muted-foreground">Process</span>
            <h4 className="text-[14px] font-semibold text-foreground">{mod.name}</h4>
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-[13px] font-semibold",
                on
                  ? switchedOn
                    ? "bg-primary/10 text-primary"
                    : "bg-success/10 text-success"
                  : switchedOff
                    ? "bg-primary/10 text-primary"
                    : "bg-muted text-muted-foreground"
              )}
            >
              {status}
            </span>
            {changed && !isCodeRef(ctx.datasetId) && (
              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[13px] font-semibold text-primary">
                Changed
              </span>
            )}
          </div>
          {!compact && ctx.showKeys && (
            <code className="block font-mono text-[13px] break-all text-muted-foreground">{mod.path}</code>
          )}
          {reason && <p className="text-[13px] leading-normal text-muted-foreground">{reason}</p>}
        </div>
        {!reason && (
          <span className="flex min-h-6 items-center pt-0.5">
            <SwitchBox aria-label={mod.name} checked={on} disabled={!toggleable} onChange={toggle} />
          </span>
        )}
      </div>
      {mod.doc && !compact && (
        <div className="mt-1.5">
          <ClampedText text={mod.doc} />
        </div>
      )}
      {error && <p className="mt-1.5 text-[13px] text-destructive">{error}</p>}
      {expandable && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={`${open ? "Hide" : "Show"} settings of ${mod.name}`}
          onClick={() => setChosen(!open)}
          className={cn(
            "mt-2 flex min-h-10 w-full items-center gap-1.5 rounded-md px-1 text-left text-[13px] text-muted-foreground hover:text-foreground sm:min-h-8",
            FOCUS_RING
          )}
        >
          <ChevronRight
            className={cn("size-4 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")}
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">{summary}</span>
          <span className="shrink-0 font-medium">{open ? "Hide settings" : "Show settings"}</span>
        </button>
      )}
      {open && (
        <div id={panelId} className="mt-1 space-y-4 border-t border-border/60 pt-1">
          {own && (
            <div className="divide-y divide-border/60">
              <FieldView field={own} ctx={ctx} plain />
            </div>
          )}
          {hasSettings && <Level nodes={mod.children} ctx={ctx} depth={depth} parent={mod.key} />}
        </div>
      )}
    </div>
  );
}

/**
 * The processes that an output variable turns on (the tree's derived modules, which have no init key): one line,
 * each marked On or Off, with no switch.
 */
function DerivedProcesses({ derived, variables }: { derived: readonly DerivedModule[]; variables: readonly string[] }) {
  const active = derived.filter((mod) => derivedModuleOn(mod, variables));
  const inactive = derived.filter((mod) => !active.includes(mod));
  return (
    <div data-derived-modules className="space-y-1.5">
      <p className="text-sm font-semibold text-foreground">Turned on by output variables</p>
      <ul className="flex flex-wrap gap-1.5">
        {[...active, ...inactive].map((mod) => {
          const on = active.includes(mod);
          return (
            <li
              key={mod.key}
              title={mod.doc ?? undefined}
              className={cn(
                "rounded-full px-2.5 py-0.5 text-[13px]",
                on ? "bg-success/10 font-medium text-success" : "bg-muted text-muted-foreground"
              )}
            >
              {mod.name}
              <span className="ml-1 font-semibold">{on ? "On" : "Off"}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The processes of a step that are off and cannot be switched on here, in one quiet disclosure ("2 processes
 * aren't available for this snapshot"). Opened, each is one line: its name and the reason the backend gives.
 */
function UnavailableProcesses({ modules }: { modules: readonly ParamModule[] }) {
  const panelId = useId();
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? false;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setChosen(!open)}
        className={cn(
          "flex min-h-10 items-center gap-1.5 rounded-md px-1 text-left text-[14px] font-medium text-muted-foreground hover:text-foreground sm:min-h-8",
          FOCUS_RING
        )}
      >
        <ChevronRight
          className={cn("size-4 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-90")}
          aria-hidden="true"
        />
        {modules.length === 1
          ? "1 process isn't available for this snapshot"
          : `${modules.length} processes aren't available for this snapshot`}
      </button>
      {open && (
        <ul id={panelId} className="mt-1 divide-y divide-border/60 rounded-xl border border-border/60 bg-muted/20">
          {modules.map((mod) => (
            <li key={mod.path} data-param-path={mod.path} className="px-3.5 py-2">
              <span className="block text-[14px] font-medium text-foreground">{mod.name}</span>
              {mod.switch_on_reason && (
                <span className="block text-[13px] leading-normal text-muted-foreground">{mod.switch_on_reason}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Set `custom` for a module's reset or switch-off, and drop the copies of the datasets below it
 *  (a module that is off, or back to the snapshot's, reads no dataset of the draft's). */
function updateBelow(ctx: Ctx, custom: CustomParams | null, mod: ParamModule) {
  const below = pathsBelow(mod);
  if (forkPaths(ctx.forks).some((path) => below.includes(path))) ctx.update(custom, withoutForks(ctx.forks, below));
  else ctx.update(custom);
}

/** Changes the tree has no field for (or no tree to say): shown as they are,
 *  each with a Remove, so a draft can always be cleaned up. */
function ExtraEntries({
  keys,
  ctx,
  title,
}: {
  keys: readonly string[];
  ctx: Pick<Ctx, "custom" | "forks" | "errors" | "update">;
  title: string;
}) {
  if (keys.length === 0) return null;
  return (
    <div className="space-y-1.5 rounded-[14px] bg-muted/70 px-3.5 py-3">
      <p className="text-[14px] font-semibold text-foreground">{title}</p>
      <ul className="space-y-1.5">
        {keys.map((key) => {
          const fork = forkAt(ctx.forks, key);
          return (
            <li key={key} className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <code className="block font-mono text-[13px] break-all text-foreground">
                  {fork && ctx.custom?.[key] === undefined
                    ? `${key}: ${forkSummary(fork)}`
                    : `${key} = ${ctx.custom?.[key] === "" ? "(switched off)" : ctx.custom?.[key]}`}
                </code>
                {ctx.errors[key] && <p className="text-[13px] text-destructive">{ctx.errors[key]}</p>}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Remove ${key}`}
                className="min-h-10 shrink-0 sm:min-h-8"
                onClick={() =>
                  fork
                    ? ctx.update(resetPath(ctx.custom, key), withoutFork(ctx.forks, key))
                    : ctx.update(resetPath(ctx.custom, key))
                }
              >
                Remove
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * "Reset all" for the section's own changes, above the cards: a small outline button at the right, which asks first.
 * Not drawn at all while the section has no change.
 */
function ResetAll({
  changed,
  onResetAll,
  fromCode = false,
  processes = true,
}: {
  /** How many parameters the draft changes. */
  changed: number;
  onResetAll: () => void;
  /** The step has processes of its own (modules): only then does the reset say what becomes of them. */
  processes?: boolean;
  /** The draft starts from a WBM code version: nothing of a snapshot to go back to. */
  fromCode?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  if (changed === 0) return null;
  return (
    <div className="flex justify-end">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="min-h-10 sm:min-h-8"
        onClick={() => setConfirming(true)}
      >
        <RotateCcw aria-hidden="true" />
        Reset all
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset all parameters of this step?</AlertDialogTitle>
            <AlertDialogDescription>
              {fromCode
                ? `${count(changed, "value")} will be cleared, and every parameter of this step goes back to WBM's default.${processes ? " Every process of this step goes off." : ""}`
                : `${count(changed, "change")} will be removed, and every parameter of this step goes back to the snapshot's value.${processes ? " Processes of this step return to how the snapshot has them." : ""}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-10 sm:min-h-9">Keep changes</AlertDialogCancel>
            <AlertDialogAction
              onClick={onResetAll}
              className={cn(
                buttonVariants({ variant: "outline" }),
                "min-h-10 border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive sm:min-h-9"
              )}
            >
              Reset all
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The help section a card of a step shows when the pointer or the focus is in it: its own when it has one, else the
 *  step's. */
const GROUP_HELP: Readonly<Record<string, HelpSection>> = {
  region: "region",
  period: "period",
  spinup: "spinup",
  output_variables: "variables",
  tracking: "tracking",
};
const STEP_HELP: Readonly<Record<string, HelpSection | undefined>> = {
  climate: "climate",
  land: "land",
  rivers_groundwater: "rivers",
  water_use: "water_use",
};

/** The changes the tree has no field for, and the backend's messages for keys that are neither in the draft nor in
 *  the tree: no step has a row for them, so the Review step lists them, each change with a Remove. */
export function UnplacedParameters({
  state,
  custom,
  forks = null,
  errors = {},
  onChange,
}: {
  state: ModelParametersState;
  custom: CustomParams | null;
  forks?: readonly DatasetFork[] | null;
  errors?: Record<string, string>;
  onChange: (custom: CustomParams | null, forks?: DatasetFork[] | null) => void;
}) {
  const known = state.status === "ready" ? indexByPath(state.tree) : null;
  const extraKeys = [...new Set([...Object.keys(custom ?? {}), ...forkPaths(forks)])].filter((key) => !known?.has(key));
  const strayErrors = Object.entries(errors).filter(
    ([path]) => !(custom && path in custom) && !forkAt(forks, path) && !known?.has(path)
  );
  if (extraKeys.length === 0 && strayErrors.length === 0) return null;
  return (
    <>
      <ExtraEntries
        keys={extraKeys}
        ctx={{ custom, forks, errors, update: onChange }}
        title={state.status === "ready" ? "Changes this snapshot's tree has no field for" : "This draft changes"}
      />
      {strayErrors.length > 0 && (
        <ul className="space-y-0.5 text-[13px] text-destructive">
          {strayErrors.map(([path, message]) => (
            <li key={path} className="break-words">
              <code className="font-mono">{path}</code>: {message}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The processes of a step that are off, cannot be switched on and have no change or message: found without
 *  going into a process. */
function unavailableIn(
  nodes: readonly ParamNode[],
  info: ReadonlyMap<ParamNode, NodeInfo>,
  input: FilterInput
): ParamNode[] {
  return nodes.flatMap((node): ParamNode[] => {
    if (node.kind === "module") return info.get(node)?.visible && isUnavailableModule(node, input) ? [node] : [];
    return node.kind === "group" ? unavailableIn(node.children, info, input) : [];
  });
}

/**
 * The tree's group for one step of the wizard (ADR 0052), drawn: a card for each group of the step, in the tree's
 * order, with its parameters, its datasets and its processes. Above the cards "Reset all" while the section has a
 * change (it asks first); at the end the processes that cannot be switched on, in one line. Advanced parameters are
 * hidden until the page's "Show advanced" is on (`useShowAdvanced`, ADR 0056), unless they hold a change, a copy or
 * a message. What is drawn under "More settings in this section" opens when the page asks to reveal one of its keys.
 *
 * Every change is `custom_params[init key path] = text` (`onChange` gets the new whole object, or null for none): a
 * field's value, `""` for a process switched off. A value that equals the snapshot's is not kept. Reset takes a key
 * out. A dataset or file is chosen on its own row; the river network and the climate forcing are rows with the
 * dataset's coverage against the run period (`period`) and a picker. The keys of the other steps are not this
 * section's: "Reset all" and the changed count leave them alone.
 *
 * `errors` is the backend's message by key path (`invalid_custom_params`) and `error` its message for the whole
 * set. Where the tree could not be read the step says so and offers Retry. `leads` puts something above the
 * parameters of a group of the step (the run period's dates above its calendar); `hidden` leaves fields out (the
 * form of the air temperature a draft from a WBM code version did not choose).
 */
export function ModelParametersSection({
  state,
  step,
  datasetId = "",
  custom,
  forks = null,
  errors = {},
  error = null,
  onChange,
  onRetry,
  variables,
  listed = [],
  period = null,
  estimate = null,
  leads,
  hidden,
  help,
  rows: rowsRequested = false,
  slots,
  locked,
  part,
}: {
  state: ModelParametersState;
  /** The key of the top-level group this draws: a step of the wizard. */
  step: string;
  /** The snapshot, which the Edit dataset panel reads the original datasets of. */
  datasetId?: string;
  custom: CustomParams | null;
  /** The datasets the draft edits as the run's own copy (ADR 0039), by field. */
  forks?: readonly DatasetFork[] | null;
  errors?: Record<string, string>;
  error?: string | null;
  /** The new `custom_params`; a second argument only when the forks change with them (a
   *  dataset's copy is made, kept or dropped), else `undefined` and the forks stay. */
  onChange: (custom: CustomParams | null, forks?: DatasetFork[] | null) => void;
  onRetry?: () => void;
  /** The draft's output variables: the derived processes they turn on (Outputs). */
  variables?: readonly string[];
  /** The run's list of model inputs now, for the datasets that are rows. */
  listed?: readonly string[];
  /** The draft's run period, for the coverage of a dataset row. */
  period?: Period | null;
  /** The estimate the checks gave for the draft as it stands (ADR 0048): the note on a changed river network. */
  estimate?: ComputeEstimate | null;
  leads?: Readonly<Record<string, ReactNode>>;
  hidden?: ReadonlySet<string>;
  /** The step's help section, for the first card. */
  help?: HelpSection;
  /** Draw the parameters a researcher looks for first as rows with drawers (ADR 0054), and the rest of the section's
   *  parameters behind "More settings in this section". Only the steps `STEP_ROWS` names have rows. */
  rows?: boolean;
  /** Rows the step draws itself, by id (the run period), placed where `STEP_ROWS` puts them. */
  slots?: Readonly<Record<string, ReactNode>>;
  /** Rows that cannot be edited yet, by id, with the reason. */
  locked?: Readonly<Record<string, string>>;
  /** Where the step is two sections of the page (`region_period`: Where and When), which of them this draws. The first
   *  ("where") also holds the rest of the group (Reset all, More settings, the notes); "when" is only its rows. */
  part?: RowPart;
}) {
  const tree = state.status === "ready" ? state.tree : null;
  const group = tree ? stepGroup(tree.groups, step) : null;
  const [chosenForms, setChosenForms] = useState<Readonly<Record<string, string>>>({});
  const [opened, setOpenedSet] = useState<ReadonlySet<string>>(new Set());
  const showEnv: ShowEnv = { tree, custom, opened, chosen: chosenForms };
  const kept = group ? withoutPaths(group.children, hidden) : [];
  const nodes: ParamNode[] = group ? pruneInapplicable(kept, showEnv, errors, group.key) : [];
  // the keys this section answers for: its group's, less what the page draws elsewhere (`hidden`)
  const ownPaths = new Set(kept.flatMap(pathsBelow));
  /** Whether a key of the draft belongs to this step. */
  // Where the step is two sections, the first one's "Reset all" is not the second's: the rows of the other part
  // (the spin-up in When) are shown in the other step, and are left alone here.
  const otherPart = new Set(
    part === undefined
      ? []
      : (STEP_ROWS[step] ?? []).flatMap((spec) => {
          if (!("part" in spec) || spec.part === undefined || spec.part === part) return [];
          return spec.kind === "dataset" || spec.kind === "choice" ? [spec.path] : spec.kind === "fields" ? [...spec.paths] : [];
        })
  );
  const owns = (path: string) => ownPaths.has(path) && !otherPart.has(path);
  const changed = new Set([...Object.keys(custom ?? {}), ...forkPaths(forks)].filter(owns)).size;
  const { showAdvanced } = useShowAdvanced();
  const setOpened = (path: string, on: boolean) =>
    setOpenedSet((prev) => {
      const next = new Set(prev);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });
  const input: FilterInput = {
    query: "",
    filter: "all",
    showAdvanced,
    custom,
    forks,
    errors,
    opened,
  };
  const info = analyzeTree(nodes, input);
  const unavailable = unavailableIn(nodes, info, input);

  // The datasets the step shows as rows of their own: the river network and the climate forcing.
  const fromCode = isCodeRef(datasetId);
  const rows = datasetRows(tree, custom, listed);
  const { pick, reset, picker } = useDatasetPicker({
    tree,
    rows,
    listed,
    custom,
    forks,
    period,
    datasetId,
    eyebrow: SETTINGS_SECTIONS.find((section) => section.id === (part ?? sectionOfStep(step as DraftStep)))?.label,
    helpOf: (field) => rowHelp(step, field.path),
    // a draft from a WBM code version has nothing of a snapshot to go back to: a choice is a choice, not a change
    changedOf: fromCode ? () => false : undefined,
    onChange: ({ custom: next, forks: nextForks }) => onChange(next, nextForks),
  });
  // a code basis has no snapshot to change the network of: its note says how the run is sized, once a network is chosen
  const networkNote = fromCode
    ? rows.some((r) => r.field.path === NETWORK_PATH && (r.value ?? "") !== "")
      ? NETWORK_CODE_NOTE
      : undefined
    : networkChanged(rows)
      ? estimate?.basis === "scaled_network"
        ? NETWORK_SCALED_NOTE
        : NETWORK_NOTE
      : undefined;
  const mixed = step === "climate" ? mixedProducts(rows) : null;

  // the choice between the forms of a block (soil water, air temperature) while nothing of it is set
  const formLeads: Record<string, ReactNode> = {};
  const walkForms = (list: readonly ParamNode[]) => {
    for (const n of list) {
      if (n.kind === "module") continue;
      if (n.kind !== "group") continue;
      const spec = FORMS[n.key];
      if (
        spec &&
        n.key !== "source_water_by_land_area" &&
        offeredForms(spec).length > 1 &&
        formUnset(spec, showEnv) &&
        !(leads && n.key in leads)
      ) {
        formLeads[n.key] = (
          <FormChoice
            spec={spec}
            value={formOf(spec, showEnv, n.key)}
            onChange={(value) => setChosenForms((prev) => ({ ...prev, [n.key]: value }))}
          />
        );
      }
      walkForms(n.children);
    }
  };
  walkForms(nodes);

  const rowsOn = rowsRequested && hasRows(step);
  const fieldMap = new Map(allFields(nodes).map((field) => [field.path, field]));
  const consumedLeads = rowsOn ? rowLeads(step) : new Set<string>();
  const allLeads = { ...formLeads, ...leads };
  const ctx: Ctx = {
    tree,
    custom,
    forks,
    datasetId,
    errors,
    update: onChange,
    opened,
    setOpened,
    info,
    input,
    unavailable: new Set(unavailable),
    datasets: {
      rows: new Map(rows.map((r) => [r.field.path, r])),
      period,
      networkNote,
      fromCode,
      pick,
      reset,
    },
    skip: rowsOn ? new Set([...drawnPaths(step, fieldMap), ...readOnlyPaths(nodes)]) : new Set<string>(),
    leads: Object.fromEntries(Object.entries(allLeads).filter(([key]) => !consumedLeads.has(key))),
    showKeys: showAdvanced,
    when: (field, siblings, parent) => {
      if (!field.show_if) return null;
      const scope = scopeOf(siblings, showEnv, parent);
      return showAdvanced ? `Applies when ${field.show_if}` : describeShowIf(field.show_if, scope);
    },
  };
  const eyebrow = SETTINGS_SECTIONS.find((section) => section.id === (part ?? sectionOfStep(step as DraftStep)))?.label ?? "";
  // the second part of a step is only its rows: the rest of the group is drawn once, with the first
  const restHere = part !== "when";
  const rowItems = rowsOn
    ? stepRowItems({
        step,
        eyebrow,
        tree,
        custom,
        forks,
        datasetId,
        errors,
        update: onChange,
        showEnv,
        fields: fieldMap,
        visible: (field) => info.get(field)?.visible === true,
        narrowed: false,
        datasets: { ...ctx.datasets },
        leads: allLeads,
        slots,
        locked,
        part,
      } satisfies RowsContext)
    : [];
  const resetAll = () => {
    setOpenedSet(new Set());
    // Only this step's keys: the other steps' are not its to reset.
    const kept = Object.fromEntries(Object.entries(custom ?? {}).filter(([path]) => !owns(path)));
    const keptForks = (forks ?? []).filter((fork) => !owns(fork.path));
    onChange(Object.keys(kept).length > 0 ? kept : null, keptForks.length > 0 ? keptForks : null);
  };

  if (!restHere && state.status !== "ready") return null;
  if (state.status === "loading") {
    return (
      <DraftSection help={help}>
        <div role="status" aria-busy="true" className="space-y-3">
          <span className="sr-only">Loading the parameters…</span>
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </DraftSection>
    );
  }
  if (state.status !== "ready") {
    return (
      <DraftSection help={help}>
        <div role="status" className="space-y-2 text-sm text-muted-foreground">
          <p>
            {state.status === "unavailable"
              ? "The parameters can't be shown right now: this snapshot's init could not be read. You can still set everything else and submit."
              : state.message}
          </p>
          {onRetry && state.status === "error" && (
            <Button type="button" variant="outline" size="sm" className="min-h-10 sm:min-h-8" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      </DraftSection>
    );
  }
  if (!group) return null;

  const cards = nodes.map((node) => (
    <StepCard
      key={node.kind === "group" ? node.key : node.path}
      node={node}
      ctx={ctx}
      help={(node.kind === "group" ? GROUP_HELP[node.key] : undefined) ?? STEP_HELP[step]}
    />
  ));
  const derived = state.tree.derived_modules ?? [];
  // what the cards under "More settings" draw (not the rows, which are drawn above it): a reveal request for one of
  // these keys opens it
  const morePaths = new Set(
    nodes.flatMap((node) => (hasContent(node, ctx) ? pathsBelow(node) : [])).filter((path) => !ctx.skip.has(path))
  );
  const hasHeader = restHere && (error || mixed);
  return (
    <>
      <div {...(restHere ? draftField("custom") : {})} className="space-y-4">
        {hasHeader && (
          <DraftSection help={help}>
            {error && <p className="text-[13px] text-destructive">{error}</p>}
            {mixed && (
              <p role="status" className="flex items-start gap-1.5 text-[13px] text-muted-foreground">
                <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Precipitation comes from {mixed.precipitation} and air temperature from {mixed.temperature}. A run
                  usually takes both from the same climate product.
                </span>
              </p>
            )}
          </DraftSection>
        )}
        {restHere && <ResetAll changed={changed} onResetAll={resetAll} fromCode={fromCode} processes={allModules(nodes).length > 0} />}
        {rowItems.length > 0 && <SettingsCard label={`${eyebrow} settings`}>{rowItems}</SettingsCard>}
        {!restHere ? null : rowItems.length > 0 || (rowsOn && part !== undefined) ? (
          nodes.some((node) => hasContent(node, ctx)) && (
            <MoreSettings attention={needsLook(nodes, ctx)} paths={morePaths}>
              {cards}
            </MoreSettings>
          )
        ) : (
          cards
        )}
        {restHere && step === "outputs" && derived.length > 0 && variables !== undefined && (
          <DraftSection>
            <DerivedProcesses derived={derived} variables={variables} />
          </DraftSection>
        )}
        {restHere && unavailable.length > 0 && (
          <DraftSection>
            <UnavailableProcesses modules={unavailable as ParamModule[]} />
          </DraftSection>
        )}
      </div>
      {picker}
    </>
  );
}

/** Whether something drawn under `nodes` has a change, a message from the backend or an input still to choose: the
 *  reason "More settings in this section" opens by itself. */
function needsLook(nodes: readonly ParamNode[], ctx: Ctx): boolean {
  return nodes.some((node) => {
    if (!hasContent(node, ctx)) return false;
    if (node.kind === "group") return needsLook(node.children, ctx);
    if (node.kind === "module") {
      return isModuleChanged(node, ctx.custom, ctx.forks, ctx.opened) || hasErrorBelow(node, ctx.errors);
    }
    const empty = (effectiveValue(node, ctx.custom) ?? "").trim() === "";
    return (
      isFieldChanged(node, ctx.custom, ctx.forks) ||
      node.path in ctx.errors ||
      (node.required === true && hasCandidates(node) && empty)
    );
  });
}
