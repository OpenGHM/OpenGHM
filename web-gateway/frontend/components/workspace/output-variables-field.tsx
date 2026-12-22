"use client";

import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, Search, X } from "lucide-react";
import { draftField } from "@/components/workspace/draft-field";
import type { TrackingGroup } from "@/lib/workspace/tracking-outputs";
import {
  FLAT_LIST_LIMIT,
  groupVariables,
  matchesVariable,
  type VariableItem,
} from "@/lib/workspace/variable-groups";

/** A variable the draft can be asked to write, and what to call it. */
export interface VariableOption extends VariableItem {
  /** False for a variable the snapshot does not list (it is in the draft only
   *  because it was stored there). */
  listed: boolean;
}

const CHECKBOX = "size-4 shrink-0 rounded border-border accent-primary";
const TEXT_BUTTON =
  "inline-flex min-h-10 items-center rounded px-1.5 text-[13px] font-medium text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:text-muted-foreground disabled:no-underline sm:min-h-7";

/** How often WBM writes a chosen variable (WBM 26.10.0): at the output time step, or once a month only (smaller
 *  output). Two small buttons, one pressed; the name is in the label so a screen reader hears whose it is. */
export function StepChoice({
  name,
  monthly,
  onChange,
}: {
  name: string;
  monthly: boolean;
  onChange: (monthly: boolean) => void;
}) {
  const button = (isMonthly: boolean, label: string, hint: string) => (
    <button
      type="button"
      aria-pressed={monthly === isMonthly}
      aria-label={`${name}: ${hint}`}
      title={hint}
      onClick={() => onChange(isMonthly)}
      className={`inline-flex h-7 items-center rounded px-2 text-[13px] font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
        monthly === isMonthly ? "bg-card text-foreground shadow-sm ring-1 ring-border" : "text-muted-foreground hover:text-foreground"
      }`}
    >
      {label}
    </button>
  );
  return (
    <span role="group" aria-label={`How ${name} is written`} className="flex shrink-0 items-center rounded-md bg-muted p-0.5">
      {button(false, "Daily", "Daily")}
      {button(true, "Monthly", "Monthly only, smaller output")}
    </span>
  );
}

function Option({
  option,
  checked,
  onToggle,
  showUnlisted,
  monthly,
  onStep,
}: {
  option: VariableOption;
  checked: boolean;
  onToggle: (name: string) => void;
  showUnlisted: boolean;
  /** Null when the version has no per-variable choice; else whether this one is written monthly only. */
  monthly: boolean | null;
  onStep: (name: string, monthly: boolean) => void;
}) {
  return (
    <div className="flex min-h-10 items-center gap-2 sm:min-h-8">
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" checked={checked} onChange={() => onToggle(option.name)} className={CHECKBOX} />
        <span className="min-w-0 truncate font-mono text-[14px]" title={option.title ?? option.name}>
          {option.name}
        </span>{" "}
        {!option.listed && showUnlisted && (
          <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 font-mono text-[13px] text-muted-foreground">
            not in this snapshot
          </span>
        )}
      </label>
      {checked && monthly !== null && <StepChoice name={option.name} monthly={monthly} onChange={(m) => onStep(option.name, m)} />}
    </div>
  );
}

/** Each reason the group's unchosen outputs cannot be chosen, said once: for the whole group when every one shares it,
 *  else naming the outputs it holds back (by their suffix when they share one). */
function blockedNotes(group: TrackingGroup, chosen: ReadonlySet<string>): string[] {
  const byReason = new Map<string, string[]>();
  for (const o of group.options) {
    if (o.disabled === null || chosen.has(o.name)) continue;
    byReason.set(o.disabled, [...(byReason.get(o.disabled) ?? []), o.name]);
  }
  return [...byReason].map(([reason, names]) => {
    if (names.length === group.options.length) return `${reason}.`;
    const suffixes = [...new Set(names.map((n) => n.slice(n.lastIndexOf("_"))))];
    const which = suffixes.length === 1 ? `The ${suffixes[0]} outputs` : names.join(", ");
    return `${which}: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}.`;
  });
}

