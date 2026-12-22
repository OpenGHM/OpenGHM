"use client";

import { Button } from "@/components/ui/button";
import { ProcessAddCard } from "@/components/workspace/processes/process-add-card";
import type { ProcessCtx } from "@/components/workspace/processes/process-context";
import { cn } from "@/lib/utils";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import type { CustomParams } from "@/lib/workspace/model-parameters";
import { processValue, type ProcessEntry } from "@/lib/workspace/process-list";

const BADGE =
  "shrink-0 rounded-full px-2 py-0.5 text-[13px] leading-none font-semibold";

/** One process in the Add a process drawer: its name, a line on its state (what it needs, why it cannot be added, what
 *  turns it on) and the one thing to do with it: Add, or the mark that it is on. Add opens
 *  `ProcessAddCard` in its place. */
export function ProcessCard({
  entry,
  ctx,
  adding,
  onAdding,
  onAdd,
}: {
  entry: ProcessEntry;
  ctx: ProcessCtx;
  /** The card is open for this process. */
  adding: boolean;
  onAdding: (on: boolean) => void;
  onAdd: (custom: CustomParams | null, forks: DatasetFork[] | null) => void;
}) {
  if (adding && entry.mod) {
    return (
      <li data-process={entry.id}>
        <ProcessAddCard
          mod={entry.mod}
          ctx={ctx}
          onAdd={onAdd}
          onCancel={() => onAdding(false)}
        />
      </li>
    );
  }
  const line =
    entry.state === "on"
      ? entry.mod
        ? (processValue(entry.mod, ctx.custom) ?? entry.mod.path)
        : entry.cancelled
          ? `Not running: ${entry.cancelled}, so WBM drops ${entry.lockedBy.join(", ")}`
          : `On because ${entry.lockedBy.join(", ")} ${entry.lockedBy.length === 1 ? "is an output" : "are outputs"}`
      : entry.state === "switched_off"
        ? "Switched off in this draft"
        : entry.state === "can_add"
          ? (entry.needs ?? "Nothing to choose: it can be added as it is")
          : entry.reason;
  return (
    <li
      data-process={entry.id}
      className="flex items-start justify-between gap-3 px-1 py-3.5"
    >
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-semibold text-foreground">{entry.name}</p>
        {line && (
          <p className="text-[13px] leading-normal break-words text-muted-foreground">
            {line}
          </p>
        )}
      </div>
      {entry.state === "can_add" && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Add ${entry.name}`}
          className="min-h-10 shrink-0 sm:min-h-8"
          onClick={() => onAdding(true)}
        >
          Add
        </Button>
      )}
      {(entry.state === "on" || entry.state === "switched_off") && (
        <span
          className={cn(
            BADGE,
            entry.state === "on" && !entry.cancelled && !entry.derived
              ? "bg-success/10 text-success"
              : "bg-muted text-muted-foreground",
          )}
        >
          {entry.derived ? "From an output" : entry.state === "on" && !entry.cancelled ? "On" : "Off"}
        </span>
      )}
    </li>
  );
}
