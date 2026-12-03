"use client";

import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { CoverageView } from "@/components/workspace/coverage-bar";
import { DatasetForkPanel, isDataInit } from "@/components/workspace/model-parameters/dataset-fork-panel";
import { RowPill } from "@/components/workspace/setting-row";
import { SettingDrawer } from "@/components/workspace/setting-drawer";
import { cn } from "@/lib/utils";
import {
  addsNote,
  candidateGroups,
  NETWORK_PATH,
  pickerTitle,
  snapshotDatasetName,
  type ForkEdit,
} from "@/lib/workspace/dataset-choices";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import {
  coveringFirst,
  declaresLonger,
  describeCoverageMeta,
  regionName,
  rowTitle,
  sharedAxis,
  validPeriod,
  type Period,
} from "@/lib/workspace/data-view";
import type { HelpSection } from "@/lib/workspace/wizard-help";
import { isFileField, type DatasetCandidate, type ParamField } from "@/lib/workspace/model-parameters";

/** What the staged choice is: one of the listed datasets, or a constant typed for a field that takes a number. */
type Choice = { kind: "dataset"; value: string } | { kind: "constant"; text: string };

const isNumber = (text: string): boolean => text.trim() !== "" && Number.isFinite(Number(text));

/** The choice a field starts the drawer with: what it reads now. */
function initialChoice(field: ParamField, value: string): Choice {
  const listed = (field.candidates ?? []).some((c) => c.value === value);
  return field.edit_as === "number" && !listed && isNumber(value)
    ? { kind: "constant", text: value }
    : { kind: "dataset", value };
}

/**
 * The choice of a dataset for a field (ADR 0046, ADR 0054): a drawer over the right edge that lists the published
 * datasets of the field's subcategory, grouped by the model input that holds them, the inputs the run uses first, and
 * within a group the datasets that cover the run period before those that do not. Each is a card with its name, badges
 * (In this snapshot, Longer declared period), its time step, unit and declared period ("Daily · mm/day · declares
 * 2000–2015"), that period as a bar against the run period on one axis for every card, and the file it is read from.
 * A dataset of an input the run does not use yet says that choosing it adds that input. The river network is chosen as
 * a region ("Choose a region"). A dataset WBM cannot read is listed, greyed, with its reason; one only a copy can use
 * says what the copy repairs. A field that takes a number also offers a constant.
 *
 * Choosing is staged: a card is selected, and Apply (`onChoose`) is what changes the draft; Cancel, the close button and
 * Escape discard. Where the draft changed the field, the snapshot's own dataset is one button away. A dataset that is a
 * data `.init` can be copied for the run and its values edited (Edit dataset, `DatasetForkPanel`), also staged.
 */
export function DatasetPicker({
  field,
  value,
  listed,
  changed,
  copied,
  period = null,
  datasetId = "",
  fork = null,
  eyebrow,
  help,
  onChoose,
  onClose,
}: {
  /** The field being chosen for; null keeps the drawer closed. */
  field: ParamField | null;
  /** What the field reads in this draft. */
  value: string;
  /** The run's list of model inputs: the inputs it uses are linked. */
  listed: readonly string[];
  /** The draft changed the field: the snapshot's own dataset can be taken back. */
  changed: boolean;
  /** The draft has a copy of the dataset the field reads (Edit dataset): a choice of another one drops it. */
  copied: boolean;
  /** The draft's run period, which a dataset's coverage is shown against. */
  period?: Period | null;
  /** The snapshot (or code version) the Edit dataset panel reads the original dataset of. */
  datasetId?: string;
  /** The draft's own copy of the dataset the field reads. */
  fork?: DatasetFork | null;
  /** The section the field is in, above the title. */
  eyebrow?: string;
  /** What the wizard's help panel shows while focus is in the drawer. */
  help?: HelpSection;
  /** Apply: the value chosen (a constant's text), the copy as it was edited, and whether it is the way back to the snapshot's. */
  onChoose: (value: string, fork: ForkEdit, reset: boolean) => void;
  onClose: () => void;
}) {
  if (!field) return null;
  return (
    <PickerBody
      key={field.path}
      field={field}
      value={value}
      listed={listed}
      changed={changed}
      copied={copied}
      period={period}
      datasetId={datasetId}
      fork={fork}
      eyebrow={eyebrow}
      help={help}
      onChoose={onChoose}
      onClose={onClose}
    />
  );
}

