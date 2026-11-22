import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const { fetchModelInputById, fetchDatasetById } = vi.hoisted(() => ({
  fetchModelInputById: vi.fn(),
  fetchDatasetById: vi.fn(),
}));
vi.mock("@/lib/repository/actions", () => ({ fetchModelInputById, fetchDatasetById }));

import { ModelInputChanges } from "@/components/workspace/model-input-changes";
import { CLIMATE_A, CLIMATE_B, SOIL_S, fakeDataset } from "@/lib/workspace/fixtures";

const named = (input: { id: string; name: string; category: string }) => ({ id: input.id, about: { name: input.name }, category: input.category });
const catalogue = [CLIMATE_A, CLIMATE_B, SOIL_S];

afterEach(() => {
  cleanup();
  fetchModelInputById.mockReset();
  fetchDatasetById.mockReset();
});

describe("ModelInputChanges", () => {
  it("draws nothing for the snapshot's own list", () => {
    fetchModelInputById.mockImplementation(async (id: string) => named(catalogue.find((i) => i.id === id)!));
    const { container } = render(<ModelInputChanges ids={[CLIMATE_A.id, SOIL_S.id]} base={[CLIMATE_A.id, SOIL_S.id]} />);
    expect(container.innerHTML).toBe("");
    const none = render(<ModelInputChanges ids={null} base={[CLIMATE_A.id]} />);
    expect(none.container.innerHTML).toBe("");
  });

  it("names the inputs the draft added and the one it replaces, and the spool", async () => {
    fetchModelInputById.mockImplementation(async (id: string) => named(catalogue.find((i) => i.id === id)!));
    render(<ModelInputChanges ids={[CLIMATE_B.id, SOIL_S.id]} base={[CLIMATE_A.id, SOIL_S.id]} />);
    await waitFor(() => expect(screen.getByText(/replaces Climate A/)).toBeTruthy());
    expect(screen.getByText(/Climate B/)).toBeTruthy();
    expect(screen.getByText(/builds its own spool, so it takes longer/)).toBeTruthy();
  });

  it("marks an added input, and reads the snapshot's own list when the caller has none", async () => {
    fetchModelInputById.mockImplementation(async (id: string) => named(catalogue.find((i) => i.id === id)!));
    fetchDatasetById.mockResolvedValue(fakeDataset({ uses: { ...fakeDataset().uses, modelInputs: [{ id: CLIMATE_A.id }] } }));
    render(<ModelInputChanges ids={[CLIMATE_A.id, SOIL_S.id]} datasetId="snap" />);
    await waitFor(() => expect(screen.getByText(/added by this draft/)).toBeTruthy());
    expect(fetchDatasetById).toHaveBeenCalledWith("snap");
  });
});
