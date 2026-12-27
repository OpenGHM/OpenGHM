"use client";

/** The filter widgets: what a group of `CATALOGUE_FILTER_GROUPS` is made of. `CatalogueFilterBody` picks one. */
import { useId, useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import { facetOptionLabel } from "@/lib/repository/catalogue";
import { SPATIAL_RES_PRESETS } from "@/lib/repository/data";
import {
  RESOLUTION_UNITS,
  formatResolution,
  resolutionValueText,
  sameResolution,
  type ResolutionUnit,
} from "@/lib/repository/resolution";
import {
  EDGE_LABELS,
  REGION_EDGES,
  regionErrors,
  regionFromText,
  type RegionEdge,
} from "@/lib/repository/region";
import type {
  CatalogueFacetKey,
  CatalogueFacetOption,
  CatalogueFilterState,
} from "@/lib/repository/types";

/** A group lists this many options before "Show all". */
export const COLLAPSED_OPTION_COUNT = 6;

/** A control row is 40 px tall on a phone and tighter beside the results. */
const ROW = "min-h-10 lg:min-h-8";

/** The edge-less grey box of a typed value (a year, a limit of the region): mono, as in the design. */
const FIELD = "h-10 rounded-[10px] border-transparent bg-muted px-3 font-mono text-sm md:text-sm";

/** The unit buttons and preset chips: a pill that fills with the foreground when on. */
const PILL =
  "inline-flex h-10 items-center justify-center rounded-full border font-mono text-xs outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none lg:h-8";
const PILL_ON = "border-foreground bg-foreground text-background";
const PILL_OFF = "border-border bg-card text-foreground/80 hover:border-foreground";

/** The slider row is as tall as a control row, so the thumb has a touch target. */
const SLIDER_ROW = "h-10";

/**
 * A selected value the facets no longer list (a stale link, a failed fetch)
 * stays among the options so it can be cleared.
 */
function withSelected(options: CatalogueFacetOption[], selected: string[]): CatalogueFacetOption[] {
  const known = new Set(options.map((o) => o.value));
  const extra = selected
    .filter((v) => !known.has(v))
    .map((value) => ({ value, label: value, count: 0 }));
  return [...options, ...extra];
}

/**
 * A checkbox row: a real, visually hidden checkbox (so it keeps its name, its
 * keyboard and its focus) and a drawn box beside the label. `trailing` is the
 * count pill.
 */
function FilterCheckbox({
  checked,
  onChange,
  trailing,
  small = false,
  className,
  children,
}: {
  checked: boolean;
  onChange: () => void;
  trailing?: ReactNode;
  /** The nested subcategory rows: 13 px text. */
  small?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label
      className={cn(
        "-mx-2.5 flex cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 text-foreground hover:bg-muted/70",
        small ? "text-[13px]" : "text-sm",
        ROW,
        className
      )}
    >
      <input type="checkbox" checked={checked} onChange={onChange} className="peer sr-only" />
      <span
        aria-hidden="true"
        className="grid size-[18px] shrink-0 place-items-center rounded-md border-[1.5px] border-input bg-card text-white transition-colors peer-checked:border-primary peer-checked:bg-primary peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50 motion-reduce:transition-none [&>svg]:hidden peer-checked:[&>svg]:block"
      >
        <Check className="size-3" strokeWidth={3} />
      </span>
      <span className="min-w-0 flex-1 break-words">{children}</span>
      {trailing}
    </label>
  );
}

// ─── A checkbox list with a count per option ─────────────────────────────────

function CountPill({ count, checked }: { count: number; checked: boolean }) {
  if (Number.isNaN(count)) return null;
  return (
    <>
      {" "}
      <span
        className={cn(
          "shrink-0 rounded-full bg-muted px-[7px] py-px font-mono text-[11.5px] tabular-nums",
          count === 0 && !checked ? "text-muted-foreground/70" : "text-muted-foreground"
        )}
      >
        {count}
      </span>
    </>
  );
}

/** The options nested under a facet's options (the subcategories under their category), and what is selected of them. */
export interface NestedFacet {
  options: CatalogueFacetOption[];
  selected: string[];
  onChange: (next: string[]) => void;
}

/** A facet group's body: one checkbox per option, and, with `nested`, the options under their parent's. */
export function FacetCheckboxList({
  facetKey,
  options,
  selected,
  onChange,
  nested,
}: {
  facetKey: CatalogueFacetKey;
  options: CatalogueFacetOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  /** Options that name a parent (`category`) among `options` are listed under it. */
  nested?: NestedFacet;
}) {
  const [expanded, setExpanded] = useState(false);

  // A category is one of a closed list: a selected one the facets lack is not a row.
  const all = useMemo(
    () => (facetKey === "category" && options.length > 0 ? options : withSelected(options, selected)),
    [facetKey, options, selected]
  );
  const children = useMemo(() => {
    const byParent = new Map<string, CatalogueFacetOption[]>();
    for (const o of nested?.options ?? []) {
      if (o.category) byParent.set(o.category, [...(byParent.get(o.category) ?? []), o]);
    }
    return byParent;
  }, [nested?.options]);
  const keepVisible = (o: CatalogueFacetOption) =>
    selected.includes(o.value) ||
    (children.get(o.value) ?? []).some((c) => nested?.selected.includes(c.value));

  const collapsible = all.length > COLLAPSED_OPTION_COUNT;
  const visible =
    expanded || !collapsible
      ? all
      : all.filter((o, i) => i < COLLAPSED_OPTION_COUNT || keepVisible(o));

  const toggle = (value: string) =>
    onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value]);

  return (
    <div>
      <ul className="space-y-px">
        {visible.map((o) => {
          const checked = selected.includes(o.value);
          const subs = nested ? children.get(o.value) : undefined;
          const row = (
            <FilterCheckbox
              checked={checked}
              onChange={() => toggle(o.value)}
              trailing={<CountPill count={o.count} checked={checked} />}
              className={subs ? "mr-0 min-w-0 flex-1" : undefined}
            >
              {facetOptionLabel(facetKey, o.value, o.label)}
            </FilterCheckbox>
          );
          if (!subs || !nested) return <li key={o.value}>{row}</li>;
          return (
            <CategoryRow
              key={o.value}
              row={row}
              label={facetOptionLabel(facetKey, o.value, o.label)}
              subs={subs}
              nested={nested}
            />
          );
        })}
      </ul>
      {collapsible && (
        <Button
          type="button"
          variant="link"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded((e) => !e)}
          className="mt-1 h-10 px-1 lg:h-8"
        >
          {expanded ? "Show fewer" : `Show all (${all.length})`}
        </Button>
      )}
    </div>
  );
}

