"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { helpStepOf, type HelpFacts, type HelpSection, type HelpStep } from "@/lib/workspace/wizard-help";

interface WizardHelp {
  step: HelpStep;
  facts: HelpFacts;
  /** The section whose help is shown, or null for the step's overview. */
  section: HelpSection | null;
  /** Focus moved into a section. The section stays until another one is
   *  focused or hovered, or `showSection` is used, so the panel does not jump
   *  back when focus is on the page background or on the panel itself. */
  focusSection: (section: HelpSection) => void;
  /** The pointer entered a section. Leaving it changes nothing, so the pointer
   *  can cross to the panel, and the section stays like a focused one. */
  hoverSection: (section: HelpSection) => void;
  /** Show a topic chosen from the panel's index: a section, or null for the
   *  step's overview. It stays like a focused section. */
  showSection: (section: HelpSection | null) => void;
}

const WizardHelpContext = createContext<WizardHelp | null>(null);

/** The wizard's help state, or null outside a `WizardHelpProvider` (a step
 *  rendered on its own has no panel to feed). */
export function useWizardHelp(): WizardHelp | null {
  return useContext(WizardHelpContext);
}

/**
 * Which part of the screen the help panel is about. A section is chosen by
 * focus or by the pointer entering it, whichever came last, and stays until
 * another is chosen or `showSection` is used (the panel's index). The state starts over when the
 * step changes. Nothing here moves focus.
 */
export function WizardHelpProvider({
  step,
  facts,
  children,
}: {
  step: HelpStep;
  facts: HelpFacts;
  children: ReactNode;
}) {
  const [section, setSection] = useState<HelpSection | null>(null);
  const [seenStep, setSeenStep] = useState(step);
  if (seenStep !== step) {
    setSeenStep(step);
    setSection(null);
  }

  const focusSection = useCallback((next: HelpSection) => setSection(next), []);
  const hoverSection = useCallback((next: HelpSection) => setSection(next), []);
  const showSection = useCallback((next: HelpSection | null) => setSection(next), []);

  const climatologyAvailable = facts.climatologyAvailable;
  // A section that belongs to another step than the one in view (the page shows them all) wins.
  const shownStep = (section && helpStepOf(section)) || step;
  const value = useMemo<WizardHelp>(
    () => ({
      step: shownStep,
      facts: { climatologyAvailable },
      section,
      focusSection,
      hoverSection,
      showSection,
    }),
    [shownStep, climatologyAvailable, section, focusSection, hoverSection, showSection]
  );

  return <WizardHelpContext.Provider value={value}>{children}</WizardHelpContext.Provider>;
}

/**
 * Props for the element that is a section of a step (`DraftSection`): focus
 * inside it, or the pointer over it, tells the panel to show `section`'s help.
 * Empty when the section has no help or there is no panel. Touch is left out:
 * a tap focuses a control, which is what counts.
 */
export function useSectionHelp(section: HelpSection | undefined) {
  const help = useWizardHelp();
  if (!help || !section) return {};
  return {
    onFocus: () => help.focusSection(section),
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType !== "touch") help.hoverSection(section);
    },
  };
}
