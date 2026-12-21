"use client";

import { useId, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { CoverageThumbnail } from "@/components/repository/coverage-thumbnail";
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
import {
  candidateRefs,
  coverageMark,
  gridLabel,
  gridMarks,
  judgesCoverage,
  refKey,
  type CellSize,
  type CoverageState,
  type DatasetRef,
  type GridPeer,
} from "@/lib/workspace/dataset-coverage";
import { forksHaveProblems, type DatasetFork } from "@/lib/workspace/dataset-forks";
import { useDatasetCoverage } from "@/lib/workspace/use-dataset-coverage";
import {
  coverageYears,
  coveringFirst,
  declaresLonger,
  describeCoverageMeta,
  regionName,
  rowTitle,
  type Period,
} from "@/lib/workspace/data-view";
import type { HelpSection } from "@/lib/workspace/wizard-help";
import { isFileField, numberProblem, withLeadingZero, type DatasetCandidate, type ParamField } from "@/lib/workspace/model-parameters";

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
 * 2000–2015"), that period as a bar against the run period (the same bar as the row's), and the file it is read from.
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
  network = null,
  peers = [],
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
  /** The draft's river network: a dataset that covers a smaller area than it is marked in the list. Null: no mark. */
  network?: DatasetRef | null;
  /** The datasets the other fields of this field's same-grid group read now: a candidate of another grid is marked. */
  peers?: readonly GridPeer[];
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
      network={network}
      peers={peers}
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
  network,
  peers,
  eyebrow,
  help,
  onChoose,
  onClose,
}: Omit<React.ComponentProps<typeof DatasetPicker>, "field" | "period" | "datasetId" | "fork" | "network" | "peers"> & {
  field: ParamField;
  period: Period | null;
  datasetId: string;
  fork: DatasetFork | null;
  network: DatasetRef | null;
  peers: readonly GridPeer[];
}) {
  const name = useId();
  const [choice, setChoice] = useState<Choice>(() => initialChoice(field, value));
  const [reset, setReset] = useState(false);
  const [forkEdit, setForkEdit] = useState<ForkEdit>({ edited: false });

  const groups = candidateGroups(field, listed).map((g) => ({
    ...g,
    candidates: coveringFirst(g.candidates, period),
  }));
  const own = (field.candidates ?? []).find((c) => c.current === true) ?? null;
  const isRegion = field.path === NETWORK_PATH;
  // where each dataset lies over the draft's river network, asked once per dataset and kept (a dataset has no extent in
  // its metadata, so the backend reads its first file's header)
  // (and the size of its cells, which is also asked for the datasets the same-grid peers read)
  const asked = [...candidateRefs(field.candidates ?? []), ...peers.map((p) => p.ref)];
  const infos = useDatasetCoverage(network, asked, field.path !== NETWORK_PATH);
  const judges = judgesCoverage(field);
  const infoOf = (c: DatasetCandidate) =>
    c.model_input ? infos[refKey({ model_input_id: c.model_input.id, value: c.value })] : undefined;
  // What a candidate is called in the list: a river network by its region.
  const nameOf = (candidateName: string) => (isRegion ? regionName(candidateName) : candidateName);
  // two options with one name are told apart in the title line: by the years they cover, else by their model input
  const all = groups.flatMap((g) => g.candidates);
  const tagOf = (c: DatasetCandidate): string | null => {
    const twins = all.filter((o) => o !== c && nameOf(o.name) === nameOf(c.name));
    if (twins.length === 0) return null;
    const years = coverageYears(c.temporal_coverage);
    return years && !twins.some((o) => coverageYears(o.temporal_coverage) === years) ? years : (c.model_input?.name ?? years);
  };

  const chosen = choice.kind === "dataset" ? choice.value : choice.text.trim();
  const candidate = (field.candidates ?? []).find((c) => c.value === chosen) ?? null;
  const dirty = reset || forkEdit.edited || chosen !== value;
  const constantProblem = choice.kind === "constant" ? numberProblem(field, choice.text) : null;
  const ready = choice.kind === "constant" ? isNumber(choice.text) && constantProblem === null : chosen !== "";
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
      applyLabel={isRegion ? "Use this region" : isFileField(field) ? "Use this file" : "Use this dataset"}
      canApply={dirty && ready && !forksHaveProblems(shownFork ? [shownFork] : null)}
      onApply={() => onChoose(chosen, forkEdit, reset)}
      onClose={onClose}
    >
      {changed && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/60 px-4 py-3 text-[14px]">
          <span className="min-w-0 break-words">
            Snapshot&apos;s own: <span className="font-semibold">{nameOf(snapshotDatasetName(field))}</span>
          </span>
          <button
            type="button"
            onClick={toSnapshot}
            className="inline-flex min-h-10 items-center rounded-lg border bg-card px-3 text-[14px] font-medium outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8"
          >
            Use the snapshot&apos;s dataset
          </button>
        </div>
      )}
      {copied && (
        <p className="text-[13px] text-warning">
          This field has a copy of the dataset it reads now (Edit dataset). Choosing another dataset drops the copy.
        </p>
      )}
      <div role="radiogroup" aria-label={rowTitle(field)} className="space-y-5">
        {groups.map((group) => (
          <section key={group.input.id} aria-label={group.input.name} className="space-y-2">
            <h3 className="text-[13px] font-semibold tracking-wide text-muted-foreground uppercase">
              {group.input.name}
              {group.input.category && !group.input.name.toLowerCase().includes(group.input.category.toLowerCase())
                ? ` · ${group.input.category}`
                : ""}
              {!group.linked && (
                <span className="ml-1.5 font-normal tracking-normal normal-case">not used by this run yet</span>
              )}
            </h3>
            <ul className="space-y-2">
              {group.candidates.map((c) => (
                <CandidateCard
                  key={c.value}
                  c={c}
                  title={nameOf(c.name)}
                  tag={tagOf(c)}
                  group={name}
                  map={isRegion}
                  selected={choice.kind === "dataset" && choice.value === c.value}
                  inDraft={changed && c.value === value}
                  longer={declaresLonger(c, own)}
                  coverage={judges ? infoOf(c)?.state : undefined}
                  cell={infoOf(c)?.cell ?? null}
                  gridMarks={gridMarks(infoOf(c)?.cell, peers, infos)}
                  adds={group.linked ? null : addsNote(group.input)}
                  fallbackUnit={field.unit}
                  period={period}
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
            problem={choice.kind === "constant" && choice.text.trim() !== "" ? constantProblem : null}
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

/** The size of a dataset's cells, as a small chip ("6 arc-min"). */
export function GridChip({ cell }: { cell: CellSize }) {
  return (
    <span
      data-grid={gridLabel(cell)}
      className="rounded-full bg-muted px-2 py-0.5 text-[13px] leading-none font-semibold text-muted-foreground"
    >
      {gridLabel(cell)}
    </span>
  );
}

/** A dataset on another grid than one a field of its same-grid group reads, in the warning colour. */
export function GridMark({ text }: { text: string }) {
  return (
    <span
      data-grid-mismatch=""
      className="inline-flex items-center gap-1 rounded-full bg-warning/10 px-2 py-0.5 text-[13px] leading-none font-semibold text-warning"
    >
      <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
      {text}
    </span>
  );
}

export function CandidateCard({
  c,
  title,
  tag = null,
  group,
  map,
  selected,
  inDraft,
  longer,
  coverage,
  cell = null,
  gridMarks = [],
  adds,
  fallbackUnit,
  period,
  onSelect,
}: {
  c: DatasetCandidate;
  title: string;
  /** What tells it from another option of the same name: the years it covers, or its model input. */
  tag?: string | null;
  group: string;
  /** A river network shows where it is on a small map: the region is what is chosen. A dataset does not. */
  map: boolean;
  selected: boolean;
  inDraft: boolean;
  longer: boolean;
  /** How the dataset lies over the draft's river network, when the chooser has been told. */
  coverage?: CoverageState;
  /** The size of the cells of its first file, when the gateway could read it: shown as a chip. */
  cell?: CellSize | null;
  /** One line for each dataset of the same-grid group it is on another grid from. */
  gridMarks?: readonly string[];
  adds: string | null;
  fallbackUnit: string | null;
  period: Period | null;
  onSelect: () => void;
}) {
  const id = useId();
  const unusable = c.disabled !== null;
  const mark = coverageMark(coverage);
  const declared = c.temporal_coverage ? describeCoverageMeta(c, fallbackUnit).replace(" · covers ", " · declares ") : describeCoverageMeta(c, fallbackUnit);
  const meta = [declared, c.model_input?.name].filter((part) => part && part !== "").join(" · ");
  return (
    <li>
      <label
        title={c.disabled ?? undefined}
        className={cn(
          "flex w-full min-w-0 cursor-pointer items-start gap-3 rounded-2xl border-[1.5px] px-4 py-3.5 transition-colors has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50 motion-reduce:transition-none",
          selected ? "border-primary bg-primary/[0.04]" : "border-border bg-card hover:bg-accent",
          unusable && "cursor-not-allowed opacity-60 hover:bg-transparent"
        )}
      >
        <input
          type="radio"
          name={group}
          checked={selected}
          disabled={unusable}
          value={c.value}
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
            {tag && (
              <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[13px] leading-none font-semibold text-muted-foreground">
                {tag}
              </span>
            )}
            {cell && <GridChip cell={cell} />}
            {c.current === true && <RowPill tone="was">In this snapshot</RowPill>}
            {inDraft && c.current !== true && <RowPill tone="was">In this draft</RowPill>}
            {longer && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[13px] leading-none font-semibold text-muted-foreground">
                Longer declared period
              </span>
            )}
            {gridMarks.map((text) => (
              <GridMark key={text} text={text} />
            ))}
            {mark && (
              <span
                data-coverage={coverage}
                className="inline-flex items-center gap-1 rounded-full bg-warning/10 px-2 py-0.5 text-[13px] leading-none font-semibold text-warning"
              >
                <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
                {mark}
              </span>
            )}
          </span>
          <span id={`${id}-meta`} className="block text-[13px] leading-normal text-muted-foreground">
            {meta}
          </span>
          <CoverageView coverage={c.temporal_coverage} period={period} className="pt-0.5" />
          <code className="block font-mono text-[13px] leading-snug break-all text-muted-foreground">{c.value.split("/").pop()}</code>
          {adds && <span className="block text-[13px] font-medium text-primary">{adds}</span>}
          {c.repair && !unusable && <span className="block text-[13px] text-muted-foreground">{c.repair}</span>}
          {unusable && <span className="block text-[13px] text-destructive">{c.disabled}</span>}
        </span>
        {map && c.spatial_coverage && (
          <span aria-hidden="true" className="w-20 shrink-0 sm:w-24">
            <CoverageThumbnail box={c.spatial_coverage} aspect="wide" showLabel={false} className="w-full rounded-lg" />
          </span>
        )}
      </label>
    </li>
  );
}

/** A field that takes a number is also given a constant: one value for every grid cell. */
export function ConstantCard({
  group,
  selected,
  text,
  label,
  unit,
  problem = null,
  onSelect,
  onType,
}: {
  group: string;
  selected: boolean;
  text: string;
  label: string;
  unit: string | null;
  /** What is wrong with the typed number (its bounds), shown under the box. */
  problem?: string | null;
  onSelect: () => void;
  onType: (text: string) => void;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-2xl border-[1.5px] px-4 py-3.5",
        selected ? "border-primary bg-primary/[0.04]" : "border-border bg-card"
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
        <p className="text-[13px] leading-normal text-muted-foreground">One number{unit ? ` in ${unit}` : ""} replaces the dataset everywhere.</p>
        <Input
          type="number"
          inputMode="decimal"
          step="any"
          placeholder="Constant"
          aria-label={`${label}, a constant`}
          value={text}
          className="h-10 rounded-lg font-mono md:text-sm"
          onFocus={() => !selected && onSelect()}
          aria-invalid={problem !== null || undefined}
          aria-describedby={problem ? `${id}-problem` : undefined}
          onChange={(e) => onType(withLeadingZero(e.target.value))}
        />
        {problem && (
          <p id={`${id}-problem`} className="text-[13px] text-destructive">
            {problem}
          </p>
        )}
      </div>
    </div>
  );
}


