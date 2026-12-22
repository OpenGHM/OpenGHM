"use client";

import { useState, type ReactNode } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import { CoverageThumbnail, type CoverageBox } from "@/components/repository/coverage-thumbnail";
import { cn } from "@/lib/utils";
import type { CodeOption } from "@/lib/workspace/code-start";

/** A published snapshot the first card shows as a sample: its title and where it lies. */
export interface StartExample {
  id: string;
  title: string;
  box: CoverageBox;
}

const CARD =
  "group/card relative flex flex-col overflow-hidden rounded-card border border-border bg-card shadow-card transition-[border-color,box-shadow] duration-200 hover:border-primary hover:ring-[3px] hover:ring-primary/15 has-[button[data-start]:focus-visible]:ring-[3px] has-[button[data-start]:focus-visible]:ring-ring/50";
const PREVIEW = "relative h-[212px] overflow-hidden border-b border-border bg-gradient-to-br from-secondary/70 to-muted";
const EYEBROW = "font-mono text-[13px] font-medium tracking-[0.05em] text-muted-foreground uppercase";
const TAG = "inline-flex min-h-7 items-center rounded-full bg-muted px-2.5 text-[14px] font-medium text-foreground/80";
// The whole card is the one button: its `after` layer covers the card, the way a snapshot card's title does.
const START_BUTTON =
  "text-left outline-none after:absolute after:inset-0 after:content-[''] disabled:cursor-not-allowed";

function Go({ dark = false }: { dark?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-10 shrink-0 place-items-center rounded-full",
        dark ? "bg-foreground text-background" : "bg-primary text-primary-foreground"
      )}
    >
      <ArrowRight className="size-[18px] transition-transform group-hover/card:translate-x-0.5" />
    </span>
  );
}

function Opening() {
  return (
    <div
      role="status"
      className="absolute inset-0 z-20 flex items-center justify-center gap-2 bg-card/85 text-[14px] font-medium text-foreground"
    >
      <Loader2 aria-hidden="true" className="size-4 text-primary motion-safe:animate-spin" />
      Opening…
    </div>
  );
}

/** Up to three of the repository's snapshots, fanned out like cards in a hand. */
function Fan({ examples }: { examples: readonly StartExample[] }) {
  // The middle one is drawn on top: the first example, then its neighbours either side.
  const [middle, left, right] = examples;
  const slots: [StartExample | undefined, string][] = [
    [left, "left-[5%] top-9 -rotate-[7deg] z-[1]"],
    [right, "right-[5%] top-8 rotate-[6deg] z-[1]"],
    [middle, "left-1/2 top-[22px] z-[2] -translate-x-1/2"],
  ];
  return (
    <>
      {slots.map(([example, place]) =>
        example ? (
          <div
            key={example.id}
            className={cn(
              "absolute flex w-[46%] max-w-[210px] flex-col gap-1.5 rounded-xl border border-border bg-card p-2 shadow-card",
              place
            )}
          >
            <CoverageThumbnail
              box={example.box}
              aspect="wide"
              showLabel={false}
              className="aspect-[2/1] rounded-[10px] border-[1.5px] border-data-1/70"
            />
            <p className="truncate text-[13px] font-semibold text-foreground">{example.title}</p>
          </div>
        ) : null
      )}
    </>
  );
}

/**
 * "Build on a published snapshot", the recommended way in: a fan of a few published snapshots (their
 * real titles), what is already chosen, and the way into the snapshot chooser. The whole card is one
 * button.
 */
export function SnapshotStartCard({
  examples,
  opening,
  disabled,
  onStart,
}: {
  examples: readonly StartExample[];
  opening: boolean;
  disabled: boolean;
  onStart: () => void;
}) {
  return (
    <article className={CARD}>
      <div aria-hidden="true" className={PREVIEW}>
        <Fan examples={examples} />
      </div>
      <div className="flex flex-1 flex-col gap-3 px-6 pt-6 pb-6 sm:px-7">
        <div className="flex flex-wrap items-center gap-2">
          <p className={EYEBROW}>Most runs start here</p>
          <span className="inline-flex items-center rounded-full bg-secondary px-2 py-0.5 text-[13px] font-semibold text-secondary-foreground">
            Recommended
          </span>
        </div>
        <h2 className="text-[18px] leading-tight font-bold tracking-[-0.025em] text-foreground">
          <button type="button" data-start="" disabled={disabled} onClick={onStart} className={START_BUTTON}>
            Build on a published snapshot
          </button>
        </h2>
        <p className="text-[14px] leading-relaxed text-muted-foreground">
          Its region, data and settings are already in place. Change what your question needs, and run it.
        </p>
        <ul className="flex flex-wrap gap-1.5">
          {["Region and data chosen", "Change period, data, processes, outputs", "Tells you when results already exist"].map((t) => (
            <li key={t} className={TAG}>
              {t}
            </li>
          ))}
        </ul>
        <div className="mt-auto flex items-center justify-between gap-3 border-t border-border/80 pt-3">
          <span className="text-[14px] text-muted-foreground">Published snapshots of the repository</span>
          <Go />
        </div>
      </div>
      {opening && <Opening />}
    </article>
  );
}

