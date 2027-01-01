"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchPointSamplingResult } from "@/lib/point-sampling/api";
import { describePointSamplingFailure, periodText } from "@/lib/point-sampling/format";
import { DEFAULT_CHART_POINTS, MAX_CHART_POINTS, type PointSampling, type PointSamplingResult } from "@/lib/point-sampling/types";
import { PointSeriesChart } from "./point-series-chart";
import { PointsTable } from "./points-table";

/**
 * A finished sampling's points and chart. The points are in the record already; the series is read once
 * (`/result`) and the first `DEFAULT_CHART_POINTS` points that have one are drawn. A failed read says why
 * and keeps the table; the CSV downloads do not depend on it.
 */
export function PointSamplingResultView({
  sampling,
  units,
  label,
}: {
  sampling: PointSampling;
  units: string | null;
  label: string;
}) {
  const [result, setResult] = useState<PointSamplingResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<Set<string> | null>(null);

  useEffect(() => {
    let stopped = false;
    void fetchPointSamplingResult(sampling.job_id, sampling.id)
      .then((answer) => {
        if (stopped) return;
        if (answer.ok) {
          setResult(answer.data);
          setProblem(null);
        } else setProblem(describePointSamplingFailure(answer, "read the result"));
      })
      .catch(() => {
        if (!stopped) setProblem("The result could not be read. Try again in a moment.");
      });
    return () => {
      stopped = true;
    };
  }, [sampling.job_id, sampling.id, attempt]);

  const points = useMemo(() => result?.points ?? sampling.result?.points ?? [], [result, sampling.result]);
  const hasSeries = useMemo(() => {
    const names = new Set(Object.keys(result?.series ?? {}));
    return (p: { id: string; status: string }) => names.has(p.id) && p.status !== "outside";
  }, [result]);

  // Until the person ticks anything: the first few points that have a series.
  const chosen = useMemo(() => {
    if (selected) return selected;
    return new Set(points.filter(hasSeries).slice(0, DEFAULT_CHART_POINTS).map((p) => p.id));
  }, [selected, points, hasSeries]);

  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else if (next.size < MAX_CHART_POINTS) next.add(id);
    setSelected(next);
  };

  const lines = useMemo(
    () =>
      result
        ? points.filter((p) => chosen.has(p.id) && result.series[p.id]).map((p) => ({ id: p.id, values: result.series[p.id] }))
        : [],
    [result, points, chosen]
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <h4 className="text-[15px] font-semibold">Series</h4>
        {problem ? (
          <div role="alert" className="flex flex-col items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-[13.5px] text-status-failed">
            <p className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{problem}</span>
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => {
                setProblem(null);
                setAttempt((n) => n + 1);
              }}>
              Try again
            </Button>
          </div>
        ) : result === null ? (
          <div role="status" aria-label="Loading the series">
            <Skeleton className="h-[300px] w-full rounded-xl" />
            <span className="sr-only">
              <Loader2 aria-hidden="true" /> Loading the series
            </span>
          </div>
        ) : (
          <>
            <PointSeriesChart dates={result.dates} lines={lines} units={units && label.includes(`(${units})`) ? null : units} title={`${label}, ${periodText(sampling)}`} />
            <p className="text-[13px] text-muted-foreground">
              {lines.length === 0
                ? "Tick a point in the table to draw it."
                : `Showing ${lines.length} of ${Object.keys(result.series).length} points with a series. The chart draws at most ${MAX_CHART_POINTS} at once.`}
            </p>
          </>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <h4 className="text-[15px] font-semibold">Points</h4>
        {points.length === 0 ? (
          <p className="text-sm text-muted-foreground">This sampling did not report its points. The CSV files have them.</p>
        ) : (
          <PointsTable points={points} selected={chosen} onToggle={toggle} hasSeries={hasSeries} />
        )}
      </div>
    </div>
  );
}
