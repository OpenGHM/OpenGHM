"use client";

import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { FileCode2, Search } from "lucide-react";
import { JobStatusBadge } from "@/components/jobs/job-status-badge";
import { HeroName } from "@/components/workspace/draft-hero-name";
import { HeroDescription } from "@/components/workspace/draft-hero-description";
import { Header } from "@/components/landing/header";
import { HeroBreadcrumb } from "@/components/layout/page-hero";
import { draftBreadcrumb } from "@/components/workspace/page-header";
import { WizardHelpButton } from "@/components/workspace/wizard-help-panel";
import { clampClass } from "@/components/common/clamped-name";
import { cn } from "@/lib/utils";
import type { DraftSource } from "@/lib/jobs/draft-source";

/** The views of the settings page (ADR 0053; the init file, ADR 0056). */
export type DraftTab = "settings" | "changes" | "init";

const TABS: readonly DraftTab[] = ["settings", "changes", "init"];

const TAB_IDS: Record<DraftTab, { tab: string; panel: string }> = {
  settings: { tab: "draft-tab-settings", panel: "draft-panel-settings" },
  changes: { tab: "draft-tab-changes", panel: "draft-panel-changes" },
  init: { tab: "draft-tab-init", panel: "draft-panel-init" },
};

/** The id of the panel a tab shows, for the panel's own `id`. */
export const tabPanelId = (tab: DraftTab) => TAB_IDS[tab].panel;
/** The id of a tab, for the panel's `aria-labelledby`. */
export const tabId = (tab: DraftTab) => TAB_IDS[tab].tab;

/** "Settings", "Changes (2)" and "Init file" on the band's bottom edge: the draft's views, a tab list in the sense of
 *  the ARIA pattern (arrow keys move between the tabs). */
