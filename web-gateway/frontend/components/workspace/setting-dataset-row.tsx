"use client";

import { CoverageView } from "@/components/workspace/coverage-bar";
import { SettingRow } from "@/components/workspace/setting-row";
import { SLOT_HINTS } from "@/lib/workspace/code-basis";
import { NETWORK_PATH, snapshotDatasetName, type DatasetRow } from "@/lib/workspace/dataset-choices";
import { coverageYears, describeCoverageMeta, regionName, rowName, type Period } from "@/lib/workspace/data-view";
import type { HelpSection } from "@/lib/workspace/wizard-help";
import { coverageMark, judgesCoverage, refKey, type DatasetRef } from "@/lib/workspace/dataset-coverage";
import { useDatasetCoverage } from "@/lib/workspace/use-dataset-coverage";
import { forkSummary, type DatasetFork } from "@/lib/workspace/dataset-forks";
import { isFileField, normalNumber, type ParamField } from "@/lib/workspace/model-parameters";

/** The first sentence of the tree's help for a field: what it is, in one line. */
export function firstSentence(text: string | null | undefined): string | null {
  if (!text) return null;
  return text.split(/(?<=[.!?])\s+/)[0] ?? text;
}

const isNumber = (text: string): boolean => text.trim() !== "" && Number.isFinite(Number(text));

/**
 * A dataset, a file or a constant a field of the draft reads, as a row (ADR 0054): its title ("Precipitation"), its
 * name, "Daily · mm/day · covers 2000–2015" and, against the run period, the coverage as a bar; Change opens the
 * dataset drawer (`onPick`). A row the draft changed says what the snapshot had ("was …") and has a Reset; a field that
 * reads nothing yet (a draft from a WBM code version) is marked Required when the run cannot do without it, and its
 * button is Choose. `error` is what the backend's checklist said about it; `warning` and `note` are what the choice
 * means for the run (a dataset of an input the run no longer uses, a changed river network).
 *
 * The title is the row's own unless the section names it differently (a region, the air temperature).
 */
export function DatasetSettingRow({
  title,
  field,
  row,
  period = null,
  fromCode,
  help,
  error,
  warning,
  note,
  fork = null,
  network = null,
  onPick,
  onReset,
}: {
  title: string;
  field: ParamField;
  /** What the field reads now; undefined when it reads nothing. */
  row: DatasetRow | undefined;
  period?: Period | null;
  /** A draft from a WBM code version has no snapshot to change from or go back to. */
  fromCode: boolean;
  help?: HelpSection;
  error?: string;
  warning?: string | null;
  note?: string | null;
  /** The draft's own copy of the dataset the field reads (Edit dataset): the row is changed by it even when it
   *  reads the snapshot's dataset, and says what the copy sets. */
  fork?: DatasetFork | null;
  /** The draft's river network: a dataset that covers less of it than it needs says so on the row once chosen. */
  network?: DatasetRef | null;
  onPick: () => void;
  onReset: () => void;
}) {
  const candidateOf = row?.candidate ?? null;
  const ref = candidateOf?.model_input && candidateOf.disabled === null ? { model_input_id: candidateOf.model_input.id, value: candidateOf.value } : null;
  const infos = useDatasetCoverage(network, ref ? [ref] : [], judgesCoverage(field));
  const covered = ref ? coverageMark(infos[refKey(ref)]?.state) : null;
  if (!row) {
    // a draft from a code version also marks what the checklist says it still lacks
    const required = field.required === true || (fromCode && error !== undefined);
    return (
      <SettingRow
        id={field.path}
        dataPath={field.path}
        help={help}
        title={title}
        value="Not chosen"
        state={required ? "required" : null}
        requiredHint={SLOT_HINTS[field.path] ?? firstSentence(field.doc)}
        meta={SLOT_HINTS[field.path] ?? firstSentence(field.doc)}
        error={error}
        action={{ label: "Choose", onClick: onPick, primary: required }}
      />
    );
  }
  const { candidate } = row;
  const constant = field.edit_as === "number" && candidate === null && isNumber(row.value);
  const file = isFileField(field);
  const isNetwork = field.path === NETWORK_PATH;
  const changed = (row.changed || fork !== null) && !fromCode;
  const own = snapshotDatasetName(field);
  // two datasets with one name are told apart by the years they cover
  const ownCandidate = (field.candidates ?? []).find((c) => c.current === true);
  const ownYears = own === rowName(row) ? coverageYears(ownCandidate?.temporal_coverage) : null;
  // two candidates with one title are told apart by the file the dataset is, once chosen too
  const twin = candidate !== null && (field.candidates ?? []).some((c) => c !== candidate && c.name === candidate.name);
  const wasName = isNetwork ? regionName(own) : ownYears ? `${own} (${ownYears})` : own;
  return (
    <SettingRow
      id={field.path}
      dataPath={field.path}
      help={help}
      title={title}
      value={constant ? `${normalNumber(row.value)}${field.unit ? ` ${field.unit}` : ""}` : rowName(row)}
      meta={constant ? "A constant: one value everywhere" : describeCoverageMeta(candidate, field.unit)}
      was={row.changed && !fromCode ? wasName : null}
      changed={changed}
      warning={warning ?? covered ?? (row.orphan ? `${candidate?.model_input?.name ?? "The dataset's model input"} is no longer one of this run's model inputs. Choose another dataset for it.` : null)}
      note={note}
      error={error}
      onReset={changed ? onReset : null}
      action={{ label: "Change", onClick: onPick }}
    >
      {fork && <p className="text-[13.5px] leading-normal font-medium text-foreground">{forkSummary(fork)}</p>}
      {twin && !constant && <code className="block font-mono text-[13px] leading-snug break-all text-muted-foreground">{candidate.value.split("/").pop()}</code>}
      {!file && !constant && <CoverageView coverage={candidate?.temporal_coverage} period={period} className="max-w-sm pt-0.5" />}
    </SettingRow>
  );
}
