/**
 * What a draft starts from (ADR 0050): a published snapshot, or a WBM code version and nothing
 * else. The backend always sends `basis`; a document or fixture that predates it is a snapshot
 * basis on its `dataset_id`. No React here.
 *
 * The wizard's hooks and the actions behind them (the parameter tree, the checks, a dataset's
 * descriptor) were written for one snapshot id. They take a *basis ref* in its place: a snapshot's
 * own id, or `code:<name>:<version>` for a code basis. A snapshot id is 64 hex digits, so the two
 * cannot be taken for each other, and `repositoryBase` is the one place that says which route a
 * ref reads.
 */
import type { Job, JobBasis } from "@/lib/jobs/types";

export type { JobBasis } from "@/lib/jobs/types";
export type CodeBasis = Extract<JobBasis, { kind: "code" }>;

const CODE_PREFIX = "code:";

/** The basis of a job: its own, else a snapshot basis on its `dataset_id`. */
export function basisOf(job: Pick<Job, "basis" | "dataset_id">): JobBasis {
  return job.basis ?? { kind: "snapshot", id: job.dataset_id ?? "" };
}

export const isCodeBasis = (basis: JobBasis): basis is CodeBasis => basis.kind === "code";

/** The ref of a basis: what stands where a snapshot id was taken. */
export function basisRef(basis: JobBasis): string {
  return basis.kind === "snapshot" ? basis.id : `${CODE_PREFIX}${basis.name}:${basis.version}`;
}

/** The basis a ref names. */
export function parseBasisRef(ref: string): JobBasis {
  if (!ref.startsWith(CODE_PREFIX)) return { kind: "snapshot", id: ref };
  const rest = ref.slice(CODE_PREFIX.length);
  const cut = rest.indexOf(":");
  return { kind: "code", name: rest.slice(0, cut), version: rest.slice(cut + 1) };
}

export const isCodeRef = (ref: string): boolean => ref.startsWith(CODE_PREFIX);

/** The route a basis's reads share, under `/api/v1/repository`: `/datasets/<id>` for a snapshot, the
 *  sibling `/wbm-code/<version>` for a code version. `model-parameters`, `dataset-init` and `checks`
 *  follow it. */
export function repositoryBase(ref: string): string {
  const basis = parseBasisRef(ref);
  return basis.kind === "snapshot"
    ? `/api/v1/repository/datasets/${encodeURIComponent(basis.id)}`
    : `/api/v1/repository/wbm-code/${encodeURIComponent(basis.version)}`;
}

/** What a code basis is called where a snapshot's title would be: "WBM 23.9.0 · New snapshot".
 *  `codeTitle` is the job's `dataset_title` (the backend's "WBM 23.9.0"). */
export function codeBasisTitle(codeTitle: string): string {
  return `${codeTitle} · New snapshot`;
}

/** The title of what a job started from, as a list or a page shows it: the snapshot's title, or
 *  "WBM 23.9.0 · New snapshot" for a code basis. */
export function basisTitleOf(job: Pick<Job, "basis" | "dataset_id" | "dataset_title">): string {
  return isCodeBasis(basisOf(job)) ? codeBasisTitle(job.dataset_title) : job.dataset_title;
}
