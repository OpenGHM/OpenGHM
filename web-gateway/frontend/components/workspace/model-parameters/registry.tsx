"use client";

import { useEffect, useId, useState, type ComponentType, type ReactNode } from "react";
import { ChevronDown, Lock, RotateCcw } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DatasetForkPanel, isDataInit } from "@/components/workspace/model-parameters/dataset-fork-panel";
import { isCodeRef } from "@/lib/jobs/basis";
import { type GridContext } from "@/lib/workspace/dataset-coverage";
import { CandidateChoice } from "@/components/workspace/processes/process-candidate-choice";
import { cn } from "@/lib/utils";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import {
  calibrationBar,
  defaultDiffers,
  displayValue,
  effectiveValue,
  columnChoice,
  hasCandidates,
  withLeadingZero,
  numberProblem,
  customValueProblem,
  UNREADABLE_NUMBER,
  isColumnField,
  isChanged,
  isConstantForDataset,
  isEditableField,
  isRemovable,
  isRemoved,
  valueType,
  type ColumnChoice,
  type CustomParams,
  type FieldType,
  type ParamField,
} from "@/lib/workspace/model-parameters";

/** What every control of a field gets: the value it shows (the draft's own, else
 *  the snapshot's, `""` when neither) and one way to change it. */
export interface FieldControlProps {
  field: ParamField;
  id: string;
  value: string;
  /** `aria-describedby` for the control: the ids of its hints and error. */
  describedBy?: string;
  invalid: boolean;
  onChange: (value: string) => void;
  /** A column field: what it is chosen among (`columnChoice`). */
  columns?: ColumnChoice | null;
  /** A date the run keeps inside a span (the spin-up, inside the climate data's coverage): the year and month are
   *  chosen among what the span allows. Null or absent: the year is typed. */
  dateRange?: DateRange | null;
  /** What an empty box shows, in grey: WBM's default for a key the draft removes from the init. */
  placeholder?: string;
  /** A dataset field: the river network and same-grid peers its datasets are marked against (`CandidateChoice`). */
  grid?: GridContext;
}

/** The dates a date field may take, as ISO dates, either end optional. */
export interface DateRange {
  start: string | null;
  end: string | null;
}

const CONTROL_INPUT = "h-10 rounded-lg font-mono md:text-sm";

/**
 * The box a number is typed in: a text box that keeps what was typed, as typed. A browser number box would hand over
 * `15` for `1,5` and `10` for `1_0`, and nothing for `NaN`; here the text goes on as it is, and what is not a number
 * is refused beside the box (`numberProblem`), as the backend would.
 *
 * The text typed stays while `value` stands for it. The draft keeps no key for a number equal to the snapshot's (or to
 * WBM's default), and shows that value then: typing 0.5001 over 0.5 passes through 0.50, which would be put back as 0.5
 * (the next digit making 0.51). An emptied box would fill itself again the same way (a constant's key is dropped when
 * it is emptied, a number's default shows). So the text typed stays while `value` is the same number, or the box is
 * empty, or the change of `value` is the one this typing made; it goes when a reset or an undo brings another value.
 */
export function NumberBox({
  id,
  value,
  onChange,
  className,
  style,
  integer = false,
  invalid,
  describedBy,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  style?: React.CSSProperties;
  integer?: boolean;
  invalid?: boolean;
  describedBy?: string;
  placeholder?: string;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  // Set by this box's own typing, for the render that carries its effect on `value`.
  const [own, setOwn] = useState(false);
  // A new `value` from outside (a reset, an undo) drops a typed text that no longer stands for it; adjusted while
  // rendering, the way React documents for state that follows a prop.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (!own && typed !== null && typed !== value && !sameNumberText(typed, value)) setTyped(null);
  }
  useEffect(() => {
    if (own) setOwn(false);
  }, [own]);
  const shown = typed !== null && (own || typed === "" || typed === value || sameNumberText(typed, value)) ? typed : value;
  return (
    <Input
      id={id}
      type="text"
      inputMode={integer ? "numeric" : "decimal"}
      autoComplete="off"
      spellCheck={false}
      placeholder={placeholder}
      value={shown === UNREADABLE_NUMBER ? "" : shown}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      style={style}
      className={className}
      onChange={(e) => {
        const text = withLeadingZero(e.target.value);
        setTyped(text);
        setOwn(true);
        onChange(text);
      }}
    />
  );
}

