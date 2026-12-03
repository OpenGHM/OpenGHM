"use client";

import { createContext, useContext } from "react";

/**
 * Whether the settings page shows the advanced parameters (ADR 0056): one switch for the whole page, in the list of
 * sections, instead of one in every section's toolbar. A section reads it with `useShowAdvanced`; the page provides it.
 * Without a provider (a section rendered on its own) it is off and cannot be changed.
 */
interface AdvancedState {
  showAdvanced: boolean;
  setShowAdvanced: (on: boolean) => void;
}

const AdvancedContext = createContext<AdvancedState>({ showAdvanced: false, setShowAdvanced: () => {} });

export const ShowAdvancedProvider = AdvancedContext.Provider;

export function useShowAdvanced(): AdvancedState {
  return useContext(AdvancedContext);
}
