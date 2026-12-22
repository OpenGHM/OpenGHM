"use client";

import { useId, useState } from "react";
import type { HelpSection } from "@/lib/workspace/wizard-help";
import { SettingRow, RowPill } from "@/components/workspace/setting-row";
import { useRowWarning } from "@/components/workspace/row-notes";
import { SettingDrawer } from "@/components/workspace/setting-drawer";
import { cn } from "@/lib/utils";
import { displayValue, effectiveValue, isChanged, type CustomParams, type ParamField } from "@/lib/workspace/model-parameters";

/**
 * A choice among a few named options (ET method, infiltration method), as a row (ADR 0054): its title, the option in
 * force and whether it is WBM's default. A draft that changed it says what the snapshot had ("was …") and has a Reset.
 * Change opens a drawer of radio cards, one per option, with WBM's default marked; Apply writes the choice
 * (`onApply`), Cancel and Escape discard it.
 *
 * `value` is the draft's own, else the snapshot's, else WBM's default, as the tree reads it.
 */
export function ChoiceSettingRow({
  title,
  eyebrow,
  help,
  field,
  custom,
  fromCode,
  error,
  onApply,
  onReset,
}: {
  title: string;
  eyebrow?: string;
  help?: HelpSection;
  field: ParamField;
  custom: CustomParams | null;
  fromCode: boolean;
  error?: string;
  onApply: (value: string) => void;
  onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  // what the checks warn about this key (a warning, not a refusal: the run still goes)
  const warning = useRowWarning(field.path);
  const own = effectiveValue(field, custom);
  const defaultValue = field.default === null || field.default === undefined ? null : String(field.default);
  const shown = own ?? defaultValue;
  const changed = isChanged(field.path, custom);
  const isDefault = shown !== null && shown === defaultValue;
  const meta = isDefault ? "WBM's default" : defaultValue !== null ? `WBM's default is ${displayValue(field, defaultValue)}` : null;
  const snapshot = field.current ?? defaultValue;
  // nothing to choose and nothing the draft changed: a lone option is only WBM's default, which nobody can alter
  if ((field.options ?? []).length < 2 && !changed) return null;
  return (
    <>
      <SettingRow
        id={field.path}
        dataPath={field.path}
        help={help}
        title={title}
        value={displayValue(field, shown)}
        meta={meta}
        was={changed && !fromCode && snapshot !== null ? displayValue(field, snapshot) : null}
        changed={changed && !fromCode}
        error={error}
        warning={error ? null : warning}
        onReset={changed ? onReset : null}
        action={{ label: "Change", onClick: () => setOpen(true), expanded: open }}
      />
      {open && (
        <ChoiceDrawer
          title={title}
          eyebrow={eyebrow}
          help={help}
          field={field}
          initial={shown ?? ""}
          defaultValue={defaultValue}
          snapshotValue={fromCode ? null : field.current}
          onApply={onApply}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function ChoiceDrawer({
  title,
  eyebrow,
  help,
  field,
  initial,
  defaultValue,
  snapshotValue,
  onApply,
  onClose,
}: {
  title: string;
  eyebrow?: string;
  help?: HelpSection;
  field: ParamField;
  initial: string;
  defaultValue: string | null;
  snapshotValue: string | null;
  onApply: (value: string) => void;
  onClose: () => void;
}) {
  const name = useId();
  const [staged, setStaged] = useState(initial);
  const options = field.options ?? [];
  // a value the init holds that is none of the options is listed as it is, so it can be seen and left
  const listed = options.some((o) => o.value === initial);
  const all = initial !== "" && !listed ? [{ value: initial, label: initial }, ...options] : options;
  return (
    <SettingDrawer
      eyebrow={eyebrow}
      help={help}
      title={title}
      subtitle={field.path}
      returnTo={field.path}
      description={field.doc ?? undefined}
      canApply={staged !== initial && staged !== ""}
      onApply={() => onApply(staged)}
      onClose={onClose}
    >
      <div role="radiogroup" aria-label={title} className="space-y-2">
        {all.map((option) => (
          <OptionCard
            key={option.value}
            group={name}
            label={option.label}
            selected={staged === option.value}
            isDefault={option.value === defaultValue}
            inSnapshot={option.value === snapshotValue}
            onSelect={() => setStaged(option.value)}
          />
        ))}
      </div>
    </SettingDrawer>
  );
}

function OptionCard({
  group,
  label,
  selected,
  isDefault,
  inSnapshot,
  onSelect,
}: {
  group: string;
  label: string;
  selected: boolean;
  isDefault: boolean;
  inSnapshot: boolean;
  onSelect: () => void;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center gap-3 rounded-2xl border-[1.5px] px-4 py-3.5 transition-colors has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50 motion-reduce:transition-none",
        selected ? "border-primary bg-card bg-[linear-gradient(var(--tint),var(--tint))] [--tint:color-mix(in_srgb,var(--primary)_4%,transparent)]" : "border-border bg-card hover:bg-accent"
      )}
    >
      <input type="radio" name={group} checked={selected} onChange={onSelect} className="size-[18px] shrink-0 accent-primary" />
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-semibold text-foreground">{label}</span>
        {isDefault && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-[13px] leading-none font-semibold text-muted-foreground">
            WBM&apos;s default
          </span>
        )}
        {inSnapshot && <RowPill tone="was">In this snapshot</RowPill>}
      </span>
    </label>
  );
}
