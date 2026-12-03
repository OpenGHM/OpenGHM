"use client";

import { SwitchBox } from "@/components/workspace/switch-box";
import { cn } from "@/lib/utils";
import type { SectionBadge } from "@/lib/workspace/section-badges";
import {
  SETTINGS_SECTIONS,
  type Anchor,
  type SectionId,
} from "@/lib/workspace/draft-wizard";

/**
 * The list of the settings page's sections (ADR 0053): a column on the left from `lg`, sticky while the page
 * is read, and a row that scrolls sideways above it on a narrow screen. The section being read is marked
 * (`aria-current="location"`), and each link can carry a small badge: "N left", "N on", "1 core"
 * (`sectionBadges`). A link is a real link to the section's `?step=` address; a plain click is handed to
 * `onSelect`, which scrolls there without a page load, and anything else (middle click, a new tab)
 * follows the address. Below the list, `advanced` is the page's one "Show advanced" switch (ADR 0056), when the page has it.
 */
export function SettingsNav({
  active,
  badges,
  hrefFor,
  onSelect,
  advanced,
}: {
  active: SectionId;
  badges: Partial<Record<SectionId, SectionBadge>>;
  /** The address of a step of this draft. */
  hrefFor: (step: Anchor) => string;
  onSelect: (step: Anchor, section: SectionId) => void;
  /** The page's "Show advanced" switch: the advanced parameters of every section, shown or hidden together. */
  advanced?: { checked: boolean; onChange: (on: boolean) => void };
}) {
  return (
    <div className="min-w-0 space-y-3">
      <nav aria-label="Settings sections" className="min-w-0">
        <ol className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
          {SETTINGS_SECTIONS.map((section) => {
            const step = section.anchor;
            const badge = badges[section.id];
            const current = section.id === active;
            return (
              <li key={section.id} className="shrink-0 lg:shrink">
                <a
                  href={hrefFor(step)}
                  aria-current={current ? "location" : undefined}
                  onClick={(event) => {
                    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    onSelect(step, section.id);
                  }}
                  className={cn(
                    "flex min-h-10 items-center justify-between gap-2 rounded-[10px] px-3 text-sm outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:min-h-9",
                    current
                      ? "bg-card font-semibold text-foreground shadow-card ring-1 ring-primary/25"
                      : "text-muted-foreground hover:bg-card/70 hover:text-foreground"
                  )}
                >
                  <span className="whitespace-nowrap">{section.label}</span>
                  {badge && (
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold",
                        badge.tone === "attention" ? "bg-warning/15 text-warning" : "bg-muted text-muted-foreground"
                      )}
                    >
                      {badge.text}
                    </span>
                  )}
                </a>
              </li>
            );
          })}
        </ol>
      </nav>
      {advanced && (
        <label className="flex min-h-10 cursor-pointer items-center gap-2.5 px-3 text-[13px] font-medium text-foreground">
          <SwitchBox checked={advanced.checked} onChange={advanced.onChange} />
          <span>Show advanced</span>
        </label>
      )}
    </div>
  );
}
