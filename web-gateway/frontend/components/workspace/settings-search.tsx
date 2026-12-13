"use client";

import { useId, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { searchSettings, type SearchEntry } from "@/lib/workspace/settings-search";

/** How long a pick waits for the dialog to finish closing before it is handed over anyway. */
const PICK_FALLBACK_MS = 600;

const KIND_WORD: Record<SearchEntry["kind"], string> = {
  setting: "Setting",
  process: "Process",
  coefficient: "Coefficient",
  parameter: "Parameter",
  section: "Section",
};

/** The box and the results: mounted only while the dialog is open, so each opening starts with an empty box. */
function SearchBody({
  index,
  onChoose,
}: {
  index: readonly SearchEntry[];
  onChoose: (entry: SearchEntry) => void;
}) {
  const [query, setQuery] = useState("");
  const [marked, setMarked] = useState(0);
  const listId = useId();
  const result = useMemo(() => searchSettings(index, query), [index, query]);
  const flat = result.groups.flatMap((group) => group.entries);
  const optionId = (entry: SearchEntry) => `${listId}-${entry.id}`;
  const current = flat[Math.min(marked, flat.length - 1)] ?? null;
  const choose = onChoose;
  return (
    <>
        <div className="flex items-center gap-2.5 border-b px-4">
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          role="combobox"
          aria-expanded={flat.length > 0}
          aria-controls={flat.length > 0 ? listId : undefined}
          aria-activedescendant={current ? optionId(current) : undefined}
          aria-autocomplete="list"
          aria-label="Search settings or init keys"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          value={query}
          placeholder="Search settings or init keys"
          onChange={(e) => {
            setQuery(e.target.value);
            setMarked(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (flat.length === 0) return;
              setMarked((m) => (e.key === "ArrowDown" ? (m + 1) % flat.length : (m - 1 + flat.length) % flat.length));
            } else if (e.key === "Enter" && current) {
              e.preventDefault();
              choose(current);
            }
          }}
          className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        <kbd className="hidden shrink-0 rounded border bg-muted px-1.5 py-0.5 font-mono text-[13px] text-muted-foreground sm:inline">
          Esc
        </kbd>
      </div>

      <div className="max-h-[60vh] overflow-y-auto p-2">
        {query.trim() === "" ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            Type a setting, a process or an init key, for example precipitation, irrigation or alpha.
          </p>
        ) : flat.length === 0 ? (
          <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">
            Nothing matches &ldquo;{query.trim()}&rdquo;.
          </p>
        ) : (
          <div id={listId} role="listbox" aria-label="Results">
            {result.groups.map((group) => (
              <div key={group.section} role="group" aria-label={group.label} className="pb-1">
                <p aria-hidden="true" className="px-3 pt-2 pb-1 text-[13px] font-semibold tracking-wide text-primary uppercase">
                  {group.label}
                </p>
                {group.entries.map((entry) => {
                  const on = entry === current;
                  return (
                    <div
                      key={entry.id}
                      id={optionId(entry)}
                      role="option"
                      aria-selected={on}
                      onMouseMove={() => setMarked(flat.indexOf(entry))}
                      onClick={() => choose(entry)}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-1.5",
                        on && "bg-accent"
                      )}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-foreground">{entry.label}</span>
                        {entry.keys.length > 0 && (
                          <span className="block truncate font-mono text-[13px] text-muted-foreground">
                            {entry.keys.join(", ")}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-[13px] text-muted-foreground">{KIND_WORD[entry.kind]}</span>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
        {result.more > 0 && (
          <p className="px-3 py-2 text-center text-[13px] text-muted-foreground">
            {result.more} more match. Type more of the name to narrow the list.
          </p>
        )}
      </div>
      <p role="status" className="sr-only">
        {query.trim() === "" ? "" : flat.length === 0 ? "No results" : `${flat.length} results`}
      </p>
    </>
  );
}

/**
 * "Search settings or init keys" (ADR 0056): one search for the whole settings page, opened from the band's button or
 * with Cmd/Ctrl+K. A box and, under it, what it finds grouped by section: every row, process and parameter of the tree by
 * its label or its init key. The list follows the ARIA combobox pattern: the box keeps focus, the arrow keys move the
 * marked result, Enter or a click picks it, Escape closes. A pick closes the dialog and hands the entry to `onPick`
 * once focus would return to the button that opened it, so the page can bring the setting into view and focus it
 * instead.
 */
export function SettingsSearch({
  open,
  onOpenChange,
  index,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  index: readonly SearchEntry[];
  /** An entry was picked; called after the dialog has closed. */
  onPick: (entry: SearchEntry) => void;
}) {
  const picked = useRef<SearchEntry | null>(null);
  const hand = (entry: SearchEntry) => {
    if (picked.current !== entry) return;
    picked.current = null;
    onPick(entry);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[10vh] max-h-[80vh] translate-y-0 gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          const entry = picked.current;
          if (!entry) return;
          event.preventDefault();
          hand(entry);
        }}
      >
        <DialogTitle className="sr-only">Search settings or init keys</DialogTitle>
        <DialogDescription className="sr-only">
          Type a setting, a process or an init key. Use the arrow keys to move through the results and Enter to go to one.
        </DialogDescription>
        <SearchBody
          index={index}
          onChoose={(entry) => {
            picked.current = entry;
            onOpenChange(false);
            // Focus normally comes back to the button once the dialog has finished closing, which is when the
            // pick is handed over; a page that does not run the closing animation (a hidden tab) gets it a moment later.
            setTimeout(() => hand(entry), PICK_FALLBACK_MS);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
