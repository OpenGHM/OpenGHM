/**
 * The seven essentials of a draft that starts from a WBM code version (ADR 0050): what WBM cannot start without,
 * in the order they are filled in, each offering only what fits the choices before it. The backend's checklist
 * (`app/wbm_init/required.py`) is the judge: an essential is done when the checks do not list it, and the output
 * variables when the draft has some. The checks must have been asked (`errors` of a ready check); before that every
 * essential would read as done.
 */
import type { CheckFinding } from "@/lib/jobs/types";
import {
  AIR_MAX_PATH,
  AIR_MEAN_PATH,
  AIR_MIN_PATH,
  PRECIP_PATH,
  PERIOD_REQUIRED,
  REQUIRED_INPUT,
  ROOTING_PATH,
  SOIL_PATH,
  missingByPath,
  periodIncomplete,
} from "@/lib/workspace/code-basis";
import { NETWORK_PATH } from "@/lib/workspace/dataset-choices";

export interface Essential {
  id: "region" | "precipitation" | "air-temperature" | "run-period" | "soil-water" | "rooting-depth" | "output-variables";
  /** Lower case, for "Continue: air temperature". A run period that is set but does not fit says it needs fixing. */
  label: string;
  done: boolean;
  /** The id `revealSetting` finds the row by. */
  rowId: string;
}

export interface Essentials {
  items: Essential[];
  left: number;
  /** The first essential that is not done, or null when all are. */
  next: Essential | null;
}

export const ESSENTIAL_COUNT = 7;

/** The air temperature's row: the key the checklist says is missing (the mean, the minimum or the maximum), else the mean. */
function airRowId(missing: Record<string, string>): string {
  return [AIR_MEAN_PATH, AIR_MIN_PATH, AIR_MAX_PATH].find((path) => path in missing) ?? AIR_MEAN_PATH;
}

export function essentials({ errors, variables }: { errors: readonly CheckFinding[]; variables: readonly string[] }): Essentials {
  const missing = missingByPath(errors.filter((e) => e.rule === REQUIRED_INPUT));
  const lacks = (...paths: string[]) => paths.some((path) => path in missing);
  // A period that is set but misaligned or outside the climate data is not missing: the line says it needs fixing.
  const periodSetButWrong = periodIncomplete(errors) && !errors.some((e) => e.rule === PERIOD_REQUIRED);
  const items: Essential[] = [
    { id: "region", label: "region", done: !lacks(NETWORK_PATH), rowId: NETWORK_PATH },
    { id: "precipitation", label: "precipitation", done: !lacks(PRECIP_PATH), rowId: PRECIP_PATH },
    {
      id: "air-temperature",
      label: "air temperature",
      done: !lacks(AIR_MEAN_PATH, AIR_MIN_PATH, AIR_MAX_PATH),
      rowId: airRowId(missing),
    },
    { id: "run-period", label: periodSetButWrong ? "run period (needs fixing)" : "run period", done: !periodIncomplete(errors), rowId: "period" },
    { id: "soil-water", label: "soil water", done: !lacks(SOIL_PATH), rowId: SOIL_PATH },
    { id: "rooting-depth", label: "rooting depth", done: !lacks(ROOTING_PATH), rowId: ROOTING_PATH },
    { id: "output-variables", label: "output variables", done: variables.length > 0, rowId: "variables" },
  ];
  const left = items.filter((item) => !item.done).length;
  return { items, left, next: items.find((item) => !item.done) ?? null };
}
