import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { pathWithQuery } from "@/lib/auth-redirect";
import { canonicalId } from "@/lib/workspace/route-param";
import { fetchDatasetById, fetchModelInputById } from "@/lib/repository/actions";

/**
 * The reads a detail page and its `generateMetadata` share. `cache` keeps one
 * request's answer, so the page and its title ask the backend once, not twice
 * (the actions themselves are `"use server"` functions and cannot be wrapped
 * where they are defined).
 */
export const getDataset = cache(fetchDatasetById);
export const getModelInput = cache(fetchModelInputById);

type Query = Record<string, string | string[] | undefined>;

/**
 * A snapshot's id is a SHA-256 digest in lower case, and `3D8B…` names the same one as `3d8b…`:
 * a page opened under another case goes to the lower-case address, query kept. Returns when the
 * id is already canonical.
 */
export function redirectToCanonicalId(kind: "snapshot" | "model-input", id: string, suffix: "" | "/files", query: Query = {}): void {
  const canonical = canonicalId(id);
  if (canonical === id) return;
  const base = kind === "snapshot" ? "/repository" : "/repository/model-inputs";
  redirect(pathWithQuery(`${base}/${encodeURIComponent(canonical)}${suffix}`, query));
}

/**
 * An id that is no snapshot may be a model input, and the other way round: the
 * two pages share the id shape and a pasted link can name the wrong one. If the
 * id exists as the other kind, go to that kind's page (`suffix` is `""` for the
 * page itself or `"/files"`); otherwise it is a 404. Never returns.
 */
export async function redirectToOtherKindOrNotFound(
  missing: "snapshot" | "model-input",
  id: string,
  suffix: "" | "/files",
  query: Query = {}
): Promise<never> {
  const found = await (missing === "snapshot" ? getModelInput(id) : getDataset(id)).catch(() => null);
  if (found) {
    const base = missing === "snapshot" ? "/repository/model-inputs" : "/repository";
    redirect(pathWithQuery(`${base}/${encodeURIComponent(id)}${suffix}`, query));
  }
  notFound();
}
