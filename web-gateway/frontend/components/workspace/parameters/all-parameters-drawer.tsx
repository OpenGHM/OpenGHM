"use client";

import { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { ParamFieldView } from "@/components/workspace/model-parameters/model-parameters-section";
import { scopeOf, type ShowEnv } from "@/components/workspace/model-parameters/show-env";
import { SettingDrawer } from "@/components/workspace/setting-drawer";
import { SwitchBox } from "@/components/workspace/switch-box";
import { cn } from "@/lib/utils";
import { STEP_LABELS, type DraftStep } from "@/lib/workspace/draft-wizard";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import { isFieldChanged, fieldMatches } from "@/lib/workspace/param-filter";
import { drawerParameters } from "@/lib/workspace/parameter-list";
import { describeShowIf, showIfHolds } from "@/lib/workspace/show-if";
import type { Placed } from "@/lib/workspace/placement";
import type { CustomParams, ModelParameters } from "@/lib/workspace/model-parameters";

/** The id of the "All parameters" button, which the drawer gives focus back to. */
export const ALL_PARAMETERS_ID = "all-parameters";

/** A parameter that does not apply to what the draft chose: its name and key dimmed, and what it needs; no control. */
function DimmedKey({ placed, why }: { placed: Placed; why: string | null }) {
  const { field } = placed;
  return (
    <li data-param-path={field.path} data-inapplicable className="space-y-0.5 py-3 opacity-60">
      <p className="text-[13px] font-semibold text-foreground">{field.label}</p>
      <code className="block font-mono text-xs break-all text-muted-foreground">{field.path}</code>
      <p className="text-xs text-muted-foreground">{why ?? "Does not apply to these choices"}</p>
    </li>
  );
}

/**
 * Every parameter of the tree that has no place in the other sections (ADR 0055): the keys of the groups that have no
 * section of their own (Rivers, lakes and groundwater; Water use) less the processes' and the calibration coefficients,
 * by the part of the model they belong to, each with its control. A search finds a key by its name, its init key or its
 * help; "Show advanced" (on here, since this is where the advanced ones are) and "Changed only" narrow the list, and "Hide
 * what does not apply" drops the dimmed keys that need something that is not chosen. What is typed is staged: Apply
 * writes it in one call, Cancel and Escape discard it.
 */
export function AllParametersDrawer({
  tree,
  custom,
  forks,
  datasetId,
  errors,
  opened,
  onApply,
  onClose,
}: {
  tree: ModelParameters;
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  datasetId: string;
  errors: Record<string, string>;
  opened: ReadonlySet<string>;
  onApply: (custom: CustomParams | null, forks: DatasetFork[] | null) => void;
  onClose: () => void;
}) {
  const [staged, setStaged] = useState<{ custom: CustomParams | null; forks: readonly DatasetFork[] | null }>({ custom, forks });
  const [query, setQuery] = useState("");
  const [advanced, setAdvanced] = useState(true);
  const [changedOnly, setChangedOnly] = useState(false);
  const [hideInapplicable, setHideInapplicable] = useState(false);
  const [step, setStep] = useState<string>("all");
  const placed = useMemo(() => drawerParameters(tree), [tree]);
  const env: ShowEnv = { tree, custom: staged.custom, opened, chosen: {} };
  const classified = placed.map((p) => {
    const scope = scopeOf(p.siblings, env, p.parent);
    const held = (staged.custom != null && p.field.path in staged.custom) || p.field.path in errors;
    const applies = showIfHolds(p.field.show_if, scope) || held;
    return { p, applies, why: applies ? null : describeShowIf(p.field.show_if, scope), scope };
  });
  const steps = [...new Set(placed.map((p) => p.step))];
  const q = query.trim();
  const shown = classified.filter(({ p, applies }) => {
    if (step !== "all" && p.step !== step) return false;
    if (!fieldMatches(p.field, q)) return false;
    const changed = isFieldChanged(p.field, staged.custom, staged.forks);
    if (changedOnly && !changed) return false;
    if (hideInapplicable && !applies) return false;
    return advanced || p.field.tier !== "advanced" || changed || p.field.path in errors || q !== "";
  });
  const dirty =
    JSON.stringify(staged.custom ?? null) !== JSON.stringify(custom ?? null) ||
    JSON.stringify(staged.forks ?? null) !== JSON.stringify(forks ?? null);
  // by step, then by the part of the model (the first group below the step)
  const parts: { key: string; title: string; items: typeof shown }[] = [];
  for (const item of shown) {
    const title = `${STEP_LABELS[item.p.step as DraftStep] ?? item.p.step}${item.p.group ? ` · ${item.p.group.label}` : ""}`;
    const last = parts[parts.length - 1];
    if (last && last.title === title) last.items.push(item);
    else parts.push({ key: `${item.p.step}/${item.p.group?.key ?? ""}/${parts.length}`, title, items: [item] });
  }
  return (
    <SettingDrawer
      eyebrow="Model parameters"
      title="All parameters"
      help="coefficients"
      description={`Every init key the gateway knows for WBM ${tree.code_version} that is not in a section above, by the part of the model it belongs to. Values start as the snapshot has them.`}
      returnTo={ALL_PARAMETERS_ID}
      canApply={dirty}
      onApply={() => onApply(staged.custom, staged.forks === null ? null : [...(staged.forks ?? [])])}
      onClose={onClose}
    >
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          type="search"
          value={query}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search by name or init key, e.g. groundWatBETA"
          aria-label="Search parameters"
          className="h-10 rounded-lg pr-10 pl-9 [&::-webkit-search-cancel-button]:hidden"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query !== "") {
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
            }
          }}
        />
        {query !== "" && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setQuery("")}
            className="absolute top-1/2 right-1 grid size-8 -translate-y-1/2 place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        {[
          ["Show advanced", advanced, setAdvanced],
          ["Changed only", changedOnly, setChangedOnly],
          ["Hide what does not apply", hideInapplicable, setHideInapplicable],
        ].map(([label, on, set]) => (
          <label key={label as string} className="flex min-h-10 cursor-pointer items-center gap-2.5 text-[13px] font-medium text-foreground sm:min-h-8">
            <SwitchBox checked={on as boolean} onChange={set as (on: boolean) => void} />
            {label as string}
          </label>
        ))}
      </div>
      {steps.length > 1 && (
        <div role="group" aria-label="Part of the model" className="flex flex-wrap gap-1.5">
          {["all", ...steps].map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={step === value}
              onClick={() => setStep(value)}
              className={cn(
                "inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none sm:min-h-8",
                step === value ? "border-primary/40 bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground hover:text-foreground"
              )}
            >
              {value === "all" ? "All" : (STEP_LABELS[value as DraftStep] ?? value)}
              <span className="tabular-nums">
                · {value === "all" ? placed.length : placed.filter((p) => p.step === value).length}
              </span>
            </button>
          ))}
        </div>
      )}
      <p role="status" className="text-xs text-muted-foreground">
        {shown.length === 0 ? "No parameter matches." : `${shown.length} of ${placed.length} init keys shown.`} Keys of a process are
        under Processes and show when it is on.
      </p>
      {parts.map((part) => (
        <section key={part.key} aria-label={part.title} className="space-y-1">
          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {part.title}
            <span className="ml-1.5 font-normal tabular-nums">{part.items.length}</span>
          </h3>
          <ul className="divide-y divide-border/60">
            {part.items.map(({ p, applies, why, scope }) =>
              applies ? (
                <li key={p.field.path}>
                  <ParamFieldView
                    field={p.field}
                    tree={tree}
                    custom={staged.custom}
                    forks={staged.forks}
                    datasetId={datasetId}
                    error={errors[p.field.path]}
                    advanced={p.field.tier === "advanced" || undefined}
                    highlight={q || undefined}
                    showKeys
                    when={p.field.show_if ? describeShowIf(p.field.show_if, scope) : null}
                    update={(next, nextForks) =>
                      setStaged((now) => ({ custom: next, forks: nextForks === undefined ? now.forks : nextForks }))
                    }
                  />
                </li>
              ) : (
                <DimmedKey key={p.field.path} placed={p} why={why} />
              )
            )}
          </ul>
        </section>
      ))}
    </SettingDrawer>
  );
}
