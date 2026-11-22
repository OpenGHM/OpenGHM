"use client";

import { useEffect, useState } from "react";
import { fetchModelInputs } from "@/lib/repository/actions";
import type { InputInfo } from "@/lib/workspace/dataset-choices";

/** The catalogue does not change while a draft is edited: one read for the page's life. */
let kept: InputInfo[] | null = null;

/** For tests. */
export function forgetInputCatalogue(): void {
  kept = null;
}

/**
 * Every published model input, by name and category: what "Use <other input> for <category>" is
 * offered from, and what names the inputs of a stored list. The list is empty while looking and
 * when the call failed (nothing is then offered).
 */
export function useInputCatalogue(enabled: boolean): InputInfo[] {
  const [found, setFound] = useState<InputInfo[]>(kept ?? []);
  useEffect(() => {
    if (!enabled || kept !== null) return;
    let live = true;
    try {
      fetchModelInputs({ searchQuery: "", sortBy: "relevance", page: 1 }, 100)
        .then(({ items }) => {
          const infos = items.map((m) => ({ id: m.id, name: m.about.name, category: m.category }));
          kept = infos;
          if (live) setFound(infos);
        })
        .catch(() => {});
    } catch {
      // nothing to offer a swap from
    }
    return () => {
      live = false;
    };
  }, [enabled]);
  return found;
}
