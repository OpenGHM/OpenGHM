"use client";

import { useEffect, useRef, useState } from "react";
import { Droplets, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { canonicalForks, forkPaths, withoutForks, type DatasetFork } from "@/lib/workspace/dataset-forks";
import {
  pathsBelow,
  planNaturalFlow,
  type CustomParams,
  type ParamModule,
} from "@/lib/workspace/model-parameters";
import { allOutputNames } from "@/lib/workspace/monthly-outputs";

const NO_NAMES: readonly string[] = [];

/** What an applied preset keeps, to put the modules back: what was set of them (and of their copies),
 *  the output variables it removed, and which of them were opened (switched on, nothing chosen yet). */
interface Applied {
  /** The modules it switched off, with the output variables each one's switch-off required. */
  modules: { path: string; name: string; outputs: string[] }[];
  names: string[];
  paths: string[];
  custom: CustomParams;
  forks: DatasetFork[];
  opened: string[];
  removedVariables: string[];
  /** Those of `removedVariables` that were written monthly only, so they come back as they were. */
  removedMonthly: string[];
}

/**
 * The natural-flow preset at the top of the Water use step: one action that switches off whichever
 * human water-use modules are on (`mods`), each as its own switch does: the same `custom_params`
 * keys, and the copies of its datasets dropped. A module's `unlocks_outputs` that the draft still
 * lists would make the backend refuse its switch-off, so when there are some the action first says
 * which output variables it will also remove, and waits for a yes. Afterwards it says what it
 * switched off, with one Undo that puts those modules (and the variables) back.
 */
export function NaturalFlowPreset({
  mods,
  custom,
  forks,
  variables,
  monthly = NO_NAMES,
  opened,
  onApply,
  onOpenedChange,
}: {
  /** The human water-use modules that are on and can be switched off. */
  mods: readonly ParamModule[];
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  /** The draft's daily output variables; undefined where the section cannot change them. */
  variables?: readonly string[];
  /** The names it writes monthly only (`Output_vars_m`): the backend refuses a switch-off for one of these too. */
  monthly?: readonly string[];
  opened: ReadonlySet<string>;
  /** Set `custom_params`, the forks and the output variables (daily, and monthly only) in one change. */
  onApply: (custom: CustomParams | null, forks: DatasetFork[] | null, variables?: string[], monthly?: string[]) => void;
  onOpenedChange: (path: string, on: boolean) => void;
}) {
  const [applied, setApplied] = useState<Applied | null>(null);
  const [asking, setAsking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const canRemove = variables !== undefined;
  const written = allOutputNames(variables ?? [], monthly);
  const plan = planNaturalFlow(mods, custom, written, opened);
  // Without a way to change the variables the preset still switches off, and the backend says so.
  const removed = canRemove ? plan.removedVariables : [];

  const apply = () => {
    const paths = mods.flatMap(pathsBelow);
    const below = new Set(paths);
    setApplied({
      modules: mods.map((mod) => ({ path: mod.path, name: mod.name, outputs: mod.unlocks_outputs ?? [] })),
      names: mods.map((mod) => mod.name),
      paths,
      custom: Object.fromEntries(Object.entries(custom ?? {}).filter(([path]) => below.has(path))),
      forks: (forks ?? []).filter((fork) => below.has(fork.path)),
      opened: mods.filter((mod) => opened.has(mod.path)).map((mod) => mod.path),
      removedVariables: removed,
      removedMonthly: removed.filter((name) => monthly.includes(name)),
    });
    for (const mod of mods) onOpenedChange(mod.path, false);
    setAsking(false);
    const dropForks = forkPaths(forks).some((path) => below.has(path));
    onApply(plan.custom, dropForks ? withoutForks(forks, paths) : (forks as DatasetFork[] | null), ...without(removed));
  };

  /** The two output lists without `names`, and with those of `applied` put back in the list each was in. */
  const without = (names: readonly string[]): [string[]?, string[]?] =>
    canRemove ? [(variables ?? []).filter((n) => !names.includes(n)), monthly.filter((n) => !names.includes(n))] : [];
  const withBack = (names: readonly string[], from: Applied): [string[]?, string[]?] => {
    if (!canRemove) return [];
    const missing = names.filter((name) => !written.includes(name));
    return [
      [...(variables ?? []), ...missing.filter((name) => !from.removedMonthly.includes(name))],
      [...monthly, ...missing.filter((name) => from.removedMonthly.includes(name))],
    ];
  };

  const undo = () => {
    if (!applied) return;
    const below = new Set(applied.paths);
    const kept = Object.fromEntries(Object.entries(custom ?? {}).filter(([path]) => !below.has(path)));
    const merged = { ...kept, ...applied.custom };
    const mergedForks = canonicalForks([...(withoutForks(forks, applied.paths) ?? []), ...applied.forks]);
    for (const path of applied.opened) onOpenedChange(path, true);
    onApply(
      Object.keys(merged).length > 0 ? merged : null,
      mergedForks,
      ...withBack(applied.removedVariables, applied)
    );
    setApplied(null);
    setAsking(false);
  };

  // A process switched back on by its own row (its Undo) is no longer switched off by the baseline: its outputs come
  // back with it, and the note names only what is still off. One that an output ticked in Outputs brought back already
  // has the outputs the person wants: the others stay removed.
  const onAgain = applied ? applied.modules.filter((m) => mods.some((mod) => mod.path === m.path)) : [];
  useEffect(() => {
    if (!applied || onAgain.length === 0) return;
    const back = new Set(onAgain.filter((m) => !m.outputs.some((name) => written.includes(name))).flatMap((m) => m.outputs));
    const restore = applied.removedVariables.filter((name) => back.has(name));
    const left = applied.modules.filter((m) => !onAgain.includes(m));
    const kept = new Set(left.flatMap((m) => m.outputs));
    if (canRemove && restore.length > 0) {
      onApply(custom, forks as DatasetFork[] | null, ...withBack(restore, applied));
    }
    setApplied(
      left.length === 0
        ? null
        : {
            ...applied,
            modules: left,
            names: left.map((m) => m.name),
            removedVariables: applied.removedVariables.filter((name) => kept.has(name)),
          },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onAgain.map((m) => m.path).join("|")]);

  if (mods.length === 0 && !applied) return null;

  return (
    <div
      data-natural-flow
      // on the whole card: after the click the focus is still on the button that opened the question
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !asking) return;
        event.stopPropagation();
        setAsking(false);
        trigger.current?.focus();
      }}
      className="space-y-2.5 rounded-xl border border-border/70 bg-muted/20 px-3.5 py-3"
    >
      {mods.length > 0 && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="min-w-0 space-y-0.5">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <Droplets className="size-3.5 shrink-0" aria-hidden="true" />
              Natural-flow baseline
            </p>
            <p className="text-[13px] leading-normal text-muted-foreground">
              Human water use changes the flow: switch it off to compare the simulation against a natural-flow
              baseline. On now: {mods.map((mod) => mod.name).join(", ")}.
            </p>
          </div>
          <Button
            ref={trigger}
            type="button"
            variant="outline"
            size="sm"
            className="min-h-10 shrink-0 sm:min-h-8"
            aria-expanded={removed.length > 0 ? asking : undefined}
            onClick={() => (removed.length > 0 ? setAsking(true) : apply())}
          >
            Switch off human water use
          </Button>
        </div>
      )}

      {asking && removed.length > 0 && (
        <div
          role="group"
          aria-label="Confirm the natural-flow baseline"
          className="space-y-2 border-t border-border/60 pt-2.5"
        >
          <p className="text-[13px] text-foreground">
            This also removes {removed.length === 1 ? "an output variable that needs" : `${removed.length} output variables that need`}{" "}
            these modules:{" "}
            <span className="font-mono text-muted-foreground">{removed.join(", ")}</span>. Undo puts them back.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" className="min-h-10 sm:min-h-8" onClick={apply}>
              Switch off and remove them
            </Button>
            <Button type="button" variant="outline" size="sm" className="min-h-10 sm:min-h-8" onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {applied && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border/60 pt-2.5 first:border-t-0 first:pt-0"
        >
          <p className="min-w-0 text-[13px] text-foreground">
            Switched off: {applied.names.join(", ")}.
            {applied.removedVariables.length > 0 && (
              <span className="text-muted-foreground"> Removed from the output: {applied.removedVariables.join(", ")}.</span>
            )}
          </p>
          <Button type="button" variant="ghost" size="sm" className="min-h-10 shrink-0 sm:min-h-8" onClick={undo}>
            <Undo2 className="size-3.5" aria-hidden="true" />
            Undo
          </Button>
        </div>
      )}
    </div>
  );
}