function PickerBody({
  field,
  value,
  listed,
  changed,
  copied,
  period,
  datasetId,
  fork,
  eyebrow,
  help,
  onChoose,
  onClose,
}: Omit<React.ComponentProps<typeof DatasetPicker>, "field" | "period" | "datasetId" | "fork"> & {
  field: ParamField;
  period: Period | null;
  datasetId: string;
  fork: DatasetFork | null;
}) {
  const name = useId();
  const [choice, setChoice] = useState<Choice>(() => initialChoice(field, value));
  const [reset, setReset] = useState(false);
  const [forkEdit, setForkEdit] = useState<ForkEdit>({ edited: false });

  const groups = candidateGroups(field, listed).map((g) => ({
    ...g,
    candidates: coveringFirst(g.candidates, period),
  }));
  // One time axis for every bar, so their coverages can be compared at a glance.
  const axis = sharedAxis(
    groups.flatMap((g) => g.candidates.map((c) => c.temporal_coverage)),
    period
  );
  const own = (field.candidates ?? []).find((c) => c.current === true) ?? null;
  const isRegion = field.path === NETWORK_PATH;
  // What a candidate is called in the list: a river network by its region.
  const nameOf = (candidateName: string) => (isRegion ? regionName(candidateName) : candidateName);

  const chosen = choice.kind === "dataset" ? choice.value : choice.text.trim();
  const candidate = (field.candidates ?? []).find((c) => c.value === chosen) ?? null;
  const dirty = reset || forkEdit.edited || chosen !== value;
  const ready = choice.kind === "constant" ? isNumber(choice.text) : chosen !== "";
  // The copy shown is the one of the dataset selected: a copy belongs to the dataset it was made of.
  const stagedFork = forkEdit.edited ? forkEdit.fork : fork;
  const shownFork = stagedFork !== null && stagedFork.original === chosen ? stagedFork : null;
  const forkable = field.forkable === true && !isFileField(field) && choice.kind === "dataset" && isDataInit(chosen);

  const select = (next: Choice) => {
    setChoice(next);
    setReset(false);
  };
  const toSnapshot = () => {
    const snapshotValue = own?.value ?? field.current ?? "";
    setChoice(initialChoice(field, snapshotValue));
    setReset(true);
    setForkEdit({ edited: false });
  };

  return (
    <SettingDrawer
      eyebrow={eyebrow}
      help={help}
      title={pickerTitle(field)}
      subtitle={field.path}
      returnTo={field.path}
      description={
        isRegion
          ? "The published river networks. Another region builds its own spool on the first run and needs other compute."
          : `${isFileField(field) ? "Published files of the same kind" : "Published datasets of the same kind"}${
              field.unit ? ` in ${field.unit}` : ""
            }, from every model input in the repository.`
      }
      canApply={dirty && ready}
      onApply={() => onChoose(chosen, forkEdit, reset)}
      onClose={onClose}
    >
      {validPeriod(period) && (
        <p className="rounded-xl bg-muted/60 px-4 py-3 text-[13px] leading-normal text-foreground">
          Your run: <span className="font-semibold">{period.start} → {period.end}</span>.
          {!isFileField(field) && " The darker mark on each bar is your run period."}
        </p>
      )}
      {changed && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/60 px-4 py-3 text-[13px]">
          <span className="min-w-0 break-words">
            Snapshot&apos;s own: <span className="font-semibold">{nameOf(snapshotDatasetName(field))}</span>
          </span>
          <button
            type="button"
            onClick={toSnapshot}
            className="inline-flex min-h-10 items-center rounded-lg border bg-card px-3 text-[13px] font-medium outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8"
          >
            Use the snapshot&apos;s dataset
          </button>
        </div>
      )}
      {copied && (
        <p className="text-xs text-warning">
          This field has a copy of the dataset it reads now (Edit dataset). Choosing another dataset drops the copy.
        </p>
      )}
      <div role="radiogroup" aria-label={rowTitle(field)} className="space-y-5">
        {groups.map((group) => (
          <section key={group.input.id} aria-label={group.input.name} className="space-y-2">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {group.input.name}
              {group.input.category && !group.input.name.toLowerCase().includes(group.input.category.toLowerCase())
                ? ` · ${group.input.category}`
                : ""}
              <span className="ml-1.5 font-normal tracking-normal normal-case">
                {group.linked ? "used by this run" : "not used by this run yet"}
              </span>
            </h3>
            <ul className="space-y-2">
              {group.candidates.map((c) => (
                <CandidateCard
                  key={c.value}
                  c={c}
                  title={nameOf(c.name)}
                  group={name}
                  selected={choice.kind === "dataset" && choice.value === c.value}
                  inDraft={changed && c.value === value}
                  longer={declaresLonger(c, own)}
                  adds={group.linked ? null : addsNote(group.input)}
                  fallbackUnit={field.unit}
                  period={period}
                  axis={axis}
                  onSelect={() => select({ kind: "dataset", value: c.value })}
                />
              ))}
            </ul>
          </section>
        ))}
        {field.edit_as === "number" && (
          <ConstantCard
            group={name}
            selected={choice.kind === "constant"}
            text={choice.kind === "constant" ? choice.text : ""}
            label={field.label}
            unit={field.unit}
            onSelect={() => select({ kind: "constant", text: "" })}
            onType={(text) => select({ kind: "constant", text })}
          />
        )}
      </div>
      {groups.length === 0 && field.edit_as !== "number" && (
        <p className="text-sm text-muted-foreground">No published dataset of this kind is available for {rowTitle(field)}.</p>
      )}
      {forkable && (
        <div className="space-y-2.5 border-t pt-4">
          <p className="text-[13px] font-semibold text-muted-foreground">For init writers</p>
          <DatasetForkPanel
            key={chosen}
            datasetId={datasetId}
            path={field.path}
            original={chosen}
            fork={shownFork}
            repair={candidate?.repair ?? null}
            onChange={(next) => setForkEdit({ edited: true, fork: next })}
          />
        </div>
      )}
    </SettingDrawer>
  );
}

