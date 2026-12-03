"use client";

import { createContext, useContext } from "react";

/**
 * A request, made by the page's search or by "Continue" of the essentials, to bring one init key into view (ADR 0056).
 * What is drawn closed (the "More settings in this section" of a section) listens for it with `useRevealRequest` and opens
 * when the key is one of its own; the page then scrolls to the key's element and gives it focus. `tick` makes a second
 * request for the same key count.
 */
export interface RevealRequest {
  path: string;
  tick: number;
}

const RevealContext = createContext<RevealRequest | null>(null);

export const RevealProvider = RevealContext.Provider;

/** The latest request, or null before there was one (and without a provider). */
export function useRevealRequest(): RevealRequest | null {
  return useContext(RevealContext);
}
