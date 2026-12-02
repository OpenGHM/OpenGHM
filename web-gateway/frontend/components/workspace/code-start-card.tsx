"use client";

import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CodeOption } from "@/lib/workspace/code-start";

/**
 * "New snapshot from WBM code" on the Start screen, beside the snapshot search (ADR 0050): for a
 * researcher whose new snapshot is not a variation of a published one. Each published WBM version is
 * a row; one a draft can start from (current, with its container image pinned) has a Start button, the
 * others are shown with why they cannot (legacy, withdrawn, no image pinned yet). Choosing opens the
 * wizard at Data with nothing stored. When the list of versions could not be read, it says so.
 */
export function CodeStartCard({
  options,
  readable,
  pendingVersion,
  disabled,
  onStart,
}: {
  options: readonly CodeOption[];
  /** False when the list of code versions could not be read. */
  readable: boolean;
  /** The version asked for last, while its page opens. */
  pendingVersion: string | null;
  disabled: boolean;
  onStart: (version: string) => void;
}) {
  const none = !options.some((o) => o.startable);
  return (
    <section aria-labelledby="code-start-title" className="space-y-3 rounded-card bg-card px-5 py-5 shadow-card sm:px-[30px]">
      <div className="space-y-1">
        <h3 id="code-start-title" className="text-[18px] font-[650] tracking-[-0.02em] text-foreground">
          New snapshot from WBM code
        </h3>
        <p className="text-sm text-muted-foreground">
          Start with no model snapshot behind it: choose a WBM version, then the river network, the climate and
          soil data and the period yourself.
        </p>
      </div>
      {!readable ? (
        <p role="status" className="text-sm text-muted-foreground">
          The list of WBM code versions could not be read right now. Reload the page to try again.
        </p>
      ) : (
        <>
          <ul aria-label="WBM code versions" className="divide-y divide-border/60">
            {options.map((option) => (
              <li key={option.version} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-foreground">WBM {option.version}</p>
                  {option.why && <p className="text-xs text-muted-foreground">{option.why}</p>}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!option.startable || disabled}
                  aria-label={`Start a new snapshot from WBM ${option.version}`}
                  className="min-h-10 sm:min-h-8"
                  onClick={() => onStart(option.version)}
                >
                  {pendingVersion === option.version && <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />}
                  {pendingVersion === option.version ? "Opening…" : "Start"}
                </Button>
              </li>
            ))}
          </ul>
          {none && (
            <p role="status" className="text-xs text-muted-foreground">
              No WBM version can start a new snapshot yet.
            </p>
          )}
        </>
      )}
    </section>
  );
}
