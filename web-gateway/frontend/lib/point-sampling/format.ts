import type { ActionFailure } from "@/lib/jobs/types";
import type { DisplayStatus } from "@/lib/jobs/display-status";
import { RESOLUTION_LABELS, type OutputInventory, type OutputResolution } from "@/lib/repository/output";
import { endOfStep, startOfStep, type PeriodBounds } from "@/lib/point-sampling/validate";
import type { PointSampling, PointSamplingState, PointStatus } from "@/lib/point-sampling/types";

/** Whether the run page offers point sampling: a finished run whose files are on Anvil, not a preview. */
export function offersPointSampling(status: string | null | undefined, files: string | null | undefined, preview: boolean): boolean {
  if (preview) return false;
  if (status !== "COMPLETED") return false;
  return files !== "purged" && files !== "expired";
}

export const STATE_LABEL: Record<PointSamplingState, string> = {
  sampling: "Sampling",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** The status hue a state wears, from the run page's own set. */
export const STATE_HUE: Record<PointSamplingState, DisplayStatus> = {
  sampling: "RUNNING",
  done: "COMPLETED",
  failed: "FAILED",
  cancelled: "CANCELLED",
};

export function isActive(sampling: Pick<PointSampling, "state">): boolean {
  return sampling.state === "sampling";
}

/** The state in a short phrase; a cancel in flight says so. */
export function stateText(sampling: Pick<PointSampling, "state" | "cancel_requested">): string {
  if (sampling.state === "sampling") return sampling.cancel_requested ? "Cancelling" : STATE_LABEL.sampling;
  return STATE_LABEL[sampling.state];
}

export const POINT_STATUS_TEXT: Record<PointStatus, string> = {
  ok: "On the network",
  outside: "Outside the model domain or river network (no series)",
  no_data: "No data",
};

/** `runoff_d` as its name and resolution: `{ name: "runoff", resolution: "daily" }`; null for another shape. */
export function splitVariable(value: string): { name: string; resolution: OutputResolution } | null {
  const m = /^(.*)_(d|m|y)$/.exec(value);
  if (!m) return null;
  return { name: m[1], resolution: m[2] === "d" ? "daily" : m[2] === "m" ? "monthly" : "yearly" };
}

const SUFFIX: Record<OutputResolution, "d" | "m" | "y"> = { daily: "d", monthly: "m", yearly: "y" };

/** How much of a stamp names the step: a monthly file is stamped mid-month (`2000-01-16`) and a yearly one mid-year. */
const STEP_LENGTH: Record<OutputResolution, number> = { daily: 10, monthly: 7, yearly: 4 };

export interface VariableOption {
  /** What the request carries: `runoff_d`. */
  value: string;
  label: string;
  resolution: OutputResolution;
  units: string | null;
  bounds: PeriodBounds | null;
}

/** One option for each variable at each resolution the run wrote: the long name with units, then the resolution. */
export function variableOptions(inventory: OutputInventory): VariableOption[] {
  const out: VariableOption[] = [];
  for (const variable of inventory.variables) {
    for (const resolution of ["daily", "monthly", "yearly"] as const) {
      const entry = variable.resolutions[resolution];
      if (!entry) continue;
      const axis = inventory.resolutions[resolution];
      // networkTools writes the values as the MT shows them, so in the MT's units for this resolution.
      const shown = entry.display?.units || variable.units;
      const units = shown ? ` (${shown})` : "";
      out.push({
        value: `${variable.name}_${SUFFIX[resolution]}`,
        label: `${variable.longName ?? variable.name}${units}, ${RESOLUTION_LABELS[resolution].toLowerCase()}`,
        resolution,
        units: shown,
        bounds: axis ? { first: startOfStep(axis.first.slice(0, STEP_LENGTH[resolution])), last: endOfStep(axis.last.slice(0, STEP_LENGTH[resolution])) } : null,
      });
    }
  }
  return out;
}

/** The label of a stored sampling's variable: from the inventory when it is known, else the code as it is. */
export function variableLabel(value: string, options: VariableOption[] | null): string {
  const found = options?.find((o) => o.value === value);
  if (found) return found.label;
  const split = splitVariable(value);
  return split ? `${split.name}, ${RESOLUTION_LABELS[split.resolution].toLowerCase()}` : value;
}

export function pointsText(n: number): string {
  return `${n} point${n === 1 ? "" : "s"}`;
}

export function snapText(km: number): string {
  return km === 0 ? "No snapping" : `Snap distance ${km} km`;
}

export function periodText(sampling: Pick<PointSampling, "start_date" | "end_date">): string {
  return sampling.start_date === sampling.end_date ? sampling.start_date : `${sampling.start_date} to ${sampling.end_date}`;
}

export function whenText(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export function secondsText(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds)) return null;
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`;
  return `${Math.round(seconds / 60)} min`;
}

export function kmText(km: number | null): string {
  if (km === null) return "";
  return km === 0 ? "0 km" : km < 10 ? `${Number(km.toFixed(2))} km` : `${Number(km.toFixed(1))} km`;
}

/** The files of a sampling on the run's disk, named for the person. */
export const FOLDER_OF = (id: string) => `tools/point_sampling/${id}/`;

const WORDS: Record<string, string> = {
  not_finished: "Point sampling works on a simulation that has finished. This one has not.",
  files_gone: "This simulation's output is no longer on Anvil, so it cannot be sampled.",
  point_sampling_active: "This point sampling is still going. Cancel it before deleting it.",
  point_sampling_not_active: "This point sampling is no longer going, so there is nothing to cancel.",
  point_sampling_starting: "The point sampling is still being sent to Anvil. Try again in a moment.",
  not_done: "This point sampling has no result: it is still going or did not finish.",
  result_missing: "The sampling's file is not on Anvil any more (it was removed or never written).",
  anvil_unreachable: "Anvil could not be reached. Try again in a few minutes.",
  anvil_not_configured: "This gateway is not set up to run anything on Anvil yet.",
  point_sampling_not_found: "This point sampling no longer exists.",
};

/**
 * A refusal in words. Limits carry their numbers in the backend's message (`You already have 2 point
 * samplings going. Wait for one to finish.`), so that message is shown; the codes with fixed meanings
 * have their own sentence, and anything else shows the backend's message or a plain fallback.
 */
export function describePointSamplingFailure(failure: ActionFailure, doing = "do this"): string {
  if (failure.reason === "session_expired") return "Your session has expired. Sign in again.";
  if (failure.reason === "not_found") return "This simulation no longer exists, or it is not yours.";
  const code = failure.code;
  if (code === "result_too_large") {
    return "This result is too large to show here. Download series.csv instead.";
  }
  if (code === "result_unreadable") {
    return `The result could not be read${failure.message ? `: ${failure.message}` : ""}. Download series.csv instead.`;
  }
  if (code === "point_sampling_limit" || code === "point_sampling_per_run_limit") return failure.message;
  if (code && WORDS[code]) return WORDS[code];
  if (failure.status === 422) return `Some of what you entered was refused: ${failure.message}`;
  return failure.message && failure.message !== "Request failed." ? failure.message : `Could not ${doing}. Try again in a moment.`;
}
