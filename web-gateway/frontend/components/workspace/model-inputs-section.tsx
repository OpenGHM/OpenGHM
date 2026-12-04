"use client";

import { useId, useState } from "react";
import { ChevronRight, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { draftField, revealsDraftField } from "@/components/workspace/draft-field";
import { DraftSection } from "@/components/workspace/draft-section";
import { cn } from "@/lib/utils";
import {
  categoryOfInputs,
  describeInputs,
  knownInputs,
  listDiffers,
  swapInput,
  swapSlots,
  type DatasetsChange,
  type InputInfo,
} from "@/lib/workspace/dataset-choices";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import type { CustomParams, ModelParameters } from "@/lib/workspace/model-parameters";

/**
 * The model inputs the run reads, on Review: a closed disclosure ("Model inputs (N)") with the snapshot's, the ones
 * a chosen dataset added and an input swapped for another of its category, and a button for each swap the
 * catalogue offers. A choice of a dataset anywhere in the wizard changes this list (ADR 0046); this is where it
 * is read and where an input is swapped as a whole. A run that reads other inputs than the snapshot says it builds
 * its own spool.
 *
 * `base` is the snapshot's list (empty for a draft from a WBM code version) and `listed` the run's now.
 */
export function ModelInputsSection({
  tree,
  custom,
  forks,
  base,
  listed,
  inputCatalogue,
  error,
  onChange,
}: {
  tree: ModelParameters | null;
  custom: CustomParams | null;
  forks: readonly DatasetFork[] | null;
  base: readonly string[];
  listed: readonly string[];
  /** Every published model input, for the swaps. */
  inputCatalogue: readonly InputInfo[];
  /** What the server said about the list. */
  error?: string;
  onChange: (change: DatasetsChange) => void;
}) {
  const inputsId = useId();
  const [open, setOpen] = useState(false);
  const known = knownInputs(tree, inputCatalogue);
  const categoryOf = categoryOfInputs(known);
  const lines = describeInputs(base, listed, known, categoryOf);
  const slots = swapSlots(base, listed, known, categoryOf);
  const differs = base.length > 0 && listDiffers(base, listed);
  const expanded = open || error !== undefined;
  if (lines.length === 0 && !error) return null;
  return (
    <DraftSection>
      {differs && (
        <p role="status" className="flex items-start gap-1.5 text-[13px] text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>This run uses other model inputs than the snapshot, so it builds its own spool and takes longer.</span>
        </p>
      )}
      {error && <p className="text-[13px] text-destructive">{error}</p>}
      <div {...draftField("modelInput")}>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={inputsId}
          onClick={() => setOpen((v) => !v)}
          {...revealsDraftField("modelInput")}
          className="inline-flex min-h-10 items-center gap-1 rounded text-sm font-semibold text-foreground outline-none hover:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn("size-4 transition-transform motion-reduce:transition-none", expanded && "rotate-90")}
          />
          Model inputs ({lines.length})
        </button>
        {expanded && (
          <div id={inputsId} className="mt-2 space-y-3">
            <ul className="space-y-1 text-sm leading-snug">
              {lines.map((line) => (
                <li key={line.id}>
                  {line.name}
                  {line.category ? ` (${line.category})` : ""}
                  {line.kind === "added" && <span className="text-primary"> · added by this draft</span>}
                  {line.kind === "replaces" && <span className="text-primary"> · replaces {line.replaces}</span>}
                </li>
              ))}
            </ul>
            {slots.map((slot) => (
              <div key={slot.base} className="flex flex-wrap items-center gap-2">
                {slot.others.map((other) => (
                  <Button
                    key={other.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-10 sm:min-h-8"
                    onClick={() => {
                      const swapped = swapInput(tree, [...listed], custom, forks, slot.occupant.id, other.id);
                      onChange({ custom: swapped.custom, forks: swapped.forks, modelInputIds: swapped.listed });
                    }}
                  >
                    {other.id === slot.base ? `Back to ${other.name}` : `Use ${other.name} for ${slot.occupant.category}`}
                  </Button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </DraftSection>
  );
}