/**
 * A parent option with options nested under it: its row and a disclosure button (24 px, a chevron)
 * side by side, and the nested checkboxes, indented, when it is open. It opens by itself when one
 * of them is selected.
 */
function CategoryRow({
  row,
  label,
  subs,
  nested,
}: {
  row: ReactNode;
  label: string;
  subs: CatalogueFacetOption[];
  nested: NestedFacet;
}) {
  const hasSelected = subs.some((o) => nested.selected.includes(o.value));
  const [open, setOpen] = useState(hasSelected);
  // A selection made elsewhere (the URL, a chip) opens the row: adjusted
  // while rendering, not in an effect, so it opens in the same paint.
  const [wasSelected, setWasSelected] = useState(hasSelected);
  if (hasSelected !== wasSelected) {
    setWasSelected(hasSelected);
    if (hasSelected) setOpen(true);
  }
  const listId = useId();
  const Chevron = open ? ChevronDown : ChevronRight;
  const toggle = (value: string) =>
    nested.onChange(
      nested.selected.includes(value) ? nested.selected.filter((v) => v !== value) : [...nested.selected, value]
    );

  return (
    <li>
      <div className="flex items-center gap-1">
        {row}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={`${open ? "Hide" : "Show"} subcategories of ${label}`}
          onClick={() => setOpen((o) => !o)}
          className="shrink-0 text-muted-foreground"
        >
          <Chevron aria-hidden="true" />
        </Button>
      </div>
      <ul id={listId} aria-label={`Subcategories of ${label}`} hidden={!open} className="ml-[26px] space-y-px">
        {subs.map((o) => {
          const checked = nested.selected.includes(o.value);
          return (
            <li key={o.value}>
              <FilterCheckbox
                small
                checked={checked}
                onChange={() => toggle(o.value)}
                trailing={<CountPill count={o.count} checked={checked} />}
              >
                {o.label}
              </FilterCheckbox>
            </li>
          );
        })}
      </ul>
    </li>
  );
}

