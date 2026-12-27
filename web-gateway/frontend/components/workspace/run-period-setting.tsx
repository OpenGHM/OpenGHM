"use client";

import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { draftField } from "@/components/workspace/draft-field";
import { FIELD_INPUT, FIELD_LABEL } from "@/components/workspace/draft-section";
import { RunPeriodBar } from "@/components/workspace/run-period-bar";
import { SettingDrawer } from "@/components/workspace/setting-drawer";
import { SettingRow } from "@/components/workspace/setting-row";
import { endYearOptions, startYearOptions, type YearOption } from "@/lib/jobs/run-period";
import { isRealDate, type RunStartAlignment } from "@/lib/jobs/run-start";
import { coverageYears } from "@/lib/workspace/data-view";
import { describeSpan, periodMessages } from "@/lib/workspace/run-period-messages";
import type { DraftField } from "@/lib/workspace/draft-state";
import type { Dataset } from "@/lib/repository/types";

type Span = { start: string; end: string };

const NO_COVERAGE = "The period the model snapshot covers isn't available, so the dates aren't checked against it here.";

/** What the run period needs to say about itself and check itself against: the same for the row and its drawer. */
export interface RunPeriodProps {
  dataset: Dataset | null;
  /** The saved dates. */
  start: string;
  end: string;
  /** The period the run must lie in: the snapshot's coverage, or for a code basis the forcing's. */
  coverage: Span | null;
  /** What to say under the dates by itself: for a snapshot only that its rules could not be read, for a code basis the forcing's period. */
  limits: string | null;
  /** A code basis offers the whole years the forcing covers as a button. */
  offered: Span | null;
  /** A code basis names the climate data, a snapshot names itself. */
  coverageOf: "the climate data" | "the snapshot";
  /** The rule for the start of a draft from a code version, which has no snapshot to read it from. */
  alignment?: RunStartAlignment;
  startRefusal: { message: string; suggestion: string | null } | null;
  serverErrors: Partial<Record<DraftField, string>>;
  /** What the checks of the draft as it stands say about each date. */
  checks?: { start: string | null; end: string | null };
  /** Give the draft new dates; a new start of a code basis comes with its spin-up default (`startChange`). */
  onChange: (start: string, end: string) => void;
  eyebrow?: string;
  /** The snapshot's own period ("2000-01-01 → 2015-12-31") once the draft changed it: shown as "was …". Nothing for a draft from a code version. */
  was?: string | null;
  /** Takes the period back to the snapshot's (with its spin-up following, as when the start changes). */
  onReset?: (() => void) | null;
  /** Why the dates cannot be set yet, when they cannot. */
  lockedReason?: string | null;
}

/** The quiet line under an unset Run period. */
function unsetHint(start: string, end: string): string {
  if (isRealDate(start)) return "Pick an end date.";
  if (isRealDate(end)) return "Pick a start date.";
  return "Pick a start and an end date.";
}

/** Whether a message is the "pick a date" ask for an empty field, which a field says only once it was touched or Apply was tried. */
const isAsk = (text: string | null): boolean => text !== null && text.startsWith("Pick a");

/**
 * The run period as a row (ADR 0054): the two dates, how long that is, and a line in red under it for a date that breaks
 * the snapshot's rules (and, while no dates are picked, the red Required mark with a quiet line, as the other rows). Edit opens the drawer: the two dates, the bar of the run on the period it must lie in, a button
 * for the nearest good start and, for a code basis, the whole years. A snapshot whose runs start on January 1 has no
 * date to type for the start: a year to choose (and for the end too, while it is a December 31). The dates are staged;
 * Apply writes both.
 */
