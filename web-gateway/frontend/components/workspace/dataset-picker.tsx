"use client";

import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { addsNote, candidateGroups, fieldTitle, snapshotDatasetName } from "@/lib/workspace/dataset-choices";
import { isFileField, type DatasetCandidate, type ParamField } from "@/lib/workspace/model-parameters";

/** What the model input declares a dataset covers: its dates, or "climatology" for one without. */
export function describeCoverage(candidate: DatasetCandidate): string | null {
  if (candidate.kind !== undefined || candidate.temporal_coverage === undefined) return null;
  if (candidate.temporal_coverage === null) return "climatology";
  return `${candidate.temporal_coverage.start} to ${candidate.temporal_coverage.end}`;
}

/** The time step and the unit of a dataset, as one short phrase. */
export function describeStep(candidate: DatasetCandidate): string {
  return [candidate.time_series, candidate.unit].filter((part) => part && part.trim() !== "").join(" · ");
}

/**
 * The choice of a dataset for a field the tree marks (ADR 0046): a sheet over the right edge that
 * lists the published datasets of the field's subcategory, grouped by the model input that holds
 * them, the inputs the run uses first. Each says its name, code, subcategory, unit and time step, the
 * coverage the input declares, and the init it is read from in small mono text (two descriptors of
 * one file that differ only in their dates are told apart by it); a dataset of an input the run does
 * not use yet says that choosing it adds that input. A dataset WBM cannot read here is listed,
 * greyed, with its reason; one only a copy can use says what the copy repairs. Choosing closes the
 * sheet; going back to the snapshot's own dataset is a button when the draft changed it.
 */
export function DatasetPicker({
  field,
  value,
  listed,
  changed,
  copied,
  onChoose,
  onReset,
  onClose,
}: {
  /** The field being chosen for; null keeps the sheet closed. */
  field: ParamField | null;
  /** What the field reads in this draft. */
  value: string;
  /** The run's list of model inputs: the inputs it uses are linked. */
  listed: readonly string[];
  /** The draft changed the field: the snapshot's own dataset can be taken back. */
  changed: boolean;
  /** The draft has a copy of the dataset the field reads (Edit dataset): a choice drops it. */
  copied: boolean;
  onChoose: (value: string) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const groups = field ? candidateGroups(field, listed) : [];
  return (
    <Sheet open={field !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="sm:max-w-xl">
        {field && (
          <>
            <SheetHeader>
              <SheetTitle>
                Choose {isFileField(field) ? "a file" : "a dataset"} for {fieldTitle(field)}
              </SheetTitle>
              <SheetDescription>
                {isFileField(field) ? "Published files of the same kind" : "Published datasets of the same kind"}
                {field.unit ? ` in ${field.unit}` : ""}, from every model input in the repository.
              </SheetDescription>
            </SheetHeader>
            <SheetBody className="space-y-5">
              {changed && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2.5 text-[13px]">
                  <span className="min-w-0 break-words">
                    Snapshot&apos;s own: <span className="font-medium">{snapshotDatasetName(field)}</span>
                  </span>
                  <Button type="button" variant="outline" size="sm" className="min-h-10 sm:min-h-8" onClick={onReset}>
                    Use the snapshot&apos;s dataset
                  </Button>
                </div>
              )}
              {copied && (
                <p className="text-xs text-warning">
                  This field has a copy of the dataset it reads now (Edit dataset). Choosing another dataset drops the copy.
                </p>
              )}
              {groups.map((group) => (
                <section key={group.input.id} aria-label={group.input.name} className="space-y-2">
                  <h4 className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                    {group.input.name}
                    {group.input.category ? ` · ${group.input.category}` : ""}
                    <span className="ml-1.5 font-normal tracking-normal normal-case">
                      {group.linked ? "used by this run" : "not used by this run yet"}
                    </span>
                  </h4>
                  <ul className="space-y-2">
                    {group.candidates.map((c) => {
                      const selected = c.value === value;
                      const unusable = c.disabled !== null;
                      const coverage = describeCoverage(c);
                      const step = describeStep(c);
                      return (
                        <li key={c.value}>
                          <button
                            type="button"
                            disabled={unusable}
                            aria-pressed={selected}
                            title={c.disabled ?? undefined}
                            onClick={() => onChoose(c.value)}
                            className={cn(
                              "flex w-full min-w-0 items-start gap-3 rounded-lg border px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none",
                              selected ? "border-primary bg-primary/[0.04]" : "border-border/70 hover:bg-accent",
                              unusable && "cursor-not-allowed opacity-60 hover:bg-transparent"
                            )}
                          >
                            <span className="min-w-0 flex-1 space-y-0.5">
                              <span className="block text-[13.5px] leading-snug font-semibold break-words text-foreground">
                                {c.name}
                              </span>
                              {c.kind === undefined && (
                                <span className="block text-xs text-muted-foreground">
                                  <code className="font-mono">{c.code}</code>
                                  {c.subcategory ? ` · ${c.subcategory}` : ""}
                                </span>
                              )}
                              {(step !== "" || coverage) && (
                                <span className="block text-xs text-muted-foreground">
                                  {[step, coverage ? `covers ${coverage}` : null].filter(Boolean).join(" · ")}
                                </span>
                              )}
                              <code className="block font-mono text-[11px] leading-snug break-all text-muted-foreground">
                                {c.value}
                              </code>
                              {!group.linked && (
                                <span className="block text-xs font-medium text-primary">{addsNote(group.input)}</span>
                              )}
                              {c.repair && !unusable && <span className="block text-xs text-muted-foreground">{c.repair}</span>}
                              {unusable && <span className="block text-xs text-destructive">{c.disabled}</span>}
                            </span>
                            {selected && (
                              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                                <Check className="size-3.5" aria-hidden="true" />
                                In use
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
              {groups.length === 0 && (
                <p className="text-sm text-muted-foreground">No published dataset of this kind is available for {fieldTitle(field)}.</p>
              )}
            </SheetBody>
            <SheetFooter>
              <Button type="button" variant="outline" className="min-h-10" onClick={onClose}>
                Cancel
              </Button>
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