/** The tracking outputs, one small group per process WBM turns on from them: a heading, what choosing them does, a
 *  warning where WBM would cancel it, and the checkboxes. An output the draft cannot run is left out until the switch
 *  by the heading shows it, disabled with its reason (one already ticked is always listed and can be unticked). */
function TrackingOutputs({
  groups,
  chosen,
  onToggle,
  monthly,
  onStep,
}: {
  groups: readonly TrackingGroup[];
  chosen: ReadonlySet<string>;
  onToggle: (name: string) => void;
  monthly: ReadonlySet<string> | null;
  onStep: (name: string, monthly: boolean) => void;
}) {
  const [showBlocked, setShowBlocked] = useState(false);
  const listId = useId();
  const isBlocked = (o: TrackingGroup["options"][number]) => o.disabled !== null && !chosen.has(o.name);
  const blockedCount = groups.reduce((n, g) => n + g.options.filter(isBlocked).length, 0);
  const shown = groups
    .map((g) => ({ ...g, options: showBlocked ? g.options : g.options.filter((o) => !isBlocked(o)) }))
    .filter((g) => g.options.length > 0);
  return (
    <section aria-label="Tracking outputs" data-tracking-outputs className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-foreground">Tracking outputs</h4>
        {blockedCount > 0 && (
          <button
            type="button"
            role="switch"
            aria-checked={showBlocked}
            aria-controls={listId}
            onClick={() => setShowBlocked((v) => !v)}
            className="inline-flex min-h-8 items-center gap-2 rounded-md px-1 text-[13px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span
              aria-hidden="true"
              className={`relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition-colors motion-reduce:transition-none ${showBlocked ? "bg-primary" : "bg-muted-foreground/30"}`}
            >
              <span
                className={`absolute top-0.5 left-0.5 size-3.5 rounded-full bg-white shadow-sm transition-transform motion-reduce:transition-none ${showBlocked ? "translate-x-3.5" : ""}`}
              />
            </span>
            Show {blockedCount} that can&apos;t be chosen
          </button>
        )}
      </div>
      <div id={listId} className="space-y-3 rounded-xl border bg-muted/40 p-3.5">
        {shown.length === 0 && (
          <p className="text-[13px] text-muted-foreground">None of these can run with the data in the repository.</p>
        )}
        {shown.map((group) => (
          <div key={group.key} role="group" aria-label={group.name} data-tracking-group={group.key} className="space-y-1">
            <p className="text-sm font-medium text-foreground">{group.name}</p>
            <p className="text-[13px] text-muted-foreground">{group.note}</p>
            {group.warning && (
              <p className="flex items-start gap-1.5 text-[13px] text-warning">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                {group.warning}
              </p>
            )}
            {showBlocked && blockedNotes(group, chosen).map((note) => (
              <p key={note} className="text-[13px] text-muted-foreground">
                {note}
              </p>
            ))}
            <ul className={`${monthly ? WIDE_GRID : GRID} pl-0`}>
              {group.options.map((o) => {
                const checked = chosen.has(o.name);
                const blocked = o.disabled !== null && !checked;
                return (
                  <li key={o.name} className="flex min-h-10 items-center gap-2 sm:min-h-8">
                    <label
                      title={blocked ? (o.disabled ?? undefined) : undefined}
                      className={`flex min-w-0 flex-1 items-center gap-2 text-sm ${blocked ? "cursor-not-allowed text-muted-foreground" : "cursor-pointer"}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={blocked}
                        onChange={() => onToggle(o.name)}
                        className={CHECKBOX}
                      />
                      <span className="min-w-0 truncate font-mono text-[14px]">{o.name}</span>
                    </label>
                    {checked && monthly && (
                      <StepChoice name={o.name} monthly={monthly.has(o.name)} onChange={(m) => onStep(o.name, m)} />
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

const GRID = "grid grid-cols-1 gap-x-3 min-[420px]:grid-cols-2 sm:grid-cols-3";
/** Fewer columns where each chosen name carries its Daily / Monthly choice. */
const WIDE_GRID = "grid grid-cols-1 gap-x-3 sm:grid-cols-2";

/** One group's checkbox: ticked when all its variables are, dashed when some are. */
function GroupToggle({
  base,
  total,
  chosen,
  onChange,
}: {
  base: string;
  total: number;
  chosen: number;
  onChange: (on: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = chosen > 0 && chosen < total;
  }, [chosen, total]);
  return (
    <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm font-medium text-foreground sm:min-h-8">
      <input
        ref={ref}
        type="checkbox"
        checked={chosen === total}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={`${base}: all ${total} variables`}
        className={CHECKBOX}
      />
      {base}
      <span className="text-[13px] font-normal text-muted-foreground">
        {chosen} of {total}
      </span>
    </label>
  );
}

/**
 * The list of output variables to tick: a short one (up to `FLAT_LIST_LIMIT`) is just the checkboxes; a longer one adds a
 * search box and groups the names that share a base (`variable-groups.ts`: `runoff`, `runoff_ps`, `runoff_pu`) under a
 * heading that ticks the whole group, the names that share nothing following as "Other variables". "Select all" and
 * "Clear" act on what is shown, so with a search typed they act on the matches. `onChange` gets the whole new selection.
 * The search box (or the first checkbox of a short list) is what an Edit link to the variables sends focus to.
 */
export function VariablesChooser({
  options,
  selected,
  hasSnapshot,
  tracking = [],
  monthly = null,
  onChange,
  describedBy,
}: {
  options: readonly VariableOption[];
  selected: readonly string[];
  hasSnapshot: boolean;
  /** Outputs the snapshot does not list that turn on a tracking process (`trackingGroups`): their own group. */
  tracking?: readonly TrackingGroup[];
  /** The chosen names written monthly only (WBM 26.10.0); null where the version has no such choice. */
  monthly?: readonly string[] | null;
  /** The whole new selection and, when `monthly` is offered, which of it is monthly only (always a subset). */
  onChange: (names: string[], monthly?: string[]) => void;
  describedBy?: string;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const long = options.length > FLAT_LIST_LIMIT;
  const searching = long && query.trim() !== "";
  const shown = searching ? options.filter((o) => matchesVariable(o, query)) : options;
  const chosen = new Set(selected);
  const shownChosen = shown.filter((o) => chosen.has(o.name)).length;

  const monthlySet = monthly === null ? null : new Set(monthly);
  const emit = (names: string[], months: ReadonlySet<string> | null) =>
    onChange(names, months === null ? undefined : names.filter((n) => months.has(n)));
  const toggle = (name: string) =>
    emit(chosen.has(name) ? selected.filter((n) => n !== name) : [...selected, name], monthlySet);
  const setMany = (names: readonly string[], on: boolean) => {
    const set = new Set(names);
    emit(on ? [...new Set([...selected, ...names])] : selected.filter((n) => !set.has(n)), monthlySet);
  };
  const setStep = (name: string, isMonthly: boolean) => {
    if (monthlySet === null) return;
    const next = new Set(monthlySet);
    if (isMonthly) next.add(name);
    else next.delete(name);
    emit([...selected], next);
  };
  /** Every chosen name that is shown, daily or monthly only. */
  const setStepMany = (names: readonly string[], isMonthly: boolean) => {
    if (monthlySet === null) return;
    const next = new Set(monthlySet);
    for (const n of names) {
      if (!chosen.has(n)) continue;
      if (isMonthly) next.add(n);
      else next.delete(n);
    }
    emit([...selected], next);
  };

  // a search narrows the tracking outputs as it does the list
  const shownTracking = tracking
    .map((g) => ({ ...g, options: searching ? g.options.filter((o) => matchesVariable({ name: o.name, title: null }, query)) : g.options }))
    .filter((g) => g.options.length > 0);

  const groups = long ? groupVariables(shown) : [{ base: null, items: [...shown] }];
  const grouped = long && groups.some((g) => g.base !== null);

  return (
    <fieldset className="min-w-0 space-y-3" aria-describedby={describedBy}>
      <legend className="sr-only">Output variables</legend>
      {(long || options.length > 1) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {long && (
            <div className="flex h-10 min-w-0 flex-1 basis-60 items-center gap-2 rounded-xl border border-input bg-card px-3 transition-shadow focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 sm:h-9">
              <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <input
                id={`${id}-search`}
                {...draftField("variables")}
                type="search"
                aria-label="Search output variables"
                placeholder="Search variables…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-cancel-button]:appearance-none"
              />
              {query !== "" && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setQuery("")}
                  className="-mr-2 inline-flex size-10 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:size-8"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              )}
            </div>
          )}
          {options.length > 1 && (
            <div className="ml-auto flex flex-wrap items-center gap-1">
              {monthlySet !== null && (
                <>
                  <button
                    type="button"
                    className={TEXT_BUTTON}
                    disabled={shownChosen === 0 || shown.every((o) => !chosen.has(o.name) || monthlySet.has(o.name))}
                    onClick={() => setStepMany(shown.map((o) => o.name), true)}
                  >
                    {searching ? "Chosen shown: monthly" : "All chosen: monthly"}
                  </button>
                  <button
                    type="button"
                    className={TEXT_BUTTON}
                    disabled={shownChosen === 0 || shown.every((o) => !chosen.has(o.name) || !monthlySet.has(o.name))}
                    onClick={() => setStepMany(shown.map((o) => o.name), false)}
                  >
                    {searching ? "Chosen shown: daily" : "All chosen: daily"}
                  </button>
                </>
              )}
              <button
                type="button"
                className={TEXT_BUTTON}
                disabled={shownChosen === shown.length}
                onClick={() => setMany(shown.map((o) => o.name), true)}
              >
                {searching ? "Select shown" : "Select all"}
              </button>
              <button
                type="button"
                className={TEXT_BUTTON}
                disabled={shownChosen === 0}
                onClick={() => setMany(shown.map((o) => o.name), false)}
              >
                {searching ? "Clear shown" : "Clear"}
              </button>
            </div>
          )}
        </div>
      )}

      {options.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No output variables are known for this draft.</p>
      ) : shown.length === 0 && shownTracking.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          No variable matches &lsquo;{query.trim()}&rsquo;.
        </p>
      ) : shown.length === 0 ? null : (
        <div
          {...(long ? {} : draftField("variables"))}
          className={
            long
              ? "max-h-80 space-y-3 overflow-y-auto rounded-xl border bg-muted/40 p-3.5"
              : "rounded-xl border bg-muted/40 px-3.5 py-1"
          }
        >
          {groups.map((group) => {
            const names = group.items.map((o) => o.name);
            return (
              <div key={group.base ?? "other"} className={grouped ? "space-y-0.5" : undefined}>
                {grouped &&
                  (group.base === null ? (
                    <p className="flex min-h-8 items-center text-sm font-medium text-foreground">
                      Other variables
                    </p>
                  ) : (
                    <GroupToggle
                      base={group.base}
                      total={group.items.length}
                      chosen={names.filter((n) => chosen.has(n)).length}
                      onChange={(on) => setMany(names, on)}
                    />
                  ))}
                <div className={`${monthlySet !== null ? WIDE_GRID : GRID} ${grouped ? "pl-6" : ""}`}>
                  {group.items.map((o) => (
                    <Option
                      key={o.name}
                      option={o}
                      checked={chosen.has(o.name)}
                      onToggle={toggle}
                      showUnlisted={hasSnapshot}
                      monthly={monthlySet === null ? null : monthlySet.has(o.name)}
                      onStep={setStep}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {shownTracking.length > 0 && <TrackingOutputs groups={shownTracking} chosen={chosen} onToggle={toggle} monthly={monthlySet} onStep={setStep} />}
    </fieldset>
  );
}
