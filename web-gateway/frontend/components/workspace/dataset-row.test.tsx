import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn(), fetchDatasetCoverage: vi.fn() }));

import { DatasetRowItem } from "@/components/workspace/dataset-row";
import { fetchDatasetCoverage } from "@/lib/repository/actions";
import { datasetRows } from "@/lib/workspace/dataset-choices";
import { CLIMATE_A, fakeChoiceTree } from "@/lib/workspace/fixtures";
import { forgetDatasetCoverage } from "@/lib/workspace/use-dataset-coverage";

beforeEach(() => forgetDatasetCoverage());
afterEach(() => {
  cleanup();
  vi.mocked(fetchDatasetCoverage).mockReset();
});

const NETWORK = { model_input_id: "c".repeat(64), value: "/wbm/data/network/05min_flwdir.tif" };

function rowOf(path: string) {
  const row = datasetRows(fakeChoiceTree(), null, [CLIMATE_A.id]).find((r) => r.field.path === path);
  if (!row) throw new Error(`no row ${path}`);
  return row;
}

describe("DatasetRowItem against the draft's river network", () => {
  it("says a chosen dataset covers a smaller area than the network", async () => {
    vi.mocked(fetchDatasetCoverage).mockImplementation(async (_n, datasets) => ({
      ok: true,
      data: { network_known: true, datasets: datasets.map((d) => ({ ...d, state: "smaller" as const, share: null })) },
    }));
    render(<ul><DatasetRowItem row={rowOf("MT_Precip.Primary")} network={NETWORK} onChange={vi.fn()} onReset={vi.fn()} /></ul>);
    await waitFor(() => expect(screen.getByText("Covers a smaller area than this network")).toBeTruthy());
  });

  it("asks nothing without a network", async () => {
    render(<ul><DatasetRowItem row={rowOf("MT_Precip.Primary")} onChange={vi.fn()} onReset={vi.fn()} /></ul>);
    await Promise.resolve();
    expect(fetchDatasetCoverage).not.toHaveBeenCalled();
  });
});
