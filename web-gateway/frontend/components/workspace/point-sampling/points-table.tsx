"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { kmText, POINT_STATUS_TEXT } from "@/lib/point-sampling/format";
import { MAX_CHART_POINTS, type SampledPoint } from "@/lib/point-sampling/types";

const deg = (v: number | null) => (v === null ? "" : String(Number(v.toFixed(5))));

/**
 * What came of each point: where it was asked, whether it is on the network, where it snapped and how far.
 * A point with a series has a checkbox that puts it in the chart, at most `MAX_CHART_POINTS` at a time.
 */
export function PointsTable({
  points,
  selected,
  onToggle,
  hasSeries,
}: {
  points: SampledPoint[];
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  /** Whether the point has a column in the series (an `outside` point does not). */
  hasSeries: (point: SampledPoint) => boolean;
}) {
  const full = selected.size >= MAX_CHART_POINTS;
  return (
    <div className="overflow-x-auto rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-10">
              <span className="sr-only">In chart</span>
            </TableHead>
            <TableHead>ID</TableHead>
            <TableHead>Longitude</TableHead>
            <TableHead>Latitude</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Snapped longitude</TableHead>
            <TableHead>Snapped latitude</TableHead>
            <TableHead>Distance</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {points.map((p) => {
            const series = hasSeries(p);
            const checked = selected.has(p.id);
            return (
              <TableRow key={p.id}>
                <TableCell>
                  {series ? (
                    <Checkbox
                      checked={checked}
                      disabled={!checked && full}
                      onCheckedChange={() => onToggle(p.id)}
                      aria-label={`Show ${p.id} in the chart`}
                    />
                  ) : null}
                </TableCell>
                <TableCell className="font-mono text-[13px]">{p.id}</TableCell>
                <TableCell className="tabular-nums">{deg(p.lon)}</TableCell>
                <TableCell className="tabular-nums">{deg(p.lat)}</TableCell>
                <TableCell className="min-w-44 whitespace-normal">{POINT_STATUS_TEXT[p.status]}</TableCell>
                <TableCell className="tabular-nums">{deg(p.snap_lon)}</TableCell>
                <TableCell className="tabular-nums">{deg(p.snap_lat)}</TableCell>
                <TableCell className="tabular-nums">{kmText(p.snap_km)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