function CandidateCard({
  c,
  title,
  group,
  selected,
  inDraft,
  longer,
  adds,
  fallbackUnit,
  period,
  axis,
  onSelect,
}: {
  c: DatasetCandidate;
  title: string;
  group: string;
  selected: boolean;
  inDraft: boolean;
  longer: boolean;
  adds: string | null;
  fallbackUnit: string | null;
  period: Period | null;
  axis: Period | null;
  onSelect: () => void;
}) {
  const id = useId();
  const unusable = c.disabled !== null;
  const declared = c.temporal_coverage ? describeCoverageMeta(c, fallbackUnit).replace(" · covers ", " · declares ") : describeCoverageMeta(c, fallbackUnit);
  const meta = [declared, c.model_input?.name].filter((part) => part && part !== "").join(" · ");
  return (
    <li>
      <label
        title={c.disabled ?? undefined}
        className={cn(
          "flex w-full min-w-0 cursor-pointer items-start gap-3 rounded-2xl border-[1.5px] px-4 py-3.5 transition-colors has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50 motion-reduce:transition-none",
          selected ? "border-primary bg-primary/[0.04]" : "border-border hover:bg-accent",
          unusable && "cursor-not-allowed opacity-60 hover:bg-transparent"
        )}
      >
        <input
          type="radio"
          name={group}
          checked={selected}
          disabled={unusable}
          aria-labelledby={`${id}-name`}
          aria-describedby={`${id}-meta`}
          onChange={onSelect}
          className="mt-0.5 size-[18px] shrink-0 accent-primary"
        />
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span id={`${id}-name`} className="text-sm leading-snug font-semibold break-words text-foreground">
              {title}
            </span>
            {c.current === true && <RowPill tone="was">In this snapshot</RowPill>}
            {inDraft && c.current !== true && <RowPill tone="was">In this draft</RowPill>}
            {longer && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs leading-none font-semibold text-muted-foreground">
                Longer declared period
              </span>
            )}
          </span>
          <span id={`${id}-meta`} className="block text-xs leading-normal text-muted-foreground">
            {meta}
          </span>
          <CoverageView coverage={c.temporal_coverage} period={period} axis={axis} className="pt-0.5" />
          <code className="block font-mono text-xs leading-snug break-all text-muted-foreground">{c.value}</code>
          {adds && <span className="block text-xs font-medium text-primary">{adds}</span>}
          {c.repair && !unusable && <span className="block text-xs text-muted-foreground">{c.repair}</span>}
          {unusable && <span className="block text-xs text-destructive">{c.disabled}</span>}
        </span>
      </label>
    </li>
  );
}

/** A field that takes a number is also given a constant: one value for every grid cell. */
function ConstantCard({
  group,
  selected,
  text,
  label,
  unit,
  onSelect,
  onType,
}: {
  group: string;
  selected: boolean;
  text: string;
  label: string;
  unit: string | null;
  onSelect: () => void;
  onType: (text: string) => void;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-2xl border-[1.5px] px-4 py-3.5",
        selected ? "border-primary bg-primary/[0.04]" : "border-border"
      )}
    >
      <input
        type="radio"
        name={group}
        checked={selected}
        aria-labelledby={`${id}-name`}
        onChange={onSelect}
        className="mt-0.5 size-[18px] shrink-0 accent-primary"
      />
      <div className="min-w-0 flex-1 space-y-2">
        <p id={`${id}-name`} className="text-sm leading-snug font-semibold text-foreground">
          A constant
        </p>
        <p className="text-xs leading-normal text-muted-foreground">One number{unit ? ` in ${unit}` : ""} replaces the dataset everywhere.</p>
        <Input
          type="number"
          inputMode="decimal"
          step="any"
          placeholder="Constant"
          aria-label={`${label}, a constant`}
          value={text}
          className="h-10 rounded-lg font-mono md:text-sm"
          onFocus={() => !selected && onSelect()}
          onChange={(e) => onType(e.target.value)}
        />
      </div>
    </div>
  );
}


