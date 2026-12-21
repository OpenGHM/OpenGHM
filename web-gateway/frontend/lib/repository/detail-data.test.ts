import { beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ fetchDatasetById: vi.fn(), fetchModelInputById: vi.fn() }));
vi.mock("@/lib/repository/actions", () => actions);
const nav = vi.hoisted(() => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("next/navigation", () => nav);

import { redirectToOtherKindOrNotFound } from "./detail-data";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("redirectToOtherKindOrNotFound", () => {
  it("sends a model-input id opened as a snapshot to the model input's page, and its files page", async () => {
    actions.fetchModelInputById.mockResolvedValue({ id: "m1" });
    await expect(redirectToOtherKindOrNotFound("snapshot", "m1", "")).rejects.toThrow("REDIRECT /repository/model-inputs/m1");
    await expect(redirectToOtherKindOrNotFound("snapshot", "m1", "/files")).rejects.toThrow(
      "REDIRECT /repository/model-inputs/m1/files"
    );
  });

  it("sends a snapshot id opened as a model input to the snapshot's page", async () => {
    actions.fetchDatasetById.mockResolvedValue({ id: "s1" });
    await expect(redirectToOtherKindOrNotFound("model-input", "s1", "")).rejects.toThrow("REDIRECT /repository/s1");
  });

  it("is a 404 when the id is neither, or the other lookup fails", async () => {
    actions.fetchModelInputById.mockResolvedValue(null);
    await expect(redirectToOtherKindOrNotFound("snapshot", "x", "")).rejects.toThrow("NOT_FOUND");
    actions.fetchDatasetById.mockRejectedValue(new Error("down"));
    await expect(redirectToOtherKindOrNotFound("model-input", "x", "")).rejects.toThrow("NOT_FOUND");
    expect(nav.redirect).not.toHaveBeenCalled();
  });
});