export function RunPeriodSetting(props: RunPeriodProps) {
  const [open, setOpen] = useState(false);
  const { start, end, coverage, coverageOf, lockedReason, was, onReset } = props;
  const messages = periodMessages({ ...props, serverErrors: props.serverErrors });
  // nothing picked yet: the row is Required with a quiet line, as the other rows are; red is for a date that breaks a rule
  const unset = !isRealDate(start) || !isRealDate(end);
  const span = describeSpan(start, end);
  // a snapshot's own period is on the bar in the drawer; the climate data of a code basis is not said anywhere else
  const years = coverage && coverageOf === "the climate data" ? coverageYears(coverage) : null;
  const meta = [span, years ? `${coverageOf} covers ${years}` : null].filter(Boolean).join(" · ");
  return (
    <>
      <SettingRow
        id="period"
        help="period"
        title="Run period"
        value={isRealDate(start) && isRealDate(end) ? `${start} → ${end}` : "Not set"}
        mono={false}
        meta={meta || null}
        was={!lockedReason && was ? was : null}
        changed={!lockedReason && !!was}
        onReset={!lockedReason && was ? onReset : null}
        state={lockedReason ? "locked" : unset ? "required" : null}
        lockedReason={lockedReason ?? undefined}
        requiredHint={unset ? unsetHint(start, end) : null}
        error={lockedReason || unset ? null : [messages.start, messages.end].filter(Boolean).join(" ") || null}
        action={lockedReason ? null : { label: "Edit", onClick: () => setOpen(true), expanded: open, reveals: ["start", "end"] }}
      />
      {open && <PeriodDrawer {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function PeriodDrawer({ onClose, ...props }: RunPeriodProps & { onClose: () => void }) {
  const id = useId();
  const { coverage, limits, offered, eyebrow, dataset } = props;
  const [start, setStart] = useState(props.start);
  const [end, setEnd] = useState(props.end);
  // the server and the checks have seen the saved dates only
  const messages = periodMessages({
    ...props,
    start,
    end,
    settled: start === props.start && end === props.end,
  });
  const dirty = start !== props.start || end !== props.end;
  const savedProblem = [...new Set([props.checks?.start, props.checks?.end])].filter(Boolean).join(" ") || null;
  // an empty field is not called wrong the moment the drawer opens: once it was touched, or Apply was tried
  const [touched, setTouched] = useState({ start: false, end: false });
  const [tried, setTried] = useState(false);
  const shown = {
    start: isAsk(messages.start) && !tried && !touched.start ? null : messages.start,
    end: isAsk(messages.end) && !tried && !touched.end ? null : messages.end,
  };
  // A snapshot whose runs start on January 1 has years to choose, not dates to type; the end too while it is a December 31
  // (or the snapshot's own end). Decided on the saved dates, so the control does not change under a hand that is using it.
  const byYear = dataset?.runStartAlignment === "year" && coverage !== null;
  const [endByYear] = useState(
    () => byYear && isRealDate(props.end) && (props.end.endsWith("-12-31") || props.end === coverage?.end)
  );
  const describedBy = (error: string | null, errorId: string) =>
    [limits ? `${id}-limits` : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <SettingDrawer
      eyebrow={eyebrow}
      title="Run period"
      help="period"
      returnTo="period"
      // Apply is off while a message under a date says it cannot be applied (a date that does not exist, an end before the
      // start, a start the snapshot's rule refuses); with nothing picked and nothing said yet it stays on, so that trying
      // it says what is missing
      canApply={shown.start === null && shown.end === null && (dirty || !isRealDate(start) || !isRealDate(end))}
      onApply={() => {
        // what is wrong is not applied: say it and keep the drawer open
        if (messages.start !== null || messages.end !== null) {
          setTried(true);
          return false;
        }
        props.onChange(start, end);
      }}
      onClose={onClose}
    >
      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="space-y-[7px]">
          <Label htmlFor={`${id}-start`} className={FIELD_LABEL}>
            {byYear ? "Start year" : "Start"}
          </Label>
          {byYear ? (
            <YearSelect
              id={`${id}-start`}
              field="start"
              options={startYearOptions(dataset, coverage, end)}
              value={start}
              invalid={shown.start !== null}
              describedBy={describedBy(shown.start, `${id}-start-error`)}
              onChange={(v) => {
                setTouched((t) => ({ ...t, start: true }));
                setStart(v);
              }}
            />
          ) : (
            <Input
              id={`${id}-start`}
              {...draftField("start")}
              type="date"
              className={`${FIELD_INPUT} font-mono md:text-sm`}
              min={coverage?.start}
              max={coverage?.end}
              value={start}
              aria-invalid={shown.start !== null || undefined}
              aria-describedby={describedBy(shown.start, `${id}-start-error`)}
              onChange={(e) => {
                setTouched((t) => ({ ...t, start: true }));
                setStart(e.target.value);
              }}
            />
          )}
          <div aria-live="polite">
            {shown.start && (
              <p id={`${id}-start-error`} className="text-[13px] text-destructive">
                {shown.start}
                {messages.suggestion && (
                  <>
                    {" "}
                    <Button
                      type="button"
                      variant="link"
                      onClick={() => setStart(messages.suggestion as string)}
                      className="h-auto min-h-8 p-0 text-[13px]"
                    >
                      Use {messages.suggestion}
                    </Button>
                  </>
                )}
              </p>
            )}
          </div>
        </div>
        <div className="space-y-[7px]">
          <Label htmlFor={`${id}-end`} className={FIELD_LABEL}>
            {endByYear ? "End year" : "End"}
          </Label>
          {endByYear ? (
            <YearSelect
              id={`${id}-end`}
              field="end"
              options={endYearOptions(dataset, coverage, start)}
              value={end}
              invalid={shown.end !== null}
              describedBy={describedBy(shown.end, `${id}-end-error`)}
              onChange={(v) => {
                setTouched((t) => ({ ...t, end: true }));
                setEnd(v);
              }}
            />
          ) : (
            <Input
              id={`${id}-end`}
              {...draftField("end")}
              type="date"
              className={`${FIELD_INPUT} font-mono md:text-sm`}
              min={coverage?.start}
              max={coverage?.end}
              value={end}
              aria-invalid={shown.end !== null || undefined}
              aria-describedby={describedBy(shown.end, `${id}-end-error`)}
              onChange={(e) => {
                setTouched((t) => ({ ...t, end: true }));
                setEnd(e.target.value);
              }}
            />
          )}
          <div aria-live="polite">
            {shown.end && (
              <p id={`${id}-end-error`} className="text-[13px] text-destructive">
                {shown.end}
              </p>
            )}
          </div>
        </div>
      </div>
      <div className="space-y-2">
        <RunPeriodBar coverage={coverage} start={start} end={end} />
        {(limits ?? (coverage ? null : NO_COVERAGE)) && (
          <p id={`${id}-limits`} className="text-sm text-muted-foreground">
            {limits ?? NO_COVERAGE}
          </p>
        )}
        {/* What the checks refuse about the saved dates (the years a dataset has files for) is still wanted while others are picked. */}
        {dirty && savedProblem && (
          <p className="text-sm text-muted-foreground">
            About {props.start} to {props.end}: {savedProblem}
          </p>
        )}
        {offered && (start !== offered.start || end !== offered.end) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-10 sm:min-h-8"
            onClick={() => {
              setStart(offered.start);
              setEnd(offered.end);
            }}
          >
            Use {offered.start} to {offered.end}
          </Button>
        )}
      </div>
    </SettingDrawer>
  );
}


const SELECT =
  "h-[46px] w-full appearance-none rounded-lg border-[1.5px] border-input bg-card pr-9 pl-3.5 font-mono text-sm outline-none transition-[color,box-shadow] focus-visible:border-primary focus-visible:ring-4 focus-visible:ring-primary/12 aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30";

/**
 * A native select of years, each writing the date it stands for (`options`). A value that is none of them (a saved date
 * the rule does not allow, or an empty one) is listed as it is, so the select shows what the draft holds and the message
 * under it says what is wrong.
 */
function YearSelect({
  id,
  field,
  options,
  value,
  invalid,
  describedBy,
  onChange,
}: {
  id: string;
  field: "start" | "end";
  options: YearOption[];
  value: string;
  invalid: boolean;
  describedBy: string | undefined;
  onChange: (value: string) => void;
}) {
  const listed = options.some((o) => o.value === value);
  return (
    <div className="relative min-w-0">
      <select
        id={id}
        {...draftField(field)}
        value={value}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className={SELECT}
        onChange={(e) => onChange(e.target.value)}
      >
        {!listed && <option value={value}>{value === "" ? "Choose a year" : value}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.year}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}
