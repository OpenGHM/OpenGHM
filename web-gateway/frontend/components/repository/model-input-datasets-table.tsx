"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { ScrollX } from "@/components/ui/scroll-x";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { buildSources, sourceNumbers } from "@/lib/repository/model-input-sources";
import type { ModelInput } from "@/lib/repository/types";

const INITIAL_ROWS = 8;

const slug = (label: string) => `subcategory-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x"}`;

export function ModelInputDatasetsTable({
  datasets,
}: {
  datasets: ModelInput["datasets"];
}) {
  const [expanded, setExpanded] = useState(false);
  const pending = useRef<string | null>(null);

  // After a chip expands the table, the header it asked for now exists: bring it into view.
  useEffect(() => {
    const id = pending.current;
    if (!id) return;
    pending.current = null;
    const el = document.getElementById(id);
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "start" });
    el.focus({ preventScroll: true });
  }, [expanded]);

  const total = datasets.length;
  const hasMore = total > INITIAL_ROWS;
  const numbers = sourceNumbers(buildSources(datasets));

  // Every dataset grouped by subcategory, in order of first appearance, those without one last. A group's
  // count is all of its datasets; collapsed, the first INITIAL_ROWS rows in that grouped order are shown.
  type Row = ModelInput["datasets"][number];
  type Group = { label: string; rows: Row[]; count: number };
  const all: Group[] = [];
  const byLabel = new Map<string, Group>();
  let none: Group | undefined;
  for (const d of datasets) {
    let g: Group | undefined;
    if (d.subcategory) {
      g = byLabel.get(d.subcategory);
      if (!g) {
        g = { label: d.subcategory, rows: [], count: 0 };
        byLabel.set(d.subcategory, g);
        all.push(g);
      }
    } else {
      none ??= { label: "No subcategory", rows: [], count: 0 };
      g = none;
    }
    g.rows.push(d);
    g.count += 1;
  }
  if (none) all.push(none);
  let room = expanded ? total : INITIAL_ROWS;
  const groups = all.flatMap((g) => {
    if (room <= 0) return [];
    const rows = g.rows.slice(0, room);
    room -= rows.length;
    return [{ ...g, rows }];
  });

  // Slugs must be unique even if two labels slug alike.
  const ids = new Map<string, string>();
  const used = new Set<string>();
  for (const g of all) {
    let id = slug(g.label);
    while (used.has(id)) id += "-2";
    used.add(id);
    ids.set(g.label, id);
  }
  const hasSubcategories = all.some((g) => g !== none);

  const jump = (e: React.MouseEvent, g: Group) => {
    e.preventDefault();
    const id = ids.get(g.label)!;
    const visible = groups.find((v) => v.label === g.label)?.rows.length === g.count;
    if (visible) {
      pending.current = id;
      const el = document.getElementById(id);
      if (el) {
        const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        el.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "start" });
        el.focus({ preventScroll: true });
        pending.current = null;
      }
    } else {
      pending.current = id;
      setExpanded(true);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {hasSubcategories && (
        <nav aria-label="Jump to a subcategory">
          <ul className="flex flex-wrap items-center gap-1.5">
            {all.map((g) => (
              <li key={g.label}>
                <a
                  href={`#${ids.get(g.label)}`}
                  onClick={(e) => jump(e, g)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-muted px-2 py-0.5 text-[11.5px] font-medium text-foreground/85 transition-colors outline-none hover:bg-secondary hover:text-secondary-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  {g.label}
                  <span className="font-mono text-[11px] text-muted-foreground">{g.count}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <ScrollX className="overflow-hidden rounded-[14px] border border-border/70" fadeClassName="from-card">
        <Table className="min-w-[760px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Code</TableHead>
              <TableHead>Name</TableHead>
              <TableHead>Unit</TableHead>
              <TableHead>Time series</TableHead>
              <TableHead>Source</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((g) => (
              <Fragment key={g.label}>
                <TableRow id={ids.get(g.label)} tabIndex={-1} className="scroll-mt-24 bg-muted/60 outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50">
                  <TableCell colSpan={5} className="py-2">
                    <span className="inline-flex items-center gap-2 text-[13px] font-semibold">
                      {g.label}
                      <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold text-secondary-foreground">
                        {g.count}
                      </span>
                    </span>
                  </TableCell>
                </TableRow>
                {g.rows.map((d) => {
                  const n = numbers.get(d.citation);
                  return (
                    <TableRow key={d.init}>
                      <TableCell className="min-w-56 py-3 whitespace-normal">
                        <div className="font-mono text-[13px] font-semibold whitespace-nowrap">{d.code}</div>
                        <div className="mt-0.5 font-mono text-[11.5px] leading-snug text-muted-foreground" title={d.init}>
                          {d.init.split("/").map((part, i, all) => (
                            <Fragment key={i}>
                              {part}
                              {i < all.length - 1 && (
                                <>
                                  /<wbr />
                                </>
                              )}
                            </Fragment>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-normal text-foreground/90">{d.name ?? "—"}</TableCell>
                      <TableCell className="font-mono text-[13px] text-foreground/75">{d.unit || "—"}</TableCell>
                      <TableCell className="text-foreground/90">{d.timeSeries ?? "—"}</TableCell>
                      <TableCell>
                        {n ? (
                          <a
                            href={`#source-${n}`}
                            aria-label={`Source ${n}`}
                            className="rounded font-mono text-[13px] text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                          >
                            [{n}]
                          </a>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      </ScrollX>

      {hasMore && (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1.5 self-start rounded-[10px] bg-muted px-3.5 py-[9px] text-[13.5px] font-semibold transition-colors outline-none hover:bg-secondary hover:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {expanded ? (
            <>
              <ChevronUp className="size-4" />
              Show less
            </>
          ) : (
            <>
              <ChevronDown className="size-4" />
              Show {total - INITIAL_ROWS} more
            </>
          )}
        </button>
      )}
    </div>
  );
}
