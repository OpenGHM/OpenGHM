"use client";

import { useMemo, useState } from "react";
import { formatNumber, niceTicks, stepLabel } from "@/lib/output/view";

const W = 720;
const H = 300;
const M = { top: 20, right: 20, bottom: 36, left: 64 };
const INK = "#1f2937";
const MUTED = "#6b7280";
const GRID = "#e5e7eb";
const FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";
/** Ten lines that can be told apart on white; each also has its ID in the legend and in the readout. */
export const LINE_COLOURS = [
  "#1d4ed8",
  "#c2410c",
  "#15803d",
  "#7e22ce",
  "#be123c",
  "#0e7490",
  "#a16207",
  "#475569",
  "#db2777",
  "#4d7c0f",
];

export interface ChartLine {
  id: string;
  values: (number | null)[];
}

function tickLabel(ms: number, spanDays: number): string {
  const iso = new Date(ms).toISOString().slice(0, 10);
  if (spanDays >= 365 * 3) return iso.slice(0, 4);
  if (spanDays >= 60) return stepLabel(iso.slice(0, 7));
  return stepLabel(iso).replace(/ \d{4}$/, "");
}

/**
 * Several points' series on one hand-drawn SVG line chart, in the style of the Output card's single
 * series (`components/output/series-chart.tsx`, which draws one line): dates across, value up, a gap
 * where a value is null. Each line has its own colour, named in the legend below the chart.
 */
export function PointSeriesChart({
  dates,
  lines,
  units,
  title,
}: {
  dates: string[];
  lines: ChartLine[];
  units: string | null;
  title: string;
}) {
  const [hover, setHover] = useState<number | null>(null);

  const geometry = useMemo(() => {
    const xs = dates.map((d) => Date.parse(d));
    const real = lines.flatMap((l) => l.values.filter((v): v is number => v !== null));
    if (real.length === 0 || xs.length === 0 || xs.some((x) => Number.isNaN(x))) return null;
    let lo = Math.min(...real);
    let hi = Math.max(...real);
    if (lo === hi) {
      lo -= Math.abs(lo) * 0.1 || 1;
      hi += Math.abs(hi) * 0.1 || 1;
    }
    const yTicks = niceTicks(lo, hi, 5);
    const y0 = Math.min(lo, yTicks[0] ?? lo);
    const y1 = Math.max(hi, yTicks[yTicks.length - 1] ?? hi);
    const x0 = xs[0];
    const x1 = xs[xs.length - 1];
    const pw = W - M.left - M.right;
    const ph = H - M.top - M.bottom;
    const px = (x: number) => M.left + (x1 > x0 ? ((x - x0) / (x1 - x0)) * pw : pw / 2);
    const py = (y: number) => M.top + ph - ((y - y0) / (y1 - y0)) * ph;
    const spanDays = (x1 - x0) / 86_400_000;
    const xTicks = x1 > x0 ? Array.from({ length: 5 }, (_, i) => x0 + ((x1 - x0) * i) / 4) : [x0];
    // A run of values between gaps is one path.
    const paths = lines.map((line) => {
      const parts: string[] = [];
      let current = "";
      xs.forEach((x, i) => {
        const v = line.values[i];
        if (v === null || v === undefined) {
          if (current) parts.push(current);
          current = "";
        } else current += `${current ? "L" : "M"}${px(x).toFixed(1)},${py(v).toFixed(1)}`;
      });
      if (current) parts.push(current);
      return parts;
    });
    return { xs, px, py, yTicks, xTicks, paths, spanDays };
  }, [dates, lines]);

  if (!geometry) {
    return (
      <p className="rounded-xl bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
        There is no data at the chosen points for the period.
      </p>
    );
  }
  const { xs, px, py, yTicks, xTicks, paths, spanDays } = geometry;
  const dots = dates.length <= 60;
  const unitText = units ? ` (${units})` : "";

  const onMove = (event: React.MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * W;
    let best = -1;
    let bestDistance = Infinity;
    xs.forEach((t, i) => {
      const d = Math.abs(px(t) - x);
      if (d < bestDistance) {
        bestDistance = d;
        best = i;
      }
    });
    setHover(best >= 0 ? best : null);
  };

  const readout =
    hover === null
      ? ""
      : `${dates[hover]}  ·  ${lines
          .map((l) => `${l.id} ${l.values[hover] === null || l.values[hover] === undefined ? "no value" : formatNumber(l.values[hover] as number)}`)
          .join("  ·  ")}`;

  return (
    <div className="relative">
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        role="img"
        aria-label={`${title}: ${lines.length} point${lines.length === 1 ? "" : "s"}, ${dates.length} values each`}
        className="h-auto w-full rounded-xl border border-border"
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        <rect width={W} height={H} fill="#ffffff" />
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={M.left} x2={W - M.right} y1={py(t)} y2={py(t)} stroke={GRID} />
            <text x={M.left - 8} y={py(t) + 4} textAnchor="end" fontSize="11" fill={MUTED} fontFamily={FONT}>
              {formatNumber(t)}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <text key={t} x={px(t)} y={H - M.bottom + 18} textAnchor="middle" fontSize="11" fill={MUTED} fontFamily={FONT}>
            {tickLabel(t, spanDays)}
          </text>
        ))}
        <line x1={M.left} x2={M.left} y1={M.top} y2={H - M.bottom} stroke={MUTED} />
        <line x1={M.left} x2={W - M.right} y1={H - M.bottom} y2={H - M.bottom} stroke={MUTED} />
        <text x={M.left} y={13} fontSize="12" fontWeight="600" fill={INK} fontFamily={FONT}>
          {title}
          {unitText}
        </text>
        {paths.map((parts, li) =>
          parts.map((d, i) => (
            <path key={`${li}-${i}`} d={d} fill="none" stroke={LINE_COLOURS[li % LINE_COLOURS.length]} strokeWidth="1.6" strokeLinejoin="round" />
          ))
        )}
        {dots &&
          lines.map((line, li) =>
            xs.map((x, i) =>
              line.values[i] === null || line.values[i] === undefined ? null : (
                <circle key={`${li}-${i}`} cx={px(x)} cy={py(line.values[i] as number)} r="2.2" fill={LINE_COLOURS[li % LINE_COLOURS.length]} />
              )
            )
          )}
        {hover !== null && (
          <line x1={px(xs[hover])} x2={px(xs[hover])} y1={M.top} y2={H - M.bottom} stroke={MUTED} strokeDasharray="3 3" pointerEvents="none" />
        )}
      </svg>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px]" aria-label="Lines in the chart">
        {lines.map((line, li) => (
          <li key={line.id} className="flex items-center gap-1.5">
            <span aria-hidden="true" className="inline-block h-0.5 w-4 rounded" style={{ backgroundColor: LINE_COLOURS[li % LINE_COLOURS.length] }} />
            <span className="font-mono">{line.id}</span>
          </li>
        ))}
      </ul>
      <p className="mt-1.5 min-h-5 font-mono text-xs break-words text-muted-foreground" aria-live="polite">
        {readout}
      </p>
    </div>
  );
}
