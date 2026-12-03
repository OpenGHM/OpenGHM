"use client";

import type { ReactNode } from "react";
import { SECTION_TITLE, sectionHeadingId } from "@/components/workspace/draft-step-heading";
import { SETTINGS_SECTIONS, type SectionId } from "@/lib/workspace/draft-wizard";

/**
 * The title and the line under it of a section of the settings page that is no group of the tree (Processes, Model
 * parameters): the section's `h2`, focusable (`tabIndex` -1) so that a link to the section can send focus here.
 * `action` sits at the end of the heading line.
 */
export function SectionHeader({
  section,
  action,
  children,
}: {
  section: SectionId;
  action?: ReactNode;
  children: ReactNode;
}) {
  const label = SETTINGS_SECTIONS.find((s) => s.id === section)?.label ?? "";
  return (
    <header className="flex items-start justify-between gap-3 px-1">
      <div className="min-w-0 space-y-1">
        <h2 id={sectionHeadingId(section)} tabIndex={-1} className={SECTION_TITLE}>
          {label}
        </h2>
        <p className="text-sm text-muted-foreground">{children}</p>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </header>
  );
}
