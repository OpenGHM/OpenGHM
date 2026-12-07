"use client";

import { createContext, useContext, type ReactNode } from "react";
import { CalendarRange, Cpu, CloudRain, FileOutput, Globe, SlidersHorizontal, Sprout, ToggleRight, type LucideIcon } from "lucide-react";
import { WizardHelpButton } from "@/components/workspace/wizard-help-panel";
import {
  SETTINGS_SECTIONS,
  STEP_LABELS,
  sectionOfStep,
  type DraftStep,
  type SectionId,
} from "@/lib/workspace/draft-wizard";

/** The id of a step's heading, which the page moves focus to when it is asked for a step. */
export const stepHeadingId = (step: DraftStep) => `draft-step-${step}-heading`;

/** The id of the heading of a section of the settings page that has no step of its own to name it. */
export const sectionHeadingId = (id: SectionId) => `draft-section-${id}-heading`;

/** The title of a step: 19 px, the same as the title of a card in the step. */
export const STEP_TITLE = "text-[18px] font-[650] tracking-[-0.02em] text-foreground outline-none scroll-mt-4";

/** The title of a section of the settings page, a size above the cards inside it (17 px, as in the design). */
export const SECTION_TITLE = "text-[17px] font-[650] tracking-[-0.015em] text-foreground outline-none scroll-mt-4";

/** The picture in the tile before a section's title. */
const SECTION_ICON: Record<SectionId, LucideIcon> = {
  where: Globe,
  climate: CloudRain,
  when: CalendarRange,
  land: Sprout,
  processes: ToggleRight,
  parameters: SlidersHorizontal,
  outputs: FileOutput,
  compute: Cpu,
};

/**
 * The head of a section of the settings page: a 34 px tile with the section's picture, its title (an `h2`, or the
 * `as` the caller needs) and one line saying what it is for. `headingProps` goes on the heading (its `id`, and
 * `tabIndex={-1}` so that the page can send focus here).
 */
export function SectionHead({
  section,
  title,
  as: Heading = "h2",
  headingProps,
  children,
}: {
  section: SectionId;
  title: ReactNode;
  as?: "h2" | "h3";
  headingProps?: { id?: string; tabIndex?: number };
  children?: ReactNode;
}) {
  const Icon = SECTION_ICON[section];
  return (
    <header className="flex items-center gap-3">
      <span
        aria-hidden="true"
        className="grid size-[34px] shrink-0 place-items-center rounded-[10px] border border-border bg-card text-primary"
      >
        <Icon className="size-[17px]" />
      </span>
      <div className="min-w-0 flex-1">
        <Heading {...headingProps} className={SECTION_TITLE}>
          {title}
        </Heading>
        {children && <p className="mt-px text-[14px] text-muted-foreground">{children}</p>}
      </div>
    </header>
  );
}

/** True inside the settings page (ADR 0053), where a step is a section of one page and not a screen. */
const OnSettingsPage = createContext(false);
export const SettingsPageProvider = OnSettingsPage.Provider;

/**
 * The white card a screen opens with, the one that overlaps the navy band: its
 * title (`children`'s first part) and the line under it. The Start screen uses it.
 */
export function StepHeaderCard({ children }: { children: ReactNode }) {
  return <header className="space-y-1.5 rounded-card bg-card px-5 py-5 shadow-raised sm:px-[30px]">{children}</header>;
}

/**
 * A step's title and one line saying what it is for. The heading is focusable (`tabIndex={-1}`) so
 * that the page can send focus here when it is asked for the step, and a screen reader starts there.
 *
 * On the settings page a step is a section of the page: a step that is a section of its own is
 * titled by the section (`SETTINGS_SECTIONS`) with an `h2`, and a step that shares its section with
 * another (the two process groups under Processes, whose `h2` the page draws) is an `h3` titled by
 * its group. Elsewhere the title sits in `StepHeaderCard`, with the Help button below `xl`, and
 * `quiet` leaves the card out for a screen that opens with a card of its own.
 */
export function DraftStepHeading({
  step,
  quiet = false,
  children,
}: {
  step: DraftStep;
  quiet?: boolean;
  children: ReactNode;
}) {
  const onPage = useContext(OnSettingsPage);
  if (onPage) {
    const section = SETTINGS_SECTIONS.find((s) => s.id === sectionOfStep(step));
    const shared = (section?.steps.length ?? 1) > 1;
    const Heading = shared ? "h3" : "h2";
    if (!shared && section) {
      return (
        <SectionHead section={section.id} title={section.label} headingProps={{ id: stepHeadingId(step), tabIndex: -1 }}>
          {children}
        </SectionHead>
      );
    }
    return (
      <header className="space-y-1 px-1">
        <Heading id={stepHeadingId(step)} tabIndex={-1} className={STEP_TITLE}>
          {STEP_LABELS[step]}
        </Heading>
        <p className="text-[14px] text-muted-foreground">{children}</p>
      </header>
    );
  }
  if (quiet) {
    return (
      <div className="sr-only">
        <h2 id={stepHeadingId(step)} tabIndex={-1} className={STEP_TITLE}>
          {STEP_LABELS[step]}
        </h2>
        <p>{children}</p>
      </div>
    );
  }
  return (
    <StepHeaderCard>
      <div className="flex items-center justify-between gap-3">
        <h2 id={stepHeadingId(step)} tabIndex={-1} className={STEP_TITLE}>
          {STEP_LABELS[step]}
        </h2>
        <WizardHelpButton />
      </div>
      <p className="text-sm text-muted-foreground">{children}</p>
    </StepHeaderCard>
  );
}