function DraftTabs({ tab, changes, onChange }: { tab: DraftTab; changes: number; onChange: (tab: DraftTab) => void }) {
  const tabs: { id: DraftTab; label: string }[] = [
    { id: "settings", label: "Settings" },
    { id: "changes", label: "Changes" },
    { id: "init", label: "Init file" },
  ];
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const at = TABS.indexOf(tab);
    const next: DraftTab =
      event.key === "Home"
        ? TABS[0]!
        : event.key === "End"
          ? TABS[TABS.length - 1]!
          : TABS[(at + (event.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length]!;
    onChange(next);
    document.getElementById(TAB_IDS[next].tab)?.focus();
  };
  return (
    <div role="tablist" aria-label="Draft views" onKeyDown={onKeyDown} className="mt-1.5 flex gap-1 border-b border-white/12">
      {tabs.map(({ id, label }) => {
        const selected = tab === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            id={TAB_IDS[id].tab}
            aria-selected={selected}
            aria-controls={TAB_IDS[id].panel}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(id)}
            className={cn(
              "-mb-px inline-flex min-h-11 items-center gap-2 border-b-2 px-3.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-hero-eyebrow",
              selected
                ? "border-white font-semibold text-white"
                : "border-transparent text-hero-foreground-muted hover:text-white"
            )}
          >
            {id === "init" && <FileCode2 className="size-4" aria-hidden="true" />}
            {label}
            {id === "changes" && (
              <span
                className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-white/14 px-1.5 text-[12.5px] font-semibold text-white"
              >
                <span className="sr-only">(</span>
                {changes}
                <span className="sr-only">)</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** The key that opens the search with the platform's own name: Cmd on a Mac, Ctrl elsewhere. Read after mounting, so the
 *  server and the first client render agree. */
function useShortcutLabel(): string {
  const [label, setLabel] = useState("⌘K");
  useEffect(() => {
    const mac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a browser fact, known only after mounting
    setLabel(mac ? "⌘K" : "Ctrl K");
  }, []);
  return label;
}

/** "Search settings or init keys" with its shortcut, in the band's buttons. */
function SearchButton({ onClick }: { onClick: () => void }) {
  const shortcut = useShortcutLabel();
  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      aria-keyshortcuts="Control+K Meta+K"
      className="inline-flex min-h-10 items-center gap-2.5 rounded-2xl border border-white/20 bg-transparent px-4 text-[14.5px] font-semibold text-white outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-hero-eyebrow"
    >
      <Search className="size-4" aria-hidden="true" />
      Search settings or init keys
      <kbd className="rounded-md border border-white/25 px-1.5 py-px font-mono text-[12px] text-hero-foreground-muted">
        {shortcut}
      </kbd>
    </button>
  );
}

/** The name as the last crumb: a name of hundreds of characters is cut with an ellipsis, so the trail never runs past the band. */
export const CRUMB_NAME_MAX = 60;
export const crumbName = (name: string): string => (name.length > CRUMB_NAME_MAX ? `${name.slice(0, CRUMB_NAME_MAX).trimEnd()}…` : name);

/**
 * The navy band of the settings page: the breadcrumb, the draft's name, "Not saved" for a draft nobody has
 * saved, what it is based on (the snapshot, linked, and its WBM version) and the buttons (`actions`: Cancel or
 * Delete, Save draft, `banners` above them for what went wrong), with the tabs on its bottom edge. The name is
 * edited here (a pencil beside it, `onRename`) and in the Run panel, which shows the same value; the band follows
 * it as it is typed. `onSearch` opens the page's search (the button says which keys open it too).
 */
export function DraftHero({
  name,
  isNew,
  source,
  wbmVersion,
  banners,
  actions,
  tab,
  changes,
  onTabChange,
  rawName,
  onRename,
  rawDescription,
  onDescriptionChange,
  nameError = null,
  descriptionError = null,
  onSearch,
}: {
  name: string;
  isNew: boolean;
  source: DraftSource;
  /** "23.9.0": the WBM code version the draft runs, when known. */
  wbmVersion: string | null;
  banners?: ReactNode;
  actions: ReactNode;
  tab: DraftTab;
  changes: number;
  onTabChange: (tab: DraftTab) => void;
  /** The name as typed (empty for an unnamed draft); with `onRename` the title can be edited in place. */
  rawName?: string;
  onRename?: (name: string) => void;
  /** The description as typed; with `onDescriptionChange` it is edited in place under the title. */
  rawDescription?: string;
  onDescriptionChange?: (description: string) => void;
  /** What the server said about the name and the description it did not take. */
  nameError?: string | null;
  descriptionError?: string | null;
  /** Open the page's search. */
  onSearch?: () => void;
}) {
  const base =
    source.kind === "code" ? (
      <span className="min-w-0 text-sm">Started from scratch</span>
    ) : source.href !== null && source.href !== undefined ? (
      <Link
        href={source.href}
        title={source.title}
        className={`${clampClass(1)} min-w-0 rounded text-sm underline-offset-2 outline-none transition-colors hover:text-white hover:underline focus-visible:ring-2 focus-visible:ring-hero-eyebrow`}
      >
        Based on {source.title}
      </Link>
    ) : (
      <span title={source.title} className={`${clampClass(1)} min-w-0 text-sm`}>
        {source.title}
      </span>
    );
  return (
    <div className="relative overflow-clip bg-hero text-hero-foreground">
      <div aria-hidden="true" className="hero-dots pointer-events-none absolute inset-0" />
      <div
        aria-hidden="true"
        className="hero-glow pointer-events-none absolute -top-[220px] -right-[160px] size-[620px] rounded-full"
      />
      <Header variant="overlay" />
      <div className="relative mx-auto flex w-full max-w-[1360px] flex-col gap-[18px] px-4 pt-8 sm:px-7">
        <HeroBreadcrumb
          items={
            isNew
              ? [
                  { label: "Snapshot drafts", href: "/workspace" },
                  { label: "New snapshot", href: "/workspace/new" },
                  { label: source.kind === "code" ? "Start from scratch" : "From a published snapshot" },
                ]
              : draftBreadcrumb(crumbName(name))
          }
        />
        {banners}
        <div className="flex flex-col gap-2.5">
          {/* The title has the band's whole width: beside the buttons it was cut at about 25 characters with room to spare. */}
          <h1 className="max-w-[1040px] text-[clamp(26px,2.6vw,34px)] leading-[1.15] font-bold tracking-[-0.03em] text-white">
            {onRename ? <HeroName shown={name} value={rawName ?? ""} onChange={onRename} error={nameError} /> : <span className="block truncate">{name}</span>}
          </h1>
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
            <div className="flex min-w-0 flex-1 basis-[28rem] flex-col gap-2.5">
              {onDescriptionChange && <HeroDescription value={rawDescription ?? ""} onChange={onDescriptionChange} error={descriptionError} />}
              <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-sm text-hero-foreground-muted">
                {!isNew && (
                  <span className="inline-flex shrink-0 rounded-full bg-white">
                    <JobStatusBadge status="DRAFT" />
                  </span>
                )}
                {isNew && (
                  <span className="inline-flex shrink-0 rounded-full border border-dashed border-hero-attention/70 px-2.5 py-1 text-[13px] font-semibold text-hero-attention-text">
                    Not saved
                  </span>
                )}
                {base}
                {wbmVersion && <span className="shrink-0">WBM {wbmVersion}</span>}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onSearch && <SearchButton onClick={onSearch} />}
              <WizardHelpButton always className="min-h-10 rounded-2xl border-white/20 bg-transparent text-[14.5px] text-white hover:bg-white/10 hover:text-white" />
              {actions}
            </div>
          </div>
        </div>
        <DraftTabs tab={tab} changes={changes} onChange={onTabChange} />
      </div>
    </div>
  );
}