/**
 * The Type group's body: the kinds side by side as a segmented control, each
 * with its count. Like the checkboxes it replaces, any of them can be on at
 * once, and none means no filter.
 */
export function FacetSegmentedControl({
  facetKey,
  options,
  selected,
  onChange,
}: {
  facetKey: CatalogueFacetKey;
  options: CatalogueFacetOption[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const all = useMemo(() => withSelected(options, selected), [options, selected]);
  const toggle = (value: string) =>
    onChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value]);

  return (
    <div className="grid auto-cols-fr grid-flow-col gap-1.5 rounded-[14px] bg-muted p-1">
      {all.map((o) => {
        const on = selected.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(o.value)}
            className={cn(
              "flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-[10px] px-1.5 py-1.5 text-[12.5px] leading-tight font-semibold outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none",
              on ? "bg-hero text-white" : "text-foreground/80 hover:bg-card"
            )}
          >
            {facetOptionLabel(facetKey, o.value, o.label)}{" "}
            {!Number.isNaN(o.count) && (
              <span
                className={cn(
                  "font-mono text-[11px] font-normal",
                  on ? "text-hero-eyebrow" : "text-muted-foreground"
                )}
              >
                {o.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ─── Temporal coverage: a dual-handle slider with From / To boxes ────────────

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function YearInput({
  id,
  label,
  value,
  min,
  max,
  emptyAs,
  disabled,
  invalid = false,
  describedBy,
  onCommit,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  /** What an emptied box means: the bound it stands for (no bound on this side). */
  emptyAs: number;
  disabled: boolean;
  /** The typed year puts the range backwards: the box is marked and `describedBy` says why. */
  invalid?: boolean;
  describedBy?: string;
  onCommit: (year: number) => void;
}) {
  const [text, setText] = useState(String(value));
  // The slider, a preset or Clear all changed the value: show it.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setText(String(value));
  }

  // Typing is free; the value is read, clamped and applied on blur or Enter.
  const commit = () => {
    const n = text.trim() === "" ? emptyAs : parseInt(text, 10);
    if (Number.isNaN(n)) {
      setText(String(value));
      return;
    }
    const year = clamp(n, min, max);
    setText(String(year));
    if (year !== value) onCommit(year);
  };

  return (
    <div className="min-w-0">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={text}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? describedBy : undefined}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
        className={cn(FIELD, "text-center")}
      />
    </div>
  );
}

/** The temporal group's body. */
export function YearRangeFilter({
  bounds,
  start,
  end,
  onChange,
}: {
  bounds: { min: number; max: number };
  start: number | null;
  end: number | null;
  onChange: (updates: Pick<CatalogueFilterState, "yearStart" | "yearEnd">) => void;
}) {
  const lo = clamp(start ?? bounds.min, bounds.min, bounds.max);
  const hi = clamp(end ?? bounds.max, bounds.min, bounds.max);
  // While a handle is dragged the slider moves at once and the filter applies
  // on release. A keyboard step reports its commit before its change, so the
  // draft remembers the filter it was made against and is dropped as soon as
  // the filter is no longer that one (the URL caught up, or Reset).
  const [dragged, setDragged] = useState<{
    values: [number, number];
    start: number | null;
    end: number | null;
  } | null>(null);
  const stale = dragged !== null && (dragged.start !== start || dragged.end !== end);
  if (stale) setDragged(null);
  const draft = stale ? null : (dragged?.values ?? null);
  const shown = draft ?? [lo, hi];
  const disabled = bounds.min >= bounds.max;

  // A range that spans all the years is "no filter".
  const asFilter = (a: number, b: number) => ({
    yearStart: a <= bounds.min ? null : a,
    yearEnd: b >= bounds.max ? null : b,
  });

  // A year typed on the wrong side of the other bound is not applied, and the other bound is not
  // moved to fit it: the box keeps it and says the range is backwards. The next year typed on either
  // side is read with it, so what is applied is always what the two boxes show. `years` is what the
  // boxes hold; it is kept until the filter shows it, or changes some other way (the slider, Clear).
  const [typedRange, setTypedRange] = useState<{
    years: [number, number];
    /** The side typed last, while the range is backwards and so not applied; null once it was. */
    reversed: "from" | "to" | null;
    /** The filter it was typed against. */
    start: number | null;
    end: number | null;
    /** The last filter these boxes asked for, while the URL has not caught up with it. */
    asked: { yearStart: number | null; yearEnd: number | null } | null;
  } | null>(null);
  let typing = typedRange;
  if (typing?.asked && typing.asked.yearStart === start && typing.asked.yearEnd === end) {
    // The filter caught up: from here on, any other value of it is a change made elsewhere.
    typing = typing.reversed ? { ...typing, start, end, asked: null } : null;
  } else if (typing && (typing.start !== start || typing.end !== end)) {
    typing = null;
  }
  if (typing !== typedRange) setTypedRange(typing);
  const inBoxes = typing?.years ?? shown;
  const reversedNow = typing?.reversed ?? null;
  const typed = (side: "from" | "to", year: number) => {
    const years: [number, number] = side === "from" ? [year, inBoxes[1]] : [inBoxes[0], year];
    if (years[0] > years[1]) {
      setTypedRange({ years, reversed: side, start, end, asked: typing?.asked ?? null });
      return;
    }
    const asked = asFilter(...years);
    const unchanged = asked.yearStart === start && asked.yearEnd === end;
    setTypedRange(unchanged ? null : { years, reversed: null, start, end, asked });
    if (!unchanged || typing?.asked) onChange(asked);
  };

  // Ids of its own: the picker has this control in its panel and in its dialog at once.
  const inputId = useId();
  return (
    <div className="space-y-2">
      <Slider
        min={bounds.min}
        max={bounds.max}
        step={1}
        value={shown}
        disabled={disabled}
        thumbLabels={["Earliest year", "Latest year"]}
        onValueChange={([a, b]) => {
          setTypedRange(null);
          setDragged({ values: [a, b], start, end });
        }}
        onValueCommit={([a, b]) => {
          setDragged(null);
          onChange(asFilter(a, b));
        }}
        className={SLIDER_ROW}
      />
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        <YearInput
          id={`${inputId}-from`}
          label="From"
          value={inBoxes[0]}
          min={bounds.min}
          max={bounds.max}
          emptyAs={bounds.min}
          disabled={disabled}
          invalid={reversedNow === "from"}
          describedBy={`${inputId}-reversed`}
          onCommit={(year) => typed("from", year)}
        />
        <span aria-hidden="true" className="text-muted-foreground/70">
          →
        </span>
        <YearInput
          id={`${inputId}-to`}
          label="To"
          value={inBoxes[1]}
          min={bounds.min}
          max={bounds.max}
          emptyAs={bounds.max}
          disabled={disabled}
          invalid={reversedNow === "to"}
          describedBy={`${inputId}-reversed`}
          onCommit={(year) => typed("to", year)}
        />
      </div>
      {reversedNow && (
        <p id={`${inputId}-reversed`} role="alert" className="text-xs text-destructive">
          {reversedNow === "from"
            ? "The start year is after the end year, so it is not applied."
            : "The end year is before the start year, so it is not applied."}
        </p>
      )}
    </div>
  );
}

// ─── Spatial resolution: preset chips, All, a unit and a range slider ────────

/** The slider spans 0 to 2 degrees; both handles at the ends mean "no filter". */
const RES_SLIDER = { min: 0, max: 2, step: 0.001 };

/** The resolution group's body: the common resolutions as chips, then the exact range. */
export function ResolutionFilter({
  min,
  max,
  counts,
  onChange,
}: {
  min: number | null;
  max: number | null;
  /** How many items have each resolution under the other filters; a preset with none is disabled. */
  counts?: { degrees: number; count: number }[];
  onChange: (updates: Pick<CatalogueFilterState, "spatialResMin" | "spatialResMax">) => void;
}) {
  // The unit is only how the numbers are written, so it stays out of the URL.
  const [unit, setUnit] = useState<ResolutionUnit>("deg");
  // While a handle is dragged the slider moves at once and the filter applies
  // on release. A keyboard step reports its commit before its change, so the
  // draft remembers the filter it was made against and is dropped as soon as
  // the filter is no longer that one.
  const [dragged, setDragged] = useState<{ values: [number, number]; min: number | null; max: number | null } | null>(null);
  const stale = dragged !== null && (dragged.min !== min || dragged.max !== max);
  if (stale) setDragged(null);
  const draft = stale ? null : (dragged?.values ?? null);
  const unitLabelId = useId();

  const none = min === null && max === null;
  const [lo, hi]: [number, number] =
    draft ?? [min ?? RES_SLIDER.min, max ?? RES_SLIDER.max];
  const showingAll = draft
    ? draft[0] <= RES_SLIDER.min && draft[1] >= RES_SLIDER.max
    : none;

  const commit = (a: number, b: number) =>
    onChange(
      a <= RES_SLIDER.min && b >= RES_SLIDER.max
        ? { spatialResMin: null, spatialResMax: null }
        : { spatialResMin: a, spatialResMax: b }
    );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {SPATIAL_RES_PRESETS.map((p) => {
          const active = sameResolution(lo, p.degrees) && sameResolution(hi, p.degrees);
          const count = counts ? (counts.find((c) => sameResolution(c.degrees, p.degrees))?.count ?? 0) : null;
          // A preset nothing matches is a dead end; the one in use stays clickable to turn it off.
          const dead = count === 0 && !active;
          return (
            <button
              key={p.label}
              type="button"
              aria-pressed={active}
              disabled={dead}
              title={dead ? `No snapshot or model input has a ${p.label} resolution under the other filters` : undefined}
              onClick={() => {
                setDragged(null);
                onChange(
                  active
                    ? { spatialResMin: null, spatialResMax: null }
                    : { spatialResMin: p.degrees, spatialResMax: p.degrees }
                );
              }}
              className={cn(PILL, "px-3", active ? PILL_ON : PILL_OFF, dead && "cursor-not-allowed opacity-50")}
            >
              {p.label}
              {count !== null && <span className="ml-1.5 text-xs tabular-nums opacity-70">{count}</span>}
            </button>
          );
        })}
      </div>

      <div className="space-y-2">
        <FilterCheckbox
          checked={showingAll}
          // "All" is the state with no range: ticking it clears one, and
          // unticking it has nothing to do until a range is chosen.
          onChange={() => {
            if (!none) onChange({ spatialResMin: null, spatialResMax: null });
          }}
        >
          All
        </FilterCheckbox>

        <div className="flex items-center gap-2">
          <span id={unitLabelId} className="text-xs text-muted-foreground">
            Unit
          </span>
          <div role="group" aria-labelledby={unitLabelId} className="flex gap-1">
            {RESOLUTION_UNITS.map((u) => {
              const active = unit === u.value;
              return (
                <button
                  key={u.value}
                  type="button"
                  aria-pressed={active}
                  aria-label={u.label}
                  title={u.label}
                  onClick={() => setUnit(u.value)}
                  className={cn(PILL, "min-w-10 text-sm lg:min-w-8", active ? PILL_ON : PILL_OFF)}
                >
                  <span aria-hidden="true">{u.symbol}</span>
                </button>
              );
            })}
          </div>
        </div>

        <Slider
          min={RES_SLIDER.min}
          max={RES_SLIDER.max}
          step={RES_SLIDER.step}
          value={[lo, hi]}
          thumbLabels={["Finest resolution", "Coarsest resolution"]}
          valueText={(degrees) => resolutionValueText(degrees, unit)}
          onValueChange={([a, b]) => setDragged({ values: [a, b], min, max })}
          onValueCommit={([a, b]) => {
            setDragged(null);
            commit(a, b);
          }}
          className={SLIDER_ROW}
        />
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-xs text-muted-foreground">
          <span className={cn("min-w-0 truncate", !showingAll && "font-mono tabular-nums text-foreground")}>
            {showingAll ? "finest" : formatResolution(lo, unit)}
          </span>
          <span aria-hidden="true" className="text-[11px] text-muted-foreground">
            Fine ← → Coarse
          </span>
          <span
            className={cn(
              "min-w-0 truncate text-right",
              !showingAll && "font-mono tabular-nums text-foreground"
            )}
          >
            {showingAll ? "coarsest" : formatResolution(hi, unit)}
          </span>
        </div>
      </div>
    </div>
  );
}


// ─── Region: four numeric edges of a bounding box ────────────────────────────

type BoxKeys = Pick<CatalogueFilterState, "boxNorth" | "boxSouth" | "boxEast" | "boxWest">;

const NO_BOX: BoxKeys = { boxNorth: null, boxSouth: null, boxEast: null, boxWest: null };

const EDGE_PLACEHOLDERS: Record<RegionEdge, string> = {
  north: "e.g. 45",
  south: "e.g. 40",
  west: "e.g. -110",
  east: "e.g. -100",
};

/**
 * The region group's body: North, South, West and East in decimal degrees. The
 * filter is set only while all four are valid, and cleared as soon as one is
 * not, so the list never stays filtered by a box the fields no longer show. The
 * text is the control's own (typing "-" on the way to "-110" is not a value);
 * a box that arrives from outside (a link, the back button, Reset) replaces it.
 */
export function RegionFilter({
  north,
  south,
  east,
  west,
  onChange,
}: {
  north: number | null;
  south: number | null;
  east: number | null;
  west: number | null;
  onChange: (updates: BoxKeys) => void;
}) {
  const idBase = useId();
  const fromProps = (): Record<RegionEdge, string> => ({
    north: north === null ? "" : String(north),
    south: south === null ? "" : String(south),
    west: west === null ? "" : String(west),
    east: east === null ? "" : String(east),
  });
  const [text, setText] = useState(fromProps);
  const [focused, setFocused] = useState<RegionEdge | null>(null);

  const propsKey = [north, south, east, west].join("|");
  const [seen, setSeen] = useState(propsKey);
  if (seen !== propsKey) {
    setSeen(propsKey);
    // What this control sent comes back as the box its text makes, or as no box
    // while its text is incomplete; anything else came from outside.
    const own = regionFromText(text);
    const ours = own
      ? own.north === north && own.south === south && own.east === east && own.west === west
      : north === null && south === null && east === null && west === null;
    if (!ours) setText(fromProps());
  }

  const active = north !== null || south !== null || east !== null || west !== null;
  const errors = regionErrors(text);
  const anyText = REGION_EDGES.some((e) => text[e].trim() !== "");
  // Some edges typed and some not: the box is not applied, and once the user has left the fields
  // the form says why (an invalid edge already has its own message).
  const incomplete =
    anyText &&
    focused === null &&
    Object.keys(errors).length === 0 &&
    REGION_EDGES.some((e) => text[e].trim() === "");

  const edit = (edge: RegionEdge, value: string) => {
    const next = { ...text, [edge]: value };
    setText(next);
    const box = regionFromText(next);
    if (box) {
      if (
        box.north !== north ||
        box.south !== south ||
        box.east !== east ||
        box.west !== west
      ) {
        onChange({ boxNorth: box.north, boxSouth: box.south, boxEast: box.east, boxWest: box.west });
      }
    } else if (active) {
      onChange(NO_BOX);
    }
  };

  const clear = () => {
    setText({ north: "", south: "", west: "", east: "" });
    if (active) onChange(NO_BOX);
  };

  const hintId = `${idBase}-hint`;
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        {REGION_EDGES.map((edge) => {
          const id = `${idBase}-${edge}`;
          // While typing, "-" or "1." are on the way to a number; text that no number starts with is not.
          const notNumeric = /[^0-9.+\-\s]/.test(text[edge]);
          const message = focused === edge && !notNumeric ? null : (errors[edge] ?? null);
          const invalid = errors[edge] !== undefined;
          return (
            <div key={edge} className="min-w-0">
              <label htmlFor={id} className="mb-1 block text-xs text-muted-foreground">
                {EDGE_LABELS[edge]}
              </label>
              <Input
                id={id}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder={EDGE_PLACEHOLDERS[edge]}
                value={text[edge]}
                aria-invalid={invalid || undefined}
                aria-describedby={message ? `${id}-error` : hintId}
                onChange={(e) => edit(edge, e.target.value)}
                onFocus={() => setFocused(edge)}
                onBlur={() => setFocused((f) => (f === edge ? null : f))}
                className={FIELD}
              />
              {message && (
                <p id={`${id}-error`} className="mt-1 text-xs text-destructive">
                  {message}
                </p>
              )}
            </div>
          );
        })}
      </div>
      {incomplete && (
        <p role="status" className="text-xs text-destructive">
          Fill in all four edges to apply the region.
        </p>
      )}
      <p id={hintId} className="text-xs text-muted-foreground">
        Decimal degrees (EPSG:4326). Matches anything whose coverage overlaps the box, edges
        included. Applies once all four are valid; West above East crosses the antimeridian.
      </p>
      {anyText && (
        <Button type="button" variant="ghost" size="sm" onClick={clear} className="h-8 px-2">
          Clear region
        </Button>
      )}
    </div>
  );
}
