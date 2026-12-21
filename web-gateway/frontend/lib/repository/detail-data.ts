import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { fetchDatasetById, fetchModelInputById } from "@/lib/repository/actions";

/**
 * The reads a detail page and its `generateMetadata` share. `cache` keeps one
 * request's answer, so the page and its title ask the backend once, not twice
 * (the actions themselves are `"use server"` functions and cannot be wrapped
 * where they are defined).
 */
export const getDataset = cache(fetchDatasetById);
export const getModelInput = cache(fetchModelInputById);

/**
 * An id that is no snapshot may be a model input, and the other way round: the
 * two pages share the id shape and a pasted link can name the wrong one. If the
 * id exists as the other kind, go to that kind's page (`suffix` is `""` for the
 * page itself or `"/files"`); otherwise it is a 404. Never returns.
 */
export async function redirectToOtherKindOrNotFound(
  missing: "snapshot" | "model-input",
  id: string,
  suffix: "" | "/files"
): Promise<never> {
  const found = await (missing === "snapshot" ? getModelInput(id) : getDataset(id)).catch(() => null);
  if (found) {
    const base = missing === "snapshot" ? "/repository/model-inputs" : "/repository";
    redirect(`${base}/${encodeURIComponent(id)}${suffix}`);
  }
  notFound();
}
