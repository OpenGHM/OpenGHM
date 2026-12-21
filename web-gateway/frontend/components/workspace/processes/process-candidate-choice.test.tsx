import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@/lib/repository/actions", () => ({ fetchDatasetCoverage: vi.fn() }));

import { CandidateChoice } from "@/components/workspace/processes/process-candidate-choice";
import { fetchDatasetCoverage } from "@/lib/repository/actions";
import { CLIMATE_A, fakeChoice, fakeParamField } from "@/lib/workspace/fixtures";
import { forgetDatasetCoverage } from "@/lib/workspace/use-dataset-coverage";

const NETWORK = { model_input_id: "c".repeat(64), value: "/wbm/data/network/05min_flwdir.tif" };
const AREA_1KM = "/wbm/data_init/glaciers/area_1km.init";
const AREA_6MIN = "/wbm/data_init/glaciers/area_6min.init";
const MELT = "/wbm/data_init/glaciers/melt_6min.init";
const TITLE = { name: "Global Glacier Area Fraction, RGI-6, 1 km resolution" };
const field = fakeParamField("Glaciers.glArea", {
  type: "dataset",
  candidates: [fakeChoice(AREA_1KM, CLIMATE_A, "Glacier area", TITLE), fakeChoice(AREA_6MIN, CLIMATE_A, "Glacier area", TITLE)],
});
const peers = [{ label: "Glacier melt discharge", ref: { model_input_id: CLIMATE_A.id, value: MELT } }];

beforeEach(() => {
  forgetDatasetCoverage();
  const cells: Record<string, { x: number; y: number }> = { [AREA_1KM]: { x: 1 / 120, y: 1 / 120 }, [AREA_6MIN]: { x: 0.1, y: 0.1 }, [MELT]: { x: 0.1, y: 0.1 } };
  vi.mocked(fetchDatasetCoverage).mockImplementation(async (_n, datasets) => ({
    ok: true,
    data: { network_known: true, datasets: datasets.map((d) => ({ ...d, state: "unknown" as const, share: null, cell: cells[d.value] ?? null })) },
  }));
});
afterEach(() => {
  cleanup();
  vi.mocked(fetchDatasetCoverage).mockReset();
});

describe("CandidateChoice: grids of the datasets", () => {
  it("tells two datasets of one title apart, closed and open: the file, the grid, and the one on another grid", async () => {
    render(<CandidateChoice field={field} label="Glacier area fraction" value={AREA_1KM} onChange={vi.fn()} grid={{ network: NETWORK, peers }} />);
    // closed: the chosen one says its file, its grid and that it is not the melt dataset's grid
    await waitFor(() => expect(screen.getByText("30 arc-sec")).toBeTruthy());
    const summary = document.querySelector("[data-candidate-summary]") as HTMLElement;
    expect(within(summary).getByText("area_1km.init")).toBeTruthy();
    expect(within(summary).getByText("Different grid from the glacier melt discharge (6 arc-min)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Change dataset for/ }));
    const cards = screen.getAllByRole("radio").map((r) => r.closest("label")!);
    await waitFor(() => expect(within(cards[1]).getByText("6 arc-min")).toBeTruthy());
    expect(within(cards[0]).getByText(/Different grid from/)).toBeTruthy();
    expect(within(cards[1]).queryByText(/Different grid from/)).toBeNull();
    expect(screen.getAllByRole("radio").every((r) => !(r as HTMLInputElement).disabled)).toBe(true);
  });

  it("shows no grid and asks nothing without a grid context", async () => {
    render(<CandidateChoice field={field} label="Glacier area fraction" value={AREA_1KM} onChange={vi.fn()} />);
    await Promise.resolve();
    expect(fetchDatasetCoverage).not.toHaveBeenCalled();
    expect(screen.queryByText("30 arc-sec")).toBeNull();
  });
});

describe("CandidateChoice: a constant", () => {
  it("says under the box what is wrong with a constant out of the field's bounds", () => {
    const depth = fakeParamField("rootingDepth", { type: "dataset", edit_as: "number", min: 0, max: 100000, unit: "mm", candidates: [] });
    render(<CandidateChoice field={depth} label="Rooting depth" value="-5" onChange={vi.fn()} />);
    const open = screen.queryByRole("button", { name: /dataset for/ });
    if (open) fireEvent.click(open);
    expect(screen.getByText("Must be between 0 and 100000.")).toBeTruthy();
  });
});
