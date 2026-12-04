"use client";

import type { ReactNode } from "react";
import { SectionHead, sectionHeadingId } from "@/components/workspace/draft-step-heading";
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
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <SectionHead section={section} title={label} headingProps={{ id: sectionHeadingId(section), tabIndex: -1 }}>
          {children}
        </SectionHead>
      </div>
      {action && <div className="shrink-0 self-center">{action}</div>}
    </div>
  );
}
