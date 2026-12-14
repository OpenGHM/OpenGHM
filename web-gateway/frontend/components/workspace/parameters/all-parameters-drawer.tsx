"use client";

import { useEffect, useRef, useState } from "react";
import { Lock, RotateCcw } from "lucide-react";
import { Input } from "@/components/ui/input";
import { FieldControl } from "@/components/workspace/model-parameters/registry";
import { scopeOf, type ShowEnv } from "@/components/workspace/model-parameters/show-env";
import { SettingDrawer } from "@/components/workspace/setting-drawer";
import { cn } from "@/lib/utils";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import { drawerParameters } from "@/lib/workspace/parameter-list";
import { describeShowIf, showIfHolds } from "@/lib/workspace/show-if";
import { UNREADABLE_NUMBER, changedNumberProblems, isEditableField, resetPath, setFieldValue, valueType, type CustomParams, type ModelParameters, type ParamField } from "@/lib/workspace/model-parameters";

/** The id of the "All parameters" button, which the drawer gives focus back to. */
export const ALL_PARAMETERS_ID = "all-parameters";

/** A key the page's search asked the drawer to show, for the drawer that opens next (read once). */
let requested: string | null = null;

/** Ask the next opening of the drawer to scroll to this key and focus its control (the page-wide search does). */
export function requestDrawerKey(path: string) {
  requested = path;
}

/** The keys of the drawer, each with whether it applies to the draft's choices (and what it needs when not), and
 *  whether it can be changed here (it applies and the tree lets the wizard edit it). A key the draft holds a change
 *  or an error for applies. */
export function classifyDrawerParameters(tree: ModelParameters, custom: CustomParams | null, opened: ReadonlySet<string>, errors: Record<string, string>) {
  const env: ShowEnv = { tree, custom, opened, chosen: {} };
  return drawerParameters(tree).map((p) => {
    const scope = scopeOf(p.siblings, env, p.parent);
    const held = (custom != null && p.field.path in custom) || p.field.path in errors;
    const applies = showIfHolds(p.field.show_if, scope) || held;
    return {
      p,
      applies,
      why: applies ? null : describeShowIf(p.field.show_if, scope),
      scope,
      changeable: applies && isEditableField(p.field),
    };
  });
}

type Classified = ReturnType<typeof classifyDrawerParameters>[number];

/** The items by the part of the model they belong to (the group's label), in the order they come. */
function groupByPart(items: Classified[]) {
  const parts: { key: string; title: string; items: Classified[] }[] = [];
  for (const item of items) {
    const title = item.p.group?.label ?? "";
    const last = parts[parts.length - 1];
    if (last && last.title === title) last.items.push(item);
    else
      parts.push({
        key: `${item.p.step}/${item.p.group?.key ?? ""}/${parts.length}`,
        title,
        items: [item],
      });
  }
  return parts;
}

/** A Yes/No choice of the tree's options as a switch: the values it writes for on and off, or null for any other field. */
function yesNo(field: ParamField): { on: string; off: string } | null {
  if (field.type === "bool01") return { on: "1", off: "0" };
  const options = field.type === "enum" ? (field.options ?? []) : [];
  if (options.length !== 2) return null;
  const on = options.find((o) => o.label.trim().toLowerCase() === "yes");
  const off = options.find((o) => o.label.trim().toLowerCase() === "no");
  return on && off ? { on: on.value, off: off.value } : null;
}

/** What the control shows for a key: the draft's value (an empty one stays empty), else the init's, else WBM's default. */
function shownValue(field: ParamField, custom: CustomParams | null): string {
  if (custom != null && field.path in custom) return custom[field.path];
  if (field.current !== null) return field.current;
  return field.default === null ? "" : String(field.default);
}

/** The compact control of a key, in the right-hand column: a switch, a select, a number with its unit, or a text. */
function Control({ field, id, value, invalid, onChange }: { field: ParamField; id: string; value: string; invalid: boolean; onChange: (v: string) => void }) {
  const flag = yesNo(field);
  if (flag) {
    const on = value === flag.on;
    const words = field.type === "bool01" ? ["Off", "On"] : ["No", "Yes"];
    return (
      <span className="flex items-center gap-2.5">
        <span data-switch-state className="text-[13px] text-muted-foreground">
          {on ? words[1] : words[0]}
        </span>
        <span className="relative h-6 w-10 shrink-0">
          <input
            id={id}
            type="checkbox"
            role="switch"
            checked={on}
            aria-invalid={invalid || undefined}
            onChange={(e) => onChange(e.target.checked ? flag.on : flag.off)}
            className="peer absolute inset-0 z-10 m-0 size-full cursor-pointer opacity-0"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full bg-input transition-colors peer-checked:bg-primary peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/50 peer-checked:[&>span]:translate-x-4"
          >
            <span className="absolute top-[3px] left-[3px] size-[18px] rounded-full bg-white shadow-xs transition-transform motion-reduce:transition-none" />
          </span>
        </span>
      </span>
    );
  }
  const type = valueType(field);
  if ((type === "number" || type === "int") && field.edit_as == null) {
    return (
      <span className="flex items-center justify-end gap-2">
        <Input
          id={id}
          type="number"
          inputMode={type === "int" ? "numeric" : "decimal"}
          step={type === "int" ? 1 : "any"}
          min={field.min ?? undefined}
          max={field.max ?? undefined}
          value={value === UNREADABLE_NUMBER ? "" : value}
          aria-invalid={invalid || undefined}
          className="h-9 w-[110px] rounded-lg [appearance:textfield] text-right font-mono md:text-sm [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          onChange={(e) => onChange(e.target.value === "" && e.target.validity.badInput ? UNREADABLE_NUMBER : e.target.value)}
        />
        {field.unit && <span className="text-[13px] text-muted-foreground">{field.unit}</span>}
      </span>
    );
  }
  return <FieldControl field={field} id={id} value={value} invalid={invalid} onChange={onChange} />;
}