const ESSENTIALS = ["River network", "Precipitation", "Air temperature", "Soil water", "Run period"];

/**
 * "Start from scratch" (ADR 0050): a draft with no snapshot behind it, on a WBM version the person
 * chooses. The version is the latest one a draft can start from unless they pick another from the
 * select (shown only when there is a choice); the versions that cannot start one are listed under
 * it with why (legacy, withdrawn, no container image pinned yet). The whole card starts the draft,
 * the select aside.
 */
export function ScratchStartCard({
  options,
  readable,
  opening,
  disabled,
  onStart,
}: {
  options: readonly CodeOption[];
  /** False when the list of code versions could not be read. */
  readable: boolean;
  opening: boolean;
  disabled: boolean;
  onStart: (version: string) => void;
}) {
  const startable = options.filter((o) => o.startable);
  const blocked = options.filter((o) => !o.startable);
  const latest = startable[0]?.version ?? null;
  const [chosen, setChosen] = useState<string | null>(null);
  // A choice that is no longer in the list (it was read again) falls back to the latest.
  const version = startable.some((o) => o.version === chosen) ? chosen : latest;

  let line: ReactNode;
  if (!readable) {
    line = (
      <span role="status">The list of WBM code versions could not be read right now. Reload the page to try again.</span>
    );
  } else if (version === null) {
    line = <span role="status">No WBM version can start a new snapshot yet.</span>;
  } else {
    line = (
      <span>
        Runs on WBM {version}
        {version === latest ? ", the latest" : ""}
      </span>
    );
  }

  return (
    <article className={CARD}>
      <div aria-hidden="true" className={PREVIEW}>
        <div className="absolute top-6 left-1/2 flex w-[300px] max-w-[88%] -translate-x-1/2 flex-col gap-2 rounded-2xl border border-border bg-card px-3.5 py-3 shadow-card">
          <p className="font-mono text-[13px] font-medium tracking-[0.05em] text-muted-foreground uppercase">Essentials</p>
          {ESSENTIALS.map((e) => (
            <div key={e} className="flex items-center gap-2 text-[13px] text-foreground/85">
              <span className="size-3.5 shrink-0 rounded-full border-[1.5px] border-input" />
              {e}
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-3 px-6 pt-6 pb-6 sm:px-7">
        <p className={EYEBROW}>For a new setup</p>
        <h2 className="text-[18px] leading-tight font-bold tracking-[-0.025em] text-foreground">
          <button
            type="button"
            data-start=""
            disabled={disabled || version === null}
            onClick={() => version !== null && onStart(version)}
            className={START_BUTTON}
          >
            Start from scratch
          </button>
        </h2>
        <p className="text-[14px] leading-relaxed text-muted-foreground">
          Nothing is chosen. Pick the river network, the climate and soil data and the period, then add what else the run
          needs.
        </p>
        <ul className="flex flex-wrap gap-1.5">
          {["Essentials filled in order", "Same settings screen", "Preview the .init it writes"].map((t) => (
            <li key={t} className={TAG}>
              {t}
            </li>
          ))}
        </ul>
        {readable && blocked.length > 0 && (
          <details className="relative z-10 text-[14px] text-muted-foreground">
            <summary className="w-fit cursor-pointer font-medium text-foreground">
              {blocked.length === 1 ? "1 WBM version cannot start a snapshot" : `${blocked.length} WBM versions cannot start a snapshot`}
            </summary>
            <ul aria-label="WBM versions that cannot start a snapshot" className="mt-2 space-y-1.5">
              {blocked.map((o) => (
                <li key={o.version}>
                  <span className="font-semibold text-foreground">WBM {o.version}</span>
                  {o.why && <span>: {o.why}</span>}
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border/80 pt-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-[14px] text-muted-foreground">
            {line}
            {readable && startable.length > 1 && version !== null && (
              <select
                aria-label="WBM version"
                value={version}
                disabled={disabled}
                onChange={(e) => setChosen(e.target.value)}
                className="relative z-10 min-h-10 rounded-lg border border-input bg-card px-2.5 text-[14px] font-medium text-foreground sm:min-h-9"
              >
                {startable.map((o) => (
                  <option key={o.version} value={o.version}>
                    WBM {o.version}
                    {o.version === latest ? " (latest)" : ""}
                  </option>
                ))}
              </select>
            )}
          </div>
          <Go dark />
        </div>
      </div>
      {opening && <Opening />}
    </article>
  );
}
