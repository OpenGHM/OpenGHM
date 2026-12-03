"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { draftField } from "@/components/workspace/draft-field";
import { FIELD_INPUT, FIELD_LABEL } from "@/components/workspace/draft-section";
import { RunPeriodBar } from "@/components/workspace/run-period-bar";
import { SettingDrawer } from "@/components/workspace/setting-drawer";
import { SettingRow } from "@/components/workspace/setting-row";
import { isRealDate } from "@/lib/jobs/run-start";
import { coverageYears } from "@/lib/workspace/data-view";
import { describeSpan, periodMessages } from "@/lib/workspace/run-period-messages";
import type { DraftField } from "@/lib/workspace/draft-state";
import type { Dataset } from "@/lib/repository/types";

type Span = { start: string; end: string };

/** What the run period needs to say about itself and check itself against: the same for the row and its drawer. */
export interface RunPeriodProps {
  dataset: Dataset | null;
  /** The saved dates. */
  start: string;
  end: string;
  /** The period the run must lie in: the snapshot's coverage, or for a code basis the forcing's. */
  coverage: Span | null;
  /** The limits as one line, stated once under the dates. */
  limits: string | null;
  /** A code basis offers the whole years the forcing covers as a button. */
  offered: Span | null;
  /** A code basis names the climate data, a snapshot names itself. */
  coverageOf: "the climate data" | "the snapshot";
  startRefusal: { message: string; suggestion: string | null } | null;
  serverErrors: Partial<Record<DraftField, string>>;
  /** What the checks of the draft as it stands say about each date. */
  checks?: { start: string | null; end: string | null };
  /** Give the draft new dates; a new start of a code basis comes with its spin-up default (`startChange`). */
  onChange: (start: string, end: string) => void;
  eyebrow?: string;
  /** Why the dates cannot be set yet, when they cannot. */
  lockedReason?: string | null;
}

/**
 * The run period as a row (ADR 0054): the two dates, how long that is and what it lies in, and a line in red under it
 * for a date that breaks the snapshot's rules. Edit opens the drawer: the two dates, the bar of the run on the period it
 * must lie in, the limits in one line, a button for the nearest good start and, for a code basis, the whole years.
 * The dates are staged; Apply writes both.
 */
export function RunPeriodSetting(props: RunPeriodProps) {
  const [open, setOpen] = useState(false);
  const { start, end, coverage, coverageOf, lockedReason } = props;
  const messages = periodMessages({ ...props, serverErrors: props.serverErrors });
  const span = describeSpan(start, end);
  const years = coverage ? coverageYears(coverage) : null;
  const meta = [span, years ? `${coverageOf} covers ${years}` : null].filter(Boolean).join(" · ");
  return (
    <>
      <SettingRow
        id="period"
        help="period"
        title="Run period"
        value={isRealDate(start) && isRealDate(end) ? `${start} → ${end}` : "Not set"}
        mono={isRealDate(start) && isRealDate(end)}
        meta={meta || null}
        state={lockedReason ? "locked" : null}
        lockedReason={lockedReason ?? undefined}
        error={lockedReason ? null : [messages.start, messages.end].filter(Boolean).join(" ") || null}
        action={lockedReason ? null : { label: "Edit", onClick: () => setOpen(true), expanded: open, reveals: ["start", "end"] }}
      />
      {open && <PeriodDrawer {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function PeriodDrawer({ onClose, ...props }: RunPeriodProps & { onClose: () => void }) {
  const id = useId();
  const { coverage, limits, offered, eyebrow } = props;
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
  return (
    <SettingDrawer
      eyebrow={eyebrow}
      title="Run period"
      help="period"
      returnTo="period"
      canApply={dirty}
      onApply={() => props.onChange(start, end)}
      onClose={onClose}
    >
      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="space-y-[7px]">
          <Label htmlFor={`${id}-start`} className={FIELD_LABEL}>
            Start
          </Label>
          <Input
            id={`${id}-start`}
            {...draftField("start")}
            type="date"
            className={`${FIELD_INPUT} font-mono md:text-sm`}
            min={coverage?.start}
            max={coverage?.end}
            value={start}
            aria-invalid={messages.start !== null || undefined}
            aria-describedby={`${id}-limits${messages.start ? ` ${id}-start-error` : ""}`}
            onChange={(e) => setStart(e.target.value)}
          />
          <div aria-live="polite">
            {messages.start && (
              <p id={`${id}-start-error`} className="text-xs text-destructive">
                {messages.start}
                {messages.suggestion && (
                  <>
                    {" "}
                    <Button
                      type="button"
                      variant="link"
                      onClick={() => setStart(messages.suggestion as string)}
                      className="h-auto min-h-8 p-0 text-xs"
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
            End
          </Label>
          <Input
            id={`${id}-end`}
            {...draftField("end")}
            type="date"
            className={`${FIELD_INPUT} font-mono md:text-sm`}
            min={coverage?.start}
            max={coverage?.end}
            value={end}
            aria-invalid={messages.end !== null || undefined}
            aria-describedby={`${id}-limits${messages.end ? ` ${id}-end-error` : ""}`}
            onChange={(e) => setEnd(e.target.value)}
          />
          <div aria-live="polite">
            {messages.end && (
              <p id={`${id}-end-error`} className="text-xs text-destructive">
                {messages.end}
              </p>
            )}
          </div>
        </div>
      </div>
      <div className="space-y-2">
        <RunPeriodBar coverage={coverage} start={start} end={end} />
        <p id={`${id}-limits`} className="text-sm text-muted-foreground">
          {limits ?? "The period the model snapshot covers isn't available, so the dates aren't checked against it here."}
        </p>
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