/** One key: its label and init key on the left, its control (or why it has none) on the right. */
function Row({ item, value, changed, error, onChange, onReset }: { item: Classified; value: string; changed: boolean; error?: string; onChange: (value: string) => void; onReset: () => void }) {
  const { p, applies, why, changeable } = item;
  const { field } = p;
  const id = `drawer-param-${field.path}`;
  return (
    <li data-param-path={field.path} {...(applies ? {} : { "data-inapplicable": "" })} className="py-2">
      <div className="grid min-h-[56px] grid-cols-[minmax(0,1fr)_220px] items-center gap-x-4">
        <div className="min-w-0">
          <label htmlFor={changeable ? id : undefined} className={cn("block text-[14.5px] font-semibold", applies ? "text-foreground" : "text-muted-foreground")}>
            {field.label}
          </label>
          <code className="block truncate font-mono text-[13px] text-muted-foreground">{field.path}</code>
        </div>
        <div className="flex flex-col items-end gap-0.5">
          {!applies ? (
            <p className="text-right text-[13px] text-muted-foreground">{why ?? "Does not apply to these choices"}</p>
          ) : !changeable ? (
            <p className="flex items-center gap-1.5 text-[13.5px] text-muted-foreground">
              <Lock className="size-3.5" aria-hidden="true" />
              Read-only
            </p>
          ) : (
            <>
              <Control field={field} id={id} value={value} invalid={error !== undefined} onChange={onChange} />
              {changed && (
                <button
                  type="button"
                  aria-label={`Reset ${field.label}`}
                  onClick={onReset}
                  className="inline-flex items-center gap-1 rounded-md text-[13px] font-semibold text-primary outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  Reset
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {error && <p className="pt-1 text-[13px] text-destructive">{error}</p>}
    </li>
  );
}

/**
 * The parameters that have no place in the other sections (ADR 0055): the keys of the groups that have no section of
 * their own (Rivers, lakes and groundwater; Water use) less the processes' and the calibration coefficients, by the part
 * of the model they belong to. Every key is listed at once, each a row with its control showing the init's value, the
 * draft's change, else WBM's default. A key that does not apply to the draft's choices shows what it needs and has no
 * control; a read-only one keeps its lock. Changing a value stages it, and Reset (shown only for a key the draft changed)
 * takes the change back. Nothing is written until Apply, one call; Cancel and Escape discard it.
 */
export function AllParametersDrawer({
  tree,
  custom,
  forks,
  errors,
  opened,
  onApply,
  onClose,
}: {
  tree: ModelParameters;
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  datasetId?: string;
  errors: Record<string, string>;
  opened: ReadonlySet<string>;
  onApply: (custom: CustomParams | null, forks: DatasetFork[] | null) => void;
  onClose: () => void;
}) {
  const [staged, setStaged] = useState<CustomParams | null>(custom);
  const [target] = useState<string | null>(() => {
    const path = requested;
    requested = null;
    return path;
  });
  const body = useRef<HTMLDivElement>(null);
  const classified = classifyDrawerParameters(tree, staged, opened, errors);
  const count = drawerParameters(tree).length;
  // a key the page's search asked for: scroll its row into view and focus its control
  useEffect(() => {
    if (target === null) return;
    // after the dialog has taken its own initial focus
    const timer = window.setTimeout(() => {
      const row = Array.from(body.current?.querySelectorAll<HTMLElement>("[data-param-path]") ?? []).find((el) => el.getAttribute("data-param-path") === target);
      row?.scrollIntoView?.({ block: "center" });
      row?.querySelector<HTMLElement>("input, select, textarea, [role=switch], button")?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [target]);
  const dirty = JSON.stringify(staged ?? null) !== JSON.stringify(custom ?? null);
  const numberProblems = changedNumberProblems(
    classified.filter((c) => c.applies && c.changeable).map((c) => c.p.field),
    staged
  );
  return (
    <SettingDrawer
      eyebrow="Model parameters"
      title="More parameters"
      help="coefficients"
      description={`${count} settings that have no row of their own. Each runs with WBM's default unless you change it.`}
      returnTo={ALL_PARAMETERS_ID}
      className="sm:max-w-[600px]"
      canApply={dirty && Object.keys(numberProblems).length === 0}
      onApply={() => onApply(staged, forks === null ? null : [...forks])}
      onClose={onClose}
    >
      <div ref={body} className="min-w-0">
        {groupByPart(classified).map((part) => (
          <section key={part.key} aria-label={part.title || undefined} className="mt-5 first:mt-0">
            {part.title && <h3 className="border-b border-border pb-2 text-[12.5px] font-semibold tracking-wide text-muted-foreground uppercase">{part.title}</h3>}
            <ul className="divide-y divide-border/80">
              {part.items.map((item) => {
                const { field } = item.p;
                return (
                  <Row
                    key={field.path}
                    item={item}
                    value={shownValue(field, staged)}
                    changed={staged != null && field.path in staged}
                    error={errors[field.path] ?? numberProblems[field.path]}
                    onChange={(value) => setStaged((now) => setFieldValue(now, field, value))}
                    onReset={() => setStaged((now) => resetPath(now, field.path))}
                  />
                );
              })}
            </ul>
          </section>
        ))}
        <p className="mt-5 text-[13px] text-muted-foreground">Changing a value writes it into the init. Reset puts WBM&apos;s default back.</p>
      </div>
    </SettingDrawer>
  );
}