/** A number, or an integer (`step` 1: the box says a fraction is not one). The unit sits inside the box, at its right end. */
function NumberControl({ field, id, value, describedBy, invalid, onChange, placeholder }: FieldControlProps) {
  const unit = field.unit;
  return (
    <div className="relative min-w-0 flex-1">
      <NumberBox
        id={id}
        value={value}
        onChange={onChange}
        integer={field.type === "int"}
        invalid={invalid}
        describedBy={describedBy}
        placeholder={field.edit_as === "number" ? "Constant" : placeholder}
        style={unit ? { paddingRight: `calc(${unit.length}ch + 1.75rem)` } : undefined}
        className={CONTROL_INPUT}
      />
      {unit && (
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-[14px] text-muted-foreground">
          {unit}
        </span>
      )}
    </div>
  );
}

/** Whether two texts are the same finite number (`0.50` and `0.5`, `5e-1`): the text typed is kept while it is. */
function sameNumberText(a: string, b: string): boolean {
  if (a.trim() === "" || b.trim() === "") return false;
  const x = Number(a);
  const y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

const SELECT =
  "h-10 w-full appearance-none rounded-lg border border-input bg-card pr-9 pl-3 text-sm outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30";

/** A native `<select>` in the style of the inputs, with its own chevron (the browser's is hidden). */
function SelectBox({
  children,
  className,
  ...props
}: React.ComponentProps<"select">) {
  return (
    <div className={cn("relative min-w-0 flex-1", className)}>
      <select {...props} className={SELECT}>
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}

/** A choice, with the tree's labels. A value that is not among the options (an
 *  init that holds something else) is listed as it is, so the select shows it. */
function EnumControl({ field, id, value, describedBy, invalid, onChange }: FieldControlProps) {
  const options = field.options ?? [];
  const listed = options.some((o) => o.value === value);
  return (
    <SelectBox
      id={id}
      value={value}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onChange={(e) => onChange(e.target.value)}
    >
      {value === "" && (
        <option value="" disabled>
          Not set
        </option>
      )}
      {value !== "" && !listed && <option value={value}>{value}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </SelectBox>
  );
}

/** One of the datasets of the snapshot's model input, all in the field's unit, or, where the field
 *  also takes a number (`edit_as`), a constant typed beside the select: both write the same key. A
 *  dataset WBM cannot read is listed, greyed and not chosen (the reason is under the field). A
 *  required field has no "not set". */
function CandidateControl({ field, value, describedBy, invalid, onChange, grid }: FieldControlProps) {
  return (
    <CandidateChoice
      field={field}
      label={field.label}
      ariaLabel={field.label}
      optional={field.required !== true}
      invalid={invalid}
      describedBy={describedBy}
      value={value}
      onChange={onChange}
      grid={grid}
    />
  );
}

/** A column of the table the draft chose, among the names in the table's header (`columnChoice`). The select is
 *  disabled, with the reason under the field, until the draft has chosen the table and its columns are known. A
 *  value that is not among the names (the snapshot's column of a table the draft left) is listed as it is, so the
 *  select shows it. */
function ColumnControl({ field, id, value, describedBy, invalid, onChange, columns }: FieldControlProps) {
  const names = columns?.names ?? [];
  const known = names.includes(value);
  return (
    <SelectBox
      id={id}
      value={value}
      disabled={columns?.names == null}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="" disabled={field.required === true}>
        {columns?.table == null ? "Choose the polygons first" : "Choose a column…"}
      </option>
      {value !== "" && !known && <option value={value}>{value}</option>}
      {names.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
    </SelectBox>
  );
}

/** A 0/1 flag as a switch: on writes "1", off "0". The checkbox is the switch
 *  itself, laid transparent over its own track (as in post-processing), so it
 *  keeps its role, focus and label. */
function BoolControl({ field, id, value, describedBy, invalid, onChange }: FieldControlProps) {
  const checked = value === "1";
  return (
    <>
      <span className="relative h-6 w-10 shrink-0">
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={checked}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.checked ? "1" : "0")}
          className="peer absolute inset-0 z-10 m-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-full bg-input transition-colors peer-checked:bg-primary peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50 peer-checked:[&>span]:translate-x-4"
        >
          <span className="absolute top-[3px] left-[3px] size-[18px] rounded-full bg-white shadow-xs transition-transform motion-reduce:transition-none" />
        </span>
      </span>
      <span className="text-[14px] text-muted-foreground">{displayValue(field, value === "" ? null : value)}</span>
    </>
  );
}

function StringControl({ id, value, describedBy, invalid, onChange, placeholder }: FieldControlProps) {
  return (
    <Input
      id={id}
      type="text"
      autoComplete="off"
      placeholder={placeholder}
      value={value}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      className={cn(CONTROL_INPUT, "flex-1")}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/**
 * The fields WBM reads to the month only: the spin-up's start is moved to the 1st of its month and its end to the last
 * day of its month (`add_spinup_dates` in images/wbm-tools-lite/wbm/model/RIMS/WBM.pm), so they are a year and a month,
 * written as the day WBM would use.
 */
const MONTH_FIELDS: Readonly<Record<string, "first" | "last">> = { "Spinup.Start": "first", "Spinup.End": "last" };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The day a year and a month are written as: the 1st, or the last day of the month. */
export function monthDate(year: string, month: number, edge: "first" | "last"): string {
  const y = Number(year);
  const day = edge === "first" ? 1 : new Date(Date.UTC(y, month, 0)).getUTCDate();
  return `${year.padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The first and last month (year * 12 + month - 1) a date field may take in a span: a start is the 1st of its month, an
 *  end the last day, so a span that begins after the 1st leaves its first month to the end only, and one that ends
 *  before the last day leaves its last month to the start only. */
function monthBounds(range: DateRange | null, edge: "first" | "last"): { lo: number; hi: number } {
  const index = (date: string | null): { y: number; m: number; d: number } | null => {
    const found = date ? /^(\d{4})-(\d{2})-(\d{2})/.exec(date) : null;
    return found ? { y: Number(found[1]), m: Number(found[2]), d: Number(found[3]) } : null;
  };
  const from = index(range?.start ?? null);
  const to = index(range?.end ?? null);
  const lo = from ? from.y * 12 + from.m - 1 + (edge === "first" && from.d > 1 ? 1 : 0) : -Infinity;
  const hi = to
    ? to.y * 12 + to.m - 1 - (edge === "last" && to.d < new Date(Date.UTC(to.y, to.m, 0)).getUTCDate() ? 1 : 0)
    : Infinity;
  return { lo, hi };
}

function MonthControl({ field, id, value, describedBy, invalid, onChange, dateRange }: FieldControlProps) {
  const edge = MONTH_FIELDS[field.path];
  const match = /^(\d{4})-(\d{2})/.exec(value);
  const [year, setYear] = useState(match ? match[1] : "");
  const month = match ? Number(match[2]) : 0;
  const { lo, hi } = monthBounds(dateRange ?? null, edge);
  const bounded = Number.isFinite(lo) && Number.isFinite(hi) && hi >= lo;
  const write = (y: string, m: number) => {
    if (/^\d{4}$/.test(y) && m >= 1 && m <= 12) onChange(monthDate(y, m, edge));
  };
  const allowed = (y: number, m: number) => y * 12 + m - 1 >= lo && y * 12 + m - 1 <= hi;
  const years: number[] = [];
  if (bounded) {
    for (let y = Math.floor(lo / 12); y <= Math.floor(hi / 12); y++) years.push(y);
    // a year the value has that the span does not offer is listed as it is, so the select shows it
    if (/^\d{4}$/.test(year) && !years.includes(Number(year))) years.push(Number(year));
    years.sort((a, b) => a - b);
  }
  const chooseYear = (text: string) => {
    setYear(text);
    const y = Number(text);
    if (!bounded || !month || allowed(y, month)) return write(text, month);
    // the month is outside the span in this year: the nearest one inside it
    const nearest = Math.min(12, Math.max(1, Math.min(Math.max(y * 12 + month - 1, lo), hi) - y * 12 + 1));
    write(text, nearest);
  };
  const monthSelect = "h-10 w-full appearance-none rounded-lg border border-input bg-card pr-9 pl-3 text-[14px] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";
  return (
    <div className="flex min-w-0 flex-1 gap-2">
      <div className="relative min-w-0 flex-1">
        <select
          id={id}
          value={month || ""}
          aria-label={`${field.label ?? field.path}, month`}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={monthSelect}
          onChange={(e) => write(year, Number(e.target.value))}
        >
          {!month && <option value="">Month</option>}
          {MONTHS.map((name, i) => (
            <option key={name} value={i + 1} disabled={bounded && /^\d{4}$/.test(year) && !allowed(Number(year), i + 1) && i + 1 !== month}>
              {name}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
      </div>
      {bounded ? (
        <div className="relative w-28 shrink-0">
          <select
            value={year}
            aria-label={`${field.label ?? field.path}, year`}
            aria-invalid={invalid || undefined}
            className={monthSelect}
            onChange={(e) => chooseYear(e.target.value)}
          >
            {!/^\d{4}$/.test(year) && <option value="">Year</option>}
            {years.map((y) => (
              <option key={y} value={String(y).padStart(4, "0")}>
                {y}
              </option>
            ))}
          </select>
          <ChevronDown
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
        </div>
      ) : (
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={9999}
          step={1}
          placeholder="Year"
          value={year}
          aria-label={`${field.label ?? field.path}, year`}
          aria-invalid={invalid || undefined}
          className={cn(CONTROL_INPUT, "w-28 shrink-0")}
          onChange={(e) => {
            setYear(e.target.value);
            write(e.target.value, month);
          }}
        />
      )}
    </div>
  );
}

function DateControl(props: FieldControlProps) {
  if (MONTH_FIELDS[props.field.path]) return <MonthControl {...props} />;
  const { id, value, describedBy, invalid, onChange } = props;
  return (
    <Input
      id={id}
      type="date"
      value={value}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      className={cn(CONTROL_INPUT, "flex-1")}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** A value that is a path: the directory it is in and the file name, or null when it is not one. */
function splitPath(value: string): { dir: string; name: string } | null {
  const at = value.lastIndexOf("/");
  if (!value.startsWith("/") || at <= 0 || at === value.length - 1) return null;
  return { dir: value.slice(0, at + 1), name: value.slice(at + 1) };
}

/** What a field is when it is shown and not changed: a dataset, a file, a list,
 *  a column, a block, a flag. The snapshot's value as it is; a path is its file
 *  name, large, over the directory it is in (the whole path is the tooltip). */
function ReadOnlyControl({ field, id, describedBy }: FieldControlProps) {
  const text = field.current;
  const path = text === null ? null : splitPath(text);
  return (
    <div
      id={id}
      aria-describedby={describedBy}
      title={path ? (text ?? undefined) : undefined}
      className="min-w-0 flex-1 rounded-lg bg-muted/50 px-2.5 py-1.5"
    >
      {text === null ? (
        <code className="block font-mono text-[13px] text-muted-foreground">Not set</code>
      ) : path ? (
        <>
          <code className="block truncate font-mono text-[13px] text-foreground">{path.name}</code>
          <span className="block truncate font-mono text-[13px] text-muted-foreground">{path.dir}</span>
        </>
      ) : (
        <code className="block font-mono text-[13px] break-all text-foreground">{text}</code>
      )}
    </div>
  );
}

/**
 * The one place a field's `type` picks its component. Types the wizard does not
 * change (dataset, file, list, column, block, flag) all show the current value.
 */
export const FIELD_CONTROLS: Record<FieldType, ComponentType<FieldControlProps>> = {
  number: NumberControl,
  int: NumberControl,
  enum: EnumControl,
  bool01: BoolControl,
  string: StringControl,
  date: DateControl,
  dataset: ReadOnlyControl,
  file: ReadOnlyControl,
  list: ReadOnlyControl,
  column: ReadOnlyControl,
  block: ReadOnlyControl,
  flag: ReadOnlyControl,
};

/** The control for a field: the editable one for a scalar the tree lets the
 *  wizard change, a choice among the model input's datasets (in the field's unit) for a dataset of a
 *  module being switched on, the read-only display for everything else. */
export function FieldControl(props: FieldControlProps) {
  const { field } = props;
  if (isColumnField(field) && isEditableField(field)) return <ColumnControl {...props} />;
  // Every dataset and file the tree offers a choice for is chosen on its own row (a paired file sets its
  // partner with it, `chooseFile`).
  const Control = !isEditableField(field)
    ? ReadOnlyControl
    : hasCandidates(field)
      ? CandidateControl
      : FIELD_CONTROLS[valueType(field)];
  return <Control {...props} />;
}

/** WBM's default as a control holds it, for a field the snapshot does not set: only for a number, a choice among the
 *  tree's options, a switch or a text; null for anything else, or when there is no default. */
function defaultShown(field: ParamField, scalar: boolean): string | null {
  if (!scalar || field.default === null) return null;
  const text = String(field.default);
  const type = valueType(field);
  if (type === "enum") return (field.options ?? []).some((o) => o.value === text) ? text : null;
  if (type === "number" || type === "int") return Number.isFinite(Number(text)) ? text : null;
  if (type === "bool01") return text === "0" || text === "1" ? text : null;
  if (type === "string") return text;
  return null;
}

const MUTED = "text-[13px] leading-normal text-muted-foreground";
const PILL = "rounded-full px-2 py-0.5 text-[13px] leading-none font-semibold";

function Range({
  lo,
  hi,
  unit,
  loExclusive = false,
}: {
  lo: number | null;
  hi: number | null;
  unit: string | null;
  loExclusive?: boolean;
}) {
  const u = unit ? ` ${unit}` : "";
  if (loExclusive && lo !== null) return <>{hi !== null ? `above ${lo}, up to ${hi}${u}` : `above ${lo}${u}`}</>;
  if (lo !== null && hi !== null) return <>{`${lo}–${hi}${u}`}</>;
  return <>{lo !== null ? `at least ${lo}${u}` : `at most ${hi}${u}`}</>;
}

/** A label with the occurrences of `query` marked, whatever their case. Plain text for no query.
 *  Found with `indexOf`, so nothing in the query is read as a pattern. */
function Highlighted({ text, query }: { text: string; query?: string }) {
  const needle = query?.trim().toLowerCase() ?? "";
  if (needle === "") return <>{text}</>;
  const haystack = text.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, from)) {
    if (at > from) parts.push(text.slice(from, at));
    parts.push(
      <mark key={at} className="rounded-sm bg-primary/15 text-foreground">
        {text.slice(at, at + needle.length)}
      </mark>
    );
    from = at + needle.length;
  }
  parts.push(text.slice(from));
  return <>{parts}</>;
}

/** The tree's help text, two lines of it with More when it is long. All of it stays in the page,
 *  so a screen reader (and `aria-describedby`) has it whole. */
function Doc({ id, text }: { id: string; text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 140;
  return (
    <div className="mt-1">
      <p id={id} className={cn("text-[13px] leading-normal text-muted-foreground", long && !expanded && "line-clamp-2")}>
        {text}
      </p>
      {long && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
          className="mt-0.5 rounded text-[13px] font-medium text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {expanded ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}

/** The range bar under a number with a calibration range: the band it usually stays in, a tick for
 *  the snapshot's value and a dot for the draft's (amber outside the band). It only draws; the
 *  same facts are in the text under it. */
function CalibrationBar({
  calibration,
  min,
  max,
  snapshot,
  current,
}: {
  calibration: [number, number];
  min: number | null;
  max: number | null;
  snapshot: string | null;
  current: string;
}) {
  const bar = calibrationBar(calibration, { min, max }, snapshot, current);
  const moved = bar.current !== null && bar.current !== bar.snapshot;
  return (
    <div aria-hidden="true" className="relative my-2 h-1.5 rounded-full bg-muted">
      <span
        className="absolute inset-y-0 rounded-full bg-primary/25"
        style={{ left: `${bar.band.left}%`, width: `${bar.band.width}%` }}
      />
      {bar.snapshot !== null && (
        <span
          data-mark="snapshot"
          className="absolute top-1/2 h-3 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground/60"
          style={{ left: `${bar.snapshot}%` }}
        />
      )}
      {bar.current !== null && (moved || bar.outside) && (
        <span
          data-mark="current"
          className={cn(
            "absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card",
            bar.outside ? "bg-warning" : "bg-primary"
          )}
          style={{ left: `${bar.current}%` }}
        />
      )}
    </div>
  );
}

/**
 * One parameter of the tree: its label and init key, the control its type names,
 * and around it the snapshot's value (once the draft changes it), WBM's default
 * when that differs, the calibration range and bounds, the tree's help text, when
 * it applies, and the backend's message. A changed value is marked and has a Reset,
 * which removes the key from `custom_params` (the snapshot's value comes back).
 *
 * `custom` is the draft's `custom_params`; the row reads its own key from it
 * and reports a new value (`onChange`) or a reset (`onReset`).
 *
 * A field the tree says is `forkable` that reads a data `.init` also has the Edit dataset panel
 * (`DatasetForkPanel`), which sets the values of the run's own copy of that descriptor: `fork` is
 * the draft's copy for this field and `onForkChange` reports a new one (null for none). The
 * panel needs `datasetId`, to show the original's values beside them.
 *
 * `advanced` marks a field of the advanced tier; `highlight` marks where a search text occurs in
 * the label.
 */
export function ParamFieldRow({
  field,
  custom,
  fork = null,
  datasetId,
  error: backendError,
  warning,
  advanced = false,
  highlight,
  showKeys = true,
  when,
  onChange,
  onReset,
  onForkChange,
  dateRange = null,
  grid,
}: {
  /** The river network and the same-grid peers of a dataset field (`gridContext`). */
  grid?: GridContext;
  field: ParamField;
  custom: CustomParams | null;
  /** The span a spin-up date lies in (see `FieldControlProps.dateRange`). */
  dateRange?: DateRange | null;
  fork?: DatasetFork | null;
  datasetId?: string;
  /** The backend's message for this path. */
  error?: string | null;
  /** A line in the warning colour under the control: what the draft must still do for this field (a dataset of a
   *  model input the run no longer uses needs another). */
  warning?: string | null;
  /** The init key under the label: shown with Show advanced on. */
  showKeys?: boolean;
  /** When the field applies, as the step wants it said: in words, or the tree's expression with the init keys shown;
   *  null says nothing, and unset is the tree's expression. */
  when?: string | null;
  advanced?: boolean;
  highlight?: string;
  onChange: (value: string) => void;
  onReset: () => void;
  onForkChange?: (fork: DatasetFork | null) => void;
}) {
  const id = useId();
  const editable = isEditableField(field);
  const valueChanged = isChanged(field.path, custom);
  // A draft that starts from a WBM code version has no snapshot value to compare with or go back to:
  // what it sets is simply set (Reset clears the value, and WBM's default applies).
  const fromCode = datasetId !== undefined && isCodeRef(datasetId);
  const changed = valueChanged || fork !== null;
  const constant = isConstantForDataset(field);
  const pickable = editable && hasCandidates(field);
  // a column is chosen from the header of the table the draft chose for the field `column_of` names
  const columns = editable ? columnChoice(field, custom) : null;
  const unusable = (field.candidates ?? []).filter((c) => c.disabled !== null);
  const own = effectiveValue(field, custom) ?? "";
  // The draft removes this key from the init (`""` on a scalar's path): WBM's default applies. A box that types
  // (number, text) is empty and shows the default as its placeholder, so clearing it to retype does not fill it;
  // a choice or a switch shows the default itself.
  const removed = isRemoved(field, custom);
  const removable = isRemovable(field) && !removed;
  const typed = valueType(field) === "number" || field.type === "int" || field.type === "string";
  // A dataset's value is a path, which a number box cannot hold: the box is empty until
  // the draft sets a constant.
  const stored = constant && !valueChanged && !Number.isFinite(Number(own)) ? "" : own;
  // A key the snapshot does not set runs with WBM's default: the control shows that value (as the coefficient card
  // does), not an empty box. Nothing is written until the person changes it.
  const fallback = defaultShown(field, editable && !pickable) ?? "";
  const value = removed ? (typed ? "" : fallback) : own === "" && !valueChanged ? fallback : stored;
  const forkable = field.forkable === true && datasetId !== undefined && onForkChange !== undefined && isDataInit(own);
  // A dataset only a copy can use (WBM 23.9.0 refuses the file itself) is chosen with its copy.
  const repair = field.candidates?.find((c) => c.value === own)?.repair ?? null;
  // What the backend would say of a number the draft changed, said at once, beside the box.
  const error =
    backendError ?? (valueChanged && editable && (!pickable || field.edit_as === "number") ? (numberProblem(field, own) ?? customValueProblem(own)) : null);
  const hasRange = field.min !== null || field.max !== null;
  const numeric = editable && !pickable && (valueType(field) === "number" || field.type === "int");
  const calibration = numeric ? field.calibration : null;
  const outside = calibration !== null && calibrationBar(calibration, { min: field.min, max: field.max }, field.current, value).outside;
  // The control shows the snapshot's value itself, unless the draft changed it or the box cannot hold it.
  const snapshotShown = !fromCode && (valueChanged || stored !== (field.current ?? ""));
  const snapshot = displayValue(field, field.current);
  const whenText = when === undefined ? (field.show_if ? `Applies when ${field.show_if}` : null) : when;
  const ids = {
    facts: `${id}-facts`,
    doc: `${id}-doc`,
    when: `${id}-when`,
    error: `${id}-error`,
  };
  const describedBy =
    [ids.facts, field.doc ? ids.doc : null, whenText ? ids.when : null, error ? ids.error : null]
      .filter(Boolean)
      .join(" ") || undefined;

  // What goes in the line under the control, in this order.
  const facts: { key: string; node: ReactNode; tone?: "warning" }[] = [];
  if (snapshotShown) facts.push({ key: "snapshot", node: <>Snapshot: {snapshot}</> });
  if (removed) facts.push({ key: "removed", node: <>Removed from the init: WBM&apos;s default applies.</> });
  // A key the init does not set runs with WBM's default, which the control already shows.
  const notInInit = !changed && !removed && field.current === null && field.default !== null;
  if (notInInit) facts.push({ key: "default", node: <>Not in the init: WBM&apos;s default.</> });
  else if (!changed && defaultDiffers(field)) facts.push({ key: "default", node: <>WBM default: {displayValue(field, field.default)}</> });
  if (editable && hasRange) {
    facts.push({
      key: "allowed",
      node: (
        <>
          Allowed <Range lo={field.min} hi={field.max} unit={field.unit} loExclusive={field.min_exclusive} />
        </>
      ),
    });
  }
  if (calibration) {
    facts.push({
      key: "calibration",
      node: (
        <>
          Suggested range <Range lo={calibration[0]} hi={calibration[1]} unit={field.unit} />
        </>
      ),
    });
  }
  if (outside) facts.push({ key: "outside", node: <>Outside the suggested range</>, tone: "warning" });
  if (warning) facts.push({ key: "warning", node: <>{warning}</>, tone: "warning" });
  // which input a choice adds is said on the candidate's own card
  if (constant) facts.push({ key: "constant", node: <>A number replaces the dataset with a constant everywhere.</> });
  if (columns?.table === null) {
    facts.push({ key: "columns", node: <>Choose the polygons first: the columns are those of the polygon attribute table.</> });
  } else if (columns && columns.names === null) {
    facts.push({ key: "columns", node: <>The columns of this table cannot be read: {columns.note}</>, tone: "warning" });
  }

  return (
    <div
      data-param-path={field.path}
      data-changed={changed || undefined}
      className={cn(
        "rounded-lg px-3 py-3",
        changed && !fromCode && "bg-primary/[0.035] ring-1 ring-primary/20"
      )}
    >
      <div className="grid gap-x-5 gap-y-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,17rem)] sm:items-start">
        <div className={cn("min-w-0", forkable && "sm:row-span-2")}>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {editable ? (
              <Label htmlFor={id} className="text-[14px] leading-snug font-semibold text-foreground">
                <span>
                  <Highlighted text={field.label} query={highlight} />
                </span>
              </Label>
            ) : (
              <span className="text-[14px] leading-snug font-semibold text-foreground">
                <Highlighted text={field.label} query={highlight} />
              </span>
            )}
            {changed && !fromCode && <span className={cn(PILL, "bg-primary/10 text-primary")}>Changed</span>}
            {changed && (
              // On the label line, in the left column: never beside the control, where the pointer is while a number's
              // spinner is clicked. It appears with the Changed mark, on a line that is already there.
              <button
                type="button"
                aria-label={`Reset ${field.label}`}
                title={fromCode ? "Clear this value" : "Back to the snapshot's value"}
                onClick={onReset}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-primary/40 bg-card px-2 text-[12.5px] font-semibold text-primary outline-none transition-colors hover:bg-primary/10 focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <RotateCcw aria-hidden="true" className="size-3.5" />
                Reset
              </button>
            )}
            {!editable && (
              <span title="Read-only in the wizard" className="inline-flex items-center text-muted-foreground">
                <Lock aria-hidden="true" className="size-3.5" />
                <span className="sr-only">Read-only</span>
              </span>
            )}
            {(pickable || columns !== null) && field.required && value === "" && (
              <span className={cn(PILL, "bg-muted text-muted-foreground")}>Required</span>
            )}
            {advanced && (
              <span className={cn(PILL, "border border-border font-medium text-muted-foreground")}>Advanced</span>
            )}
          </div>
          {showKeys && (
            <code className="mt-0.5 block font-mono text-[13px] leading-snug break-all text-muted-foreground">{field.path}</code>
          )}
          {field.doc && <Doc id={ids.doc} text={field.doc} />}
        </div>

        <div className="min-w-0">
          <div className={cn("flex items-center gap-1.5", removed && !typed && "opacity-60")}>
            <FieldControl
              field={field}
              id={id}
              value={value}
              describedBy={describedBy}
              invalid={Boolean(error)}
              onChange={onChange}
              columns={columns}
              dateRange={dateRange}
              grid={grid}
              placeholder={removed && typed && fallback !== "" ? fallback : undefined}
            />
          </div>
          {calibration && (
            <CalibrationBar
              calibration={calibration}
              min={field.min}
              max={field.max}
              snapshot={field.current}
              current={value}
            />
          )}
          {/* One fact a line: the column is narrow, and a wrapped "·" list starts lines with a dot. */}
          <p id={ids.facts} className={cn(MUTED, "mt-1.5 flex flex-col gap-y-0.5")}>
            {!snapshotShown && !fromCode && !notInInit && <span className="sr-only">In this snapshot: {snapshot}.</span>}
            {facts.map((fact) => (
              <span key={fact.key} className={cn(fact.tone === "warning" && "font-medium text-warning")}>
                {fact.node}
              </span>
            ))}
          </p>
          {removable && (
            <button
              type="button"
              aria-label={`Remove from init: ${field.label}`}
              title="Take this key out of the snapshot's init; WBM's default applies"
              onClick={() => onChange("")}
              className="mt-1 rounded text-[13px] text-muted-foreground underline decoration-muted-foreground/40 underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              Remove from init
            </button>
          )}
        </div>

        {forkable && (
          <DatasetForkPanel
            datasetId={datasetId}
            path={field.path}
            original={own}
            fork={fork}
            repair={repair}
            error={error}
            closedClassName="sm:col-start-2"
            openClassName="sm:col-span-full"
            onChange={onForkChange}
          />
        )}
      </div>

      <div className="mt-2 space-y-1.5 empty:hidden">
        {pickable && unusable.length > 0 && (
          <details className={MUTED}>
            <summary className="cursor-pointer">
              {unusable.length === 1 ? "1 dataset cannot be used here" : `${unusable.length} datasets cannot be used here`}
            </summary>
            <ul className="mt-1 space-y-1">
              {unusable.map((c) => (
                <li key={c.value} className="break-words">
                  <span className="font-medium text-foreground">{c.name}</span>: {c.disabled}
                </li>
              ))}
            </ul>
          </details>
        )}
        {whenText && (
          <p id={ids.when} className={MUTED}>
            {whenText}
          </p>
        )}
        {error && (
          <p id={ids.error} className="text-[13px] text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
