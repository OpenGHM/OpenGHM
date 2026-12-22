"use client";

import { createContext, useContext } from "react";
import type { CheckFinding } from "@/lib/jobs/types";

/**
 * What the checks warn about, by the init key paths each finding is about (`rule` warnings, not notes): a row that
 * stands for one of those keys says it under its value, in the warning colour. A warning is not a refusal: the draft
 * still runs. The settings page provides it from the checks; without a provider (a section rendered on its own) there
 * is none.
 */
const RowNotesContext = createContext<Readonly<Record<string, readonly string[]>>>({});

export const RowNotesProvider = RowNotesContext.Provider;

/** The warnings of `findings` by path, each message once. */
export function warningsByPath(findings: readonly CheckFinding[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const f of findings) {
    if (f.level !== "warn") continue;
    for (const path of f.paths) {
      const list = (out[path] ??= []);
      if (!list.includes(f.message)) list.push(f.message);
    }
  }
  return out;
}

/** The warnings of the checks about `path`, joined, or null. */
export function useRowWarning(path: string): string | null {
  const notes = useContext(RowNotesContext)[path];
  return notes && notes.length > 0 ? notes.join(" ") : null;
}
