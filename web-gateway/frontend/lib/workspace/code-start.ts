/**
 * The WBM code versions Start from offers a new snapshot (ADR 0050 section 4), from
 * `GET /api/v1/wbm-code`: the ones a draft can start from (`startable`: current, with a container
 * image pinned by digest) are chosen, the others are listed with why they are not. No React here.
 */
import type { WbmCodeResponse, WbmCodeVersion } from "@/lib/repository/types";

export interface CodeOption {
  version: string;
  startable: boolean;
  /** Why it cannot be chosen; null when it can. */
  why: string | null;
}

/** The reason a version cannot be the basis of a draft, in the backend's own terms
 *  (`require_startable`); null when it can. */
function whyNot(version: WbmCodeVersion, startable: readonly string[] | undefined): string | null {
  if (version.status === "withdrawn") {
    return `Withdrawn${version.reason ? `: ${version.reason}` : " as known to be bad"}. Nothing is run on it.`;
  }
  if (version.status === "legacy") return "Legacy: existing snapshots keep working, no new snapshot starts from it.";
  if (!version.container) return "No container image is pinned for it yet. An administrator has to pin one first.";
  // The list says startable and this entry does not agree only for a backend that predates the field.
  return startable && !startable.includes(version.version) ? "Not available to start from." : null;
}

/** Every version of the manifest as an option, newest published first. Empty when the list could
 *  not be read (`readable` false) or there is none. */
export function codeOptions(code: WbmCodeResponse | null): CodeOption[] {
  if (!code || !code.readable) return [];
  return [...code.versions]
    .sort((a, b) => b.published.localeCompare(a.published) || b.version.localeCompare(a.version, undefined, { numeric: true }))
    .map((v) => {
      const why = whyNot(v, code.startable);
      return { version: v.version, startable: why === null, why };
    });
}
