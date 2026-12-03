"use client";

import { createContext, useContext, type ReactNode } from "react";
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

/** The title of a section of the settings page, a size above the cards inside it. */
export const SECTION_TITLE = "text-[18px] font-[650] tracking-[-0.02em] text-foreground outline-none scroll-mt-4";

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
    return (
      <header className="space-y-1 px-1">
        <Heading id={stepHeadingId(step)} tabIndex={-1} className={shared ? STEP_TITLE : SECTION_TITLE}>
          {shared ? STEP_LABELS[step] : (section?.label ?? STEP_LABELS[step])}
        </Heading>
        <p className="text-sm text-muted-foreground">{children}</p>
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
