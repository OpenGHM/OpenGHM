"use client";

import { useId, useState } from "react";
import { AlertCircle, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ParamFieldView } from "@/components/workspace/model-parameters/model-parameters-section";
import { CandidateChoice } from "@/components/workspace/processes/process-candidate-choice";
import type { ProcessCtx } from "@/components/workspace/processes/process-context";
import {
  displayValue,
  effectiveValue,
  changedNumberProblems,
  hasCandidates,
  type CustomParams,
  type ParamField,
  type ParamModule,
} from "@/lib/workspace/model-parameters";
import { gridContext } from "@/lib/workspace/dataset-coverage";
import { chooseChange } from "@/lib/workspace/dataset-choices";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import { cn } from "@/lib/utils";
import { alsoSet, isFilled, stageAdd } from "@/lib/workspace/process-add";
import { sentenceCase, requiredChoices, sameColumnProblems } from "@/lib/workspace/process-list";

/** The box every status icon of the card sits in: the height of the label's first line, so both states line up. */
const ICON_BOX = "grid size-5 shrink-0 place-items-center rounded-full";

/** The field's title in the card: a module's own dataset is the process's data. */
const titleOf = (field: ParamField, mod: ParamModule): string =>
  field.path === mod.path ? `${mod.name} data` : field.label;

/**
 * The card a process opens into when Add is pressed (ADR 0055): what it needs, filled in from the repository where only
 * one dataset fits ("The only one published") and left to be chosen, with the radio cards of the candidates (the dataset
 * picker's cards), where several do. Nothing is written until Add, which is off while something is left to choose; Cancel closes the card. A choice
 * that sets another key ("Also set: land cover aggregation to average") says so.
 */
export function ProcessAddCard({
  mod,
  ctx,
  onAdd,
  onCancel,
}: {
  mod: ParamModule;
  ctx: ProcessCtx;
  onAdd: (custom: CustomParams | null, forks: DatasetFork[] | null) => void;
  onCancel: () => void;
}) {
  const add = useId();
  const [stage] = useState(() =>
    stageAdd(ctx.tree, mod, ctx.custom, ctx.forks, ctx.coefficients),
  );
  const [custom, setCustom] = useState<CustomParams | null>(stage.custom);
  const [forks, setForks] = useState<DatasetFork[] | null>(stage.forks);
  const fields = requiredChoices(ctx.tree, mod, custom, ctx.coefficients);
  const left = fields.filter((f) => !isFilled(f, custom));
  // a number the draft typed that WBM would refuse (outside its bounds, or text the box could not read) is not added
  const problems = { ...changedNumberProblems(fields, custom), ...sameColumnProblems(fields, custom) };
  const problem = fields.find((f) => problems[f.path] !== undefined);
  const also = alsoSet(ctx.tree, ctx.custom, custom, mod);
  const choose = left[0];
  return (
    <div
      role="group"
      aria-labelledby={`add-${mod.path}`}
      data-adding={mod.path}
      className="space-y-3 rounded-2xl border border-primary/40 bg-primary/[0.03] px-4 py-4"
    >
      <div className="space-y-0.5">
        <h4
          id={`add-${mod.path}`}
          tabIndex={-1}
          className="text-sm font-semibold text-foreground outline-none"
        >
          {mod.name}
        </h4>
        <p className="text-[13px] text-muted-foreground">
          {fields.length === 0
            ? "It needs nothing from the repository."
            : "Filled in from the repository where only one dataset fits."}
        </p>
      </div>
      <ul className="space-y-3">
        {fields.map((field) => {
          const filled = isFilled(field, custom);
          const single = stage.only.has(field.path) && filled;
          const value = effectiveValue(field, custom) ?? "";
          const cards = !single && hasCandidates(field);
          const titleId = `${add}-${field.path}`;
          return (
            <li key={field.path} className="flex items-start gap-2.5">
              <span
                aria-hidden="true"
                className={cn(
                  ICON_BOX,
                  // a row the field renderer draws has 12px of padding above its label
                  !single && !cards && "mt-3",
                  filled ? "bg-success text-white" : "bg-warning/15 text-warning",
                )}
              >
                {filled ? (
                  <Check className="size-3.5" />
                ) : (
                  <AlertCircle className="size-3.5" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                {single ? (
                  <div className="space-y-0.5">
                    <p className="text-[14px] leading-5 font-semibold text-foreground">
                      {titleOf(field, mod)}
                    </p>
                    <p className="text-sm text-foreground">
                      {displayValue(field, value)}
                    </p>
                    <p className="text-[13px] text-muted-foreground">
                      The only one published
                    </p>
                  </div>
                ) : cards ? (
                  <div className="space-y-2">
                    <p
                      id={titleId}
                      className="text-[14px] leading-5 font-semibold text-foreground"
                    >
                      {titleOf(field, mod)}
                    </p>
                    <CandidateChoice
                      field={field}
                      label={titleOf(field, mod)}
                      labelledBy={titleId}
                      value={value}
                      grid={gridContext(ctx.tree, custom, field)}
                      onChange={(next) => {
                        const change = chooseChange(
                          ctx.tree,
                          custom,
                          forks,
                          field,
                          next,
                        );
                        setCustom(change.custom);
                        if (change.forks !== undefined) setForks(change.forks);
                      }}
                    />
                    {ctx.errors[field.path] && (
                      <p className="text-[13px] text-destructive">
                        {ctx.errors[field.path]}
                      </p>
                    )}
                  </div>
                ) : (
                  <ParamFieldView
                    field={{ ...field, label: titleOf(field, mod) }}
                    tree={ctx.tree}
                    custom={custom}
                    forks={forks}
                    datasetId={ctx.datasetId}
                    error={ctx.errors[field.path]}
                    showKeys={false}
                    update={(next, nextForks) => {
                      setCustom(next);
                      if (nextForks !== undefined) setForks(nextForks);
                    }}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {also.length > 0 && (
        <p className="text-[13px] leading-normal text-muted-foreground">
          Also set:{" "}
          {also.map((a) => `${sentenceCase(a.label)} to ${a.value}`).join(", ")}
          . The other settings stay at WBM&apos;s defaults; change them later in
          the process&apos;s settings.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/60 pt-3">
        {choose && (
          <p
            role="status"
            className="mr-auto min-w-0 text-[13px] text-muted-foreground"
          >
            Choose {sentenceCase(titleOf(choose, mod))} to add it.
          </p>
        )}
        {!choose && problem && (
          <p
            role="status"
            className="mr-auto min-w-0 text-[13px] text-destructive"
          >
            {titleOf(problem, mod)}: {problems[problem.path]}
          </p>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-10 sm:min-h-8"
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          className="min-h-10 sm:min-h-8"
          disabled={left.length > 0 || problem !== undefined}
          onClick={() => onAdd(custom, forks)}
        >
          Add {sentenceCase(mod.name)}
        </Button>
      </div>
    </div>
  );
}
