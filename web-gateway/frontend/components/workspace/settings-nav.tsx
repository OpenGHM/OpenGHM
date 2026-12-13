"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SwitchBox } from "@/components/workspace/switch-box";
import { cn } from "@/lib/utils";
import { prefersReducedMotion } from "@/lib/workspace/reveal-setting";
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
  const list = useRef<HTMLOListElement>(null);
  // Below `lg` the row scrolls sideways: a fade on each side that has more says so.
  const [more, setMore] = useState({ start: false, end: false });
  const measure = useCallback(() => {
    const el = list.current;
    if (!el) return;
    const start = el.scrollLeft > 4;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setMore((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [measure, badges]);
  // The section being read stays in view in the row (the row's own scroll only, never the page's).
  useEffect(() => {
    const el = list.current;
    const link = el?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!el || !link || el.scrollWidth <= el.clientWidth) return;
    const target = link.offsetLeft - (el.clientWidth - link.offsetWidth) / 2;
    const left = Math.max(0, target);
    if (typeof el.scrollTo === "function") el.scrollTo({ left, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    else el.scrollLeft = left;
  }, [active]);

  return (
    <div className="min-w-0 space-y-3">
      <nav aria-label="Settings sections" className="relative min-w-0">
        <p className="hidden px-2.5 pb-2 text-[12.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase lg:block">
          Settings
        </p>
        <ol
          ref={list}
          onScroll={measure}
          className="relative flex gap-1 overflow-x-auto pb-1 [scrollbar-width:none] lg:flex-col lg:gap-0.5 lg:overflow-visible lg:pb-0 [&::-webkit-scrollbar]:hidden"
        >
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
                    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    onSelect(step, section.id);
                  }}
                  className={cn(
                    "flex min-h-10 items-center gap-2.5 rounded-[10px] px-2.5 text-[14.5px] outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
                    current
                      ? "bg-card font-semibold text-foreground shadow-[0_1px_2px_rgba(11,42,61,0.08),0_0_0_1px_var(--border)]"
                      : "text-foreground/80 hover:bg-foreground/5 hover:text-foreground"
                  )}
                >
                  <span className="whitespace-nowrap">{section.label}</span>
                  {badge && <NavBadge badge={badge} />}
                </a>
              </li>
            );
          })}
        </ol>
        {more.start && (
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-background to-transparent lg:hidden" />
        )}
        {more.end && (
          <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-background to-transparent lg:hidden" />
        )}
      </nav>
      {advanced && (
        <label className="flex min-h-10 cursor-pointer items-center gap-2.5 px-2.5 text-[14px] font-medium text-foreground">
          <SwitchBox checked={advanced.checked} onChange={advanced.onChange} />
          <span>Show advanced</span>
        </label>
      )}
    </div>
  );
}

/**
 * What a section's link says at its end, as the design draws it: a number of things in plain muted text ("2 on",
 * "1 core"), a warning word where something is left ("2 left", "Fix"), and a small blue dot where the draft changed
 * something ("changed", "set").
 */
function NavBadge({ badge }: { badge: SectionBadge }) {
  const parts = badge.text.split(" · ");
  const dots = parts.filter((part) => /\b(changed|set)$/.test(part));
  const words = parts.filter((part) => !/\b(changed|set)$/.test(part));
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2">
      {words.map((word) => (
        <span
          key={word}
          className={cn(
            "text-[12.5px] font-semibold whitespace-nowrap",
            badge.tone === "attention" ? "text-warning" : "text-muted-foreground"
          )}
        >
          {word}
        </span>
      ))}
      {dots.map((dot) => (
        <span key={dot} role="img" aria-label={dot} title={dot} className="size-[7px] rounded-full bg-primary" />
      ))}
    </span>
  );
}
