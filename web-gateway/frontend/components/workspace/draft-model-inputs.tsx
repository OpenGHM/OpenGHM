"use client";

import { createContext, useContext } from "react";

/**
 * The draft's own list of model inputs (ADR 0046), for what is read from them while the draft is edited: the original
 * of a dataset the Edit dataset panel copies is looked up in this list, so a draft from a WBM code version (which links no
 * input of its own) or a dataset chosen from an input the draft added is found. `null` is the snapshot's own list.
 * The settings page provides it; without a provider (a section rendered on its own) it is `null`.
 */
const DraftModelInputsContext = createContext<readonly string[] | null>(null);

export const DraftModelInputsProvider = DraftModelInputsContext.Provider;

export function useDraftModelInputs(): readonly string[] | null {
  return useContext(DraftModelInputsContext);
}
