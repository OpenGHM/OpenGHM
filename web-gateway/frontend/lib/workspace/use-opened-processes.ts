import { useCallback, useState } from "react";

/**
 * The processes the person switched on and has chosen nothing for yet: a process whose keys are not set is on in the
 * draft only while it is in this set (`moduleIsOn`). The settings page keeps it, so that the Processes section and the
 * Model parameters section (a coefficient of a process applies once it is on) read the same one.
 */
export function useOpenedProcesses(): [ReadonlySet<string>, (path: string, on: boolean) => void] {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const set = useCallback(
    (path: string, on: boolean) =>
      setOpened((prev) => {
        if (prev.has(path) === on) return prev;
        const next = new Set(prev);
        if (on) next.add(path);
        else next.delete(path);
        return next;
      }),
    []
  );
  return [opened, set];
}
