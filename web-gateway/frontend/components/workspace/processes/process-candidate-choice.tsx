"use client";

import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { describeCoverageMeta } from "@/lib/workspace/data-view";
import { CandidateCard, ConstantCard } from "@/components/workspace/dataset-picker";
import { addsNote } from "@/lib/workspace/dataset-choices";
import type { ParamField } from "@/lib/workspace/model-parameters";

/**
 * The choice of a dataset (or file) for a field while a process is added. Closed, it shows what is chosen on one small
 * card (the dataset's name and meta line, "A constant: 3 mm/d", or "No dataset chosen") and a "Select dataset" or
 * "Change" button (`aria-expanded`); open, it shows the same radio cards as the dataset
 * picker (`CandidateCard`: name, meta line, file name; the selected one ringed), and for a field that takes a number a
 * "A constant" card with its box. Choosing a dataset (or "Not set") closes the list again; a constant's box stays open
 * while it is typed in, and the button closes it. A field with one candidate, chosen, and nothing else to pick has no button. No maps: they are for Region. The radio group is named by the heading the caller
 * draws (`labelledBy`). Choosing writes through `onChange` (a dataset's value, a constant's text, or "" for none yet).
 */
export function CandidateChoice({
  field,
  label,
  labelledBy,
  ariaLabel,
  optional = false,
  invalid = false,
  describedBy,
  value,
  onChange,
}: {
  field: ParamField;
  /** The field's name, for the constant's box. */
  label: string;
  labelledBy?: string;
  /** The group's name where no heading carries an id. */
  ariaLabel?: string;
  /** The field may stay unset: a "Not set" choice comes first. */
  optional?: boolean;
  invalid?: boolean;
  describedBy?: string;
  /** What the field holds in the staged draft: a candidate's value, a number, or "". */
  value: string;
  onChange: (value: string) => void;
}) {
  const group = useId();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const [constantOn, setConstantOn] = useState(false);
  const candidates = field.candidates ?? [];
  const takesNumber = field.edit_as === "number";
  const listed = candidates.some((c) => c.value === value);
  const constant =
    takesNumber &&
    (constantOn || (value !== "" && !listed && Number.isFinite(Number(value))));
  const picked = candidates.find((c) => c.value === value) ?? null;
  const settled = candidates.length === 1 && picked !== null && !takesNumber && !optional;
  const close = () => {
    setOpen(false);
    // the radios are gone: keep focus on the button that reopens them
    setTimeout(() => opener.current?.focus(), 0);
  };
  if (!open) {
    const name = picked
      ? picked.name
      : constant
        ? `A constant: ${value === "" ? "no value yet" : `${value}${field.unit ? ` ${field.unit}` : ""}`}`
        : value !== ""
          ? `${value === field.current ? "The snapshot's own: " : "Now: "}${value.split("/").pop()}`
          : "No dataset chosen";
    const meta = picked
      ? [describeCoverageMeta(picked, field.unit), picked.model_input?.name].filter((p) => p && p !== "").join(" · ")
      : "";
    return (
      <div
        data-candidate-summary=""
        className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border-[1.5px] border-border bg-card px-4 py-3"
      >
        <div className="min-w-0 space-y-0.5">
          <p className={value === "" && !constant ? "text-sm text-muted-foreground" : "text-sm font-semibold break-words text-foreground"}>{name}</p>
          {meta && <p className="text-[13px] leading-normal break-words text-muted-foreground">{meta}</p>}
          {picked && picked.linked === false && picked.model_input && (
            <p className="text-[13px] font-medium text-primary">{addsNote(picked.model_input)}</p>
          )}
        </div>
        {!settled && (
          <Button
            ref={opener}
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={false}
            aria-label={`${value === "" && !constant ? "Select dataset" : "Change dataset"} for ${label}`}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            className="min-h-10 shrink-0 sm:min-h-8"
            onClick={() => setOpen(true)}
          >
            {value === "" && !constant ? "Select dataset" : "Change"}
          </Button>
        )}
      </div>
    );
  }
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : ariaLabel}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      className="space-y-2"
    >
      {optional && (
        <label className="flex min-h-10 cursor-pointer items-center gap-2.5 px-1 text-sm text-muted-foreground">
          <input
            type="radio"
            name={group}
            value=""
            checked={value === ""}
            onChange={() => {
              setConstantOn(false);
              onChange("");
              close();
            }}
            className="size-[18px] shrink-0 accent-primary"
          />
          Not set
        </label>
      )}
      {value !== "" && !listed && !constant && (
        <p className="rounded-2xl border-[1.5px] border-primary bg-primary/[0.04] px-4 py-3 text-[13px] break-all text-foreground">
          {value === field.current ? "The snapshot's own: " : "Now: "}
          <code className="font-mono">{value.split("/").pop()}</code>
        </p>
      )}
      <ul className="space-y-2">
        {candidates.map((c) => (
          <CandidateCard
            key={c.value}
            c={c}
            title={c.name}
            group={group}
            map={false}
            selected={!constant && c.value === value}
            inDraft={false}
            longer={false}
            adds={c.linked === false && c.model_input ? addsNote(c.model_input) : null}
            fallbackUnit={field.unit}
            period={null}
            onSelect={() => {
              setConstantOn(false);
              onChange(c.value);
              close();
            }}
          />
        ))}
      </ul>
      {takesNumber && (
        <ConstantCard
          group={group}
          selected={constant}
          text={constant && listed === false ? value : ""}
          label={label}
          unit={field.unit}
          onSelect={() => {
            setConstantOn(true);
            if (!constant) onChange("");
          }}
          onType={(text) => {
            setConstantOn(true);
            onChange(text);
          }}
        />
      )}
      <div className="flex justify-end">
        <Button
          ref={opener}
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={true}
          aria-label={`Done choosing ${label}`}
          className="min-h-10 sm:min-h-8"
          onClick={close}
        >
          Done
        </Button>
      </div>
    </div>
  );
}
