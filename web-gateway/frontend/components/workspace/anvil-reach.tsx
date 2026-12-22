"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * What a run's page knows about Anvil's reach. The output, the files and the logs all read
 * from Anvil, so when it cannot be reached all three fail at once; each used to say so with
 * its own error and its own Retry. Now each reports here, shows a quiet line of its own, and
 * the page shows one notice (`AnvilNotice`) with one Retry, which every panel that failed
 * for that reason answers by reading again (`retryToken`).
 */
interface AnvilReach {
  /** Some panel could not reach Anvil. */
  down: boolean;
  /** Changes each time the notice's Retry is pressed. */
  retryToken: number;
  report: (source: string, unreachable: boolean) => void;
  retry: () => void;
}

const Context = createContext<AnvilReach | null>(null);

export function AnvilReachProvider({ children }: { children: React.ReactNode }) {
  const [sources, setSources] = useState<ReadonlySet<string>>(new Set());
  const [retryToken, setRetryToken] = useState(0);
  const report = useCallback((source: string, unreachable: boolean) => {
    setSources((previous) => {
      if (previous.has(source) === unreachable) return previous;
      const next = new Set(previous);
      if (unreachable) next.add(source);
      else next.delete(source);
      return next;
    });
  }, []);
  const retry = useCallback(() => setRetryToken((n) => n + 1), []);
  const value = useMemo(
    () => ({ down: sources.size > 0, retryToken, report, retry }),
    [sources, retryToken, report, retry]
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** The page's Anvil state, or null where there is no provider (a panel used on its own). */
export function useAnvilReach(): AnvilReach | null {
  return useContext(Context);
}

/** Say whether `source` could not reach Anvil; it is withdrawn when the panel goes away. */
export function useReportAnvil(source: string, unreachable: boolean): void {
  const reach = useContext(Context);
  const report = reach?.report;
  useEffect(() => {
    if (!report) return;
    report(source, unreachable);
    return () => report(source, false);
  }, [report, source, unreachable]);
}

/** Runs `again` each time the notice's Retry is pressed (not on mount). */
export function useOnAnvilRetry(again: () => void): void {
  const token = useContext(Context)?.retryToken ?? 0;
  const seen = useRef(token);
  useEffect(() => {
    if (token === seen.current) return;
    seen.current = token;
    again();
  }, [token, again]);
}

/** The one message when Anvil cannot be reached, with the one Retry. Nothing while it can. */
export function AnvilNotice() {
  const reach = useContext(Context);
  if (!reach?.down) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card border border-border/70 bg-card p-5 shadow-card"
    >
      <AlertCircle className="size-5 shrink-0 text-warning" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-sm text-foreground">
        Anvil could not be reached, so this run&apos;s output, files and logs cannot be read right now. The rest of
        the page is unaffected.
      </p>
      <Button type="button" variant="outline" size="sm" onClick={reach.retry}>
        <RotateCw className="size-4" aria-hidden="true" />
        Retry
      </Button>
    </div>
  );
}
