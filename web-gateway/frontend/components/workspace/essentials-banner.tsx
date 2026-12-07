"use client";

import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ESSENTIAL_COUNT, type Essential } from "@/lib/workspace/essentials";
import { cn } from "@/lib/utils";

/**
 * The card at the top of the settings page of a draft from a WBM code version: how many of the seven essentials are
 * still to set, a strip of seven segments (decorative: the heading says it), and the button that goes to the next one.
 * Nothing renders once none is left; a snapshot draft has no essentials and the page does not render it.
 */
export function EssentialsBanner({
  items,
  left,
  next,
  onContinue,
}: {
  items: readonly Essential[];
  left: number;
  next: Essential | null;
  onContinue: (next: Essential) => void;
}) {
  if (left === 0 || !next) return null;
  return (
    <section aria-labelledby="essentials-heading" className="flex flex-wrap items-center gap-x-6 gap-y-4 rounded-2xl border border-border bg-card px-[22px] py-5">
      <div className="min-w-[min(100%,20rem)] flex-1">
        <h2 id="essentials-heading" className="text-[17px] leading-snug font-[650] tracking-[-0.02em] text-foreground">
          {left} of {ESSENTIAL_COUNT} essentials left
        </h2>
        <p className="mt-1 text-[14px] leading-normal text-muted-foreground">
          A run needs these before WBM can start. They are filled in order: each offers only what fits the choices before it.
        </p>
        <div aria-hidden="true" className="mt-3 flex gap-1">
          {/* filled from the left, one segment for each essential done: the strip is a count, not a map of the list */}
          {items.map((item, i) => (
            <span
              key={item.id}
              className={cn("h-[5px] flex-1 rounded-full", i < items.length - left ? "bg-success" : "bg-muted")}
            />
          ))}
        </div>
      </div>
      <Button type="button" size="lg" className="min-h-11 rounded-xl" onClick={() => onContinue(next)}>
        Continue: {next.label}
        <ArrowRight aria-hidden="true" className="size-4" />
      </Button>
    </section>
  );
}
