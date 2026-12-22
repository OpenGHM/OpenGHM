"use client";

import { useState } from "react";
import { ChevronRight, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ProcessCard } from "@/components/workspace/processes/process-card";
import type { ProcessCtx } from "@/components/workspace/processes/process-context";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import type { CustomParams } from "@/lib/workspace/model-parameters";
import { findSettingAction } from "@/components/workspace/setting-row";
import { useSectionHelp } from "@/components/workspace/wizard-help-context";
import { cn } from "@/lib/utils";
import {
  filterOf,
  filterProcesses,
  processCounts,
  type ProcessEntry,
  type ProcessFilter,
} from "@/lib/workspace/process-list";

/** The id of the "Add a process" button, which the drawer gives focus back to. */
export const ADD_PROCESS_ID = "add-process";

const FILTERS: readonly { value: ProcessFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "on", label: "On" },
  { value: "can_add", label: "Can be added" },
  { value: "unavailable", label: "Not available yet" },
];

/** The heading of a group of the list. */
const GROUPS: readonly {
  value: Exclude<ProcessFilter, "all">;
  label: string;
  hint?: string;
}[] = [
  { value: "on", label: "On" },
  { value: "can_add", label: "Can be added" },
  {
    value: "unavailable",
    label: "Not available yet",
    hint: "The repository has no data for these",
  },
];

/**
 * The drawer that lists every process of this WBM version (ADR 0055): those that are on, those that can be added with
 * the data the repository publishes, and those that are not available yet and why. A process an output turns on is
 * listed as On, marked From an output (it is changed in Outputs), so the On count is the Processes section's.
 * A search looks in names, init keys and what a process needs; the filters show one kind, each with its count. Add opens
 * the process's card in place (`ProcessAddCard`); nothing is written until that card's Add, which writes it and closes the drawer. It is a dialog: focus stays
 * in it, Escape closes it, and focus returns to the "Add a process" button.
 */
export function ProcessesDrawer({
  entries,
  ctx,
  onAdd,
  onClose,
}: {
  entries: readonly ProcessEntry[];
  ctx: ProcessCtx;
  /** A process was added: the new `custom_params` and forks. */
  onAdd: (
    entry: ProcessEntry,
    custom: CustomParams | null,
    forks: DatasetFork[] | null,
  ) => void;
  onClose: () => void;
}) {
  const help = useSectionHelp("rivers");
  const [opener] = useState(() => findSettingAction(ADD_PROCESS_ID));
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ProcessFilter>("all");
  const [adding, setAdding] = useState<string | null>(null);
  const [showUnavailable, setShowUnavailable] = useState(false);
  const counts = processCounts(entries);
  const shown = filterProcesses(entries, filter, query);
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="sm:max-w-[720px]"
        // Escape leaves an open Add card first; the drawer closes on the next one
        onEscapeKeyDown={(event) => {
          if (adding !== null) {
            event.preventDefault();
            setAdding(null);
          }
        }}
        onCloseAutoFocus={(event) => {
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus();
          }
        }}
      >
        <SheetHeader>
          <p className="text-[13px] font-semibold tracking-wide text-primary uppercase">
            Processes
          </p>
          <SheetTitle className="text-[18px] font-[650] tracking-[-0.02em]">
            Add a process
          </SheetTitle>
          <SheetDescription>
            All {entries.length} processes. A process brings
            the data it needs, filled in from the repository where only one
            dataset fits. Whether one can be added is decided by the datasets
            published in the repository.
          </SheetDescription>
        </SheetHeader>
        <SheetBody {...help} className="space-y-4">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={query}
              autoComplete="off"
              spellCheck={false}
              placeholder="Search processes or init keys"
              aria-label="Search processes"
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
          <div
            role="group"
            aria-label="Show processes"
            className="flex flex-wrap gap-1.5"
          >
            {FILTERS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
                className={cn(
                  "inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3 text-[14px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none sm:min-h-8",
                  filter === value
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
                <span className="tabular-nums">· {counts[value]}</span>
              </button>
            ))}
          </div>
          {shown.length === 0 ? (
            <p
              role="status"
              className="py-6 text-center text-sm text-muted-foreground"
            >
              No process matches
              {query.trim() !== "" ? ` “${query.trim()}”` : ""}.
            </p>
          ) : (
            GROUPS.map((group) => {
              const items = shown.filter(
                (entry) => filterOf(entry.state) === group.value,
              );
              if (items.length === 0) return null;
              // what cannot be added yet is folded away in the whole list, until its arrow opens it; the filter of its
              // own and a search show it
              const foldable = group.value === "unavailable" && filter === "all" && query.trim() === "";
              const open = !foldable || showUnavailable;
              const listId = `process-group-${group.value}`;
              const heading = (
                <>
                  {group.label}
                  <span className="ml-1.5 font-normal tabular-nums">
                    {items.length}
                  </span>
                </>
              );
              return (
                <section
                  key={group.value}
                  aria-label={group.label}
                  className="space-y-1"
                >
                  <h3 className="text-[13px] font-semibold tracking-wide text-muted-foreground uppercase">
                    {foldable ? (
                      <button
                        type="button"
                        aria-label={`${open ? "Hide" : "Show"} processes not available yet (${items.length})`}
                        aria-expanded={open}
                        aria-controls={listId}
                        onClick={() => setShowUnavailable((v) => !v)}
                        className="-ml-1 inline-flex min-h-8 items-center gap-1 rounded-md px-1 uppercase outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      >
                        <ChevronRight
                          aria-hidden="true"
                          className={cn("size-4 transition-transform motion-reduce:transition-none", open && "rotate-90")}
                        />
                        {heading}
                      </button>
                    ) : (
                      heading
                    )}
                  </h3>
                  {open && group.hint && filter === "all" && (
                    <p className="text-[13px] text-muted-foreground">
                      {group.hint}
                    </p>
                  )}
                  {open && <ul id={listId} className="divide-y divide-border">
                    {items.map((entry) => (
                      <ProcessCard
                        key={entry.id}
                        entry={entry}
                        ctx={ctx}
                        adding={adding === entry.id}
                        onAdding={(on) => setAdding(on ? entry.id : null)}
                        onAdd={(custom, forks) => {
                          setAdding(null);
                          onAdd(entry, custom, forks);
                          onClose();
                        }}
                      />
                    ))}
                  </ul>}
                </section>
              );
            })
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
