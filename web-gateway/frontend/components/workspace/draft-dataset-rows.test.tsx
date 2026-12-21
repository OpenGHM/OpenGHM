import { afterEach, describe, expect, it, vi } from "vitest";
import { choose as pick } from "@/lib/workspace/radio-test-helpers";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComputeEstimate, JobParameters } from "@/lib/jobs/types";

import { DraftRegionStep } from "@/components/workspace/draft-region-step";
import { DraftTreeStep } from "@/components/workspace/draft-tree-step";
import type { DraftContext } from "@/lib/workspace/draft-state";
import {
  AWC_S,
  BASIN_GLOBAL,
  CLIMATE_A,
  CLIMATE_B,
  CROPS_C,
  CROP_CSV_OTHER,
  MASKS_M,
  NETWORKS_N,
  NET_GLOBAL,
  NET_MERRIMACK,
  PRECIP_A_WIDE,
  PRECIP_B,
  SOIL_S,
  fakeDataTree,
  fakeDataset,
} from "@/lib/workspace/fixtures";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

// The datasets of a step: the river network and the climate forcing are rows of their own (name, time step, unit,
// coverage against the run period, a picker); every other dataset or file is chosen on its own row with a select.

vi.mock("@/lib/repository/actions", () => ({
  fetchDatasetInit: vi.fn(),
  // where the datasets lie over the network is not what these tests are about: the chooser marks nothing
  fetchDatasetCoverage: vi.fn(async () => ({ ok: false, reason: "error", code: "none", message: "none" })),
}));
afterEach(cleanup);

// 2001-01-01 .. 2001-12-31, one file per year; it links the model inputs the data tree's datasets come from.
const base = [CLIMATE_A.id, SOIL_S.id, NETWORKS_N.id, MASKS_M.id, CROPS_C.id];
const dataset = fakeDataset({
  runStartAlignment: "year",
  uses: { ...fakeDataset().uses, modelInputs: base.map((id) => ({ id })) as never },
});
const FOUND: DraftContext = { dataset, snapshotState: "found" };
const READY: ModelParametersState = { status: "ready", tree: fakeDataTree() };

const PARAMETERS: JobParameters = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge", "runoff", "streamAge"],
  custom_params: null,
};

function region(props: Partial<React.ComponentProps<typeof DraftRegionStep>> = {}) {
  const onParametersChange = vi.fn();
  const view = render(
    <DraftRegionStep
      datasetId="snap-1"
      ctx={FOUND}
      parameters={PARAMETERS}
      modelInputIds={null}
      serverErrors={{}}
      startRefusal={null}
      modelParameters={READY}
      onParametersChange={onParametersChange}
      {...props}
    />
  );
  return { onParametersChange, ...view };
}

function stepOf(step: "climate" | "land", props: Partial<React.ComponentProps<typeof DraftTreeStep>> = {}) {
  const onParametersChange = vi.fn();
  const view = render(
    <DraftTreeStep
      step={step}
      ctx={FOUND}
      datasetId="snap-1"
      parameters={PARAMETERS}
      modelInputIds={null}
      modelParameters={READY}
      onParametersChange={onParametersChange}
      {...props}
    />
  );
  return { onParametersChange, ...view };
}

const openMore = () => fireEvent.click(screen.getByRole("button", { name: "More settings in this section" }));
const apply = () => fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
const row = (path: string) => document.querySelector<HTMLElement>(`[data-dataset-path="${path}"]`)!;
const field = (path: string) => document.querySelector<HTMLElement>(`[data-param-path="${path}"]`)!;

describe("the region: the river network row", () => {
  it("is the network as a region: its name without flow direction, and its resolution and cells as the small line", () => {
    region();
    const net = row("Network");
    expect(within(net).getByText("Region")).toBeTruthy();
    expect(within(net).getByText("Wyoming 5 arc-minute")).toBeTruthy();
    expect(within(net).getByText("5 arc-min · 67,480 cells")).toBeTruthy();
    // the file and the key are in the drawer, not on the row
    expect(within(net).queryByText(/Wyoming_05min_flwdir\.asc/)).toBeNull();
    expect(net.textContent).not.toContain("flow direction");
    expect(within(net).getByRole("button", { name: "Change Region" })).toBeTruthy();
    expect(within(net).queryByText("Changed")).toBeNull();
    expect(net.textContent).not.toContain("was ");
  });

  it("is chosen in a picker titled Choose a region, whose candidates are regions", () => {
    const { onParametersChange } = region();
    fireEvent.click(screen.getByRole("button", { name: "Change Region" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Region")).toBeTruthy();
    expect(within(sheet).getByText("Global 5 arc-minute")).toBeTruthy();
    expect(sheet.textContent).not.toContain("flow direction");
    fireEvent.click(within(sheet).getByRole("radio", { name: "Global 5 arc-minute" }));
    expect(onParametersChange).not.toHaveBeenCalled();
    apply();
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { Network: NET_GLOBAL } });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says a changed region is changed, names the snapshot's, and notes the compute only then", () => {
    region({ parameters: { ...PARAMETERS, custom_params: { "Runoff_mask.maskFile": "x" } } });
    expect(screen.queryByText(/not estimated yet/)).toBeNull();
    cleanup();
    const { onParametersChange } = region({ parameters: { ...PARAMETERS, custom_params: { Network: NET_GLOBAL } } });
    const net = row("Network");
    expect(within(net).getByText("was Wyoming 5 arc-minute")).toBeTruthy();
    expect(within(net).getByText(/not estimated yet/).textContent).toContain("keeps the snapshot's compute request");
    fireEvent.click(within(net).getByRole("button", { name: "Reset Region" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("says the compute is scaled to the region when the estimate is", () => {
    region({
      parameters: { ...PARAMETERS, custom_params: { Network: NET_MERRIMACK } },
      estimate: { basis: "scaled_network" } as ComputeEstimate,
    });
    expect(screen.queryByText(/not estimated yet/)).toBeNull();
    expect(screen.getByText(/run time and cores are raised when this river network is larger/)).toBeTruthy();
  });

  it("chooses the basin IDs and a crop file on their own rows, with radio cards, a file with the file it pairs with", () => {
    const { onParametersChange } = region();
    openMore();
    const basin = field("Runoff_mask.basinIDFile");
    pick(basin, "Basin ID raster", BASIN_GLOBAL);
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Runoff_mask.basinIDFile": BASIN_GLOBAL } });
    pick(field("Irrigation.CropParFile"), "Crop parameter file", CROP_CSV_OTHER);
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Irrigation.CropParFile": CROP_CSV_OTHER } });
  });

  it("shows what the server said about a file row", () => {
    region({ customErrors: { "Runoff_mask.basinIDFile": "No such raster." } });
    expect(within(field("Runoff_mask.basinIDFile")).getByText("No such raster.")).toBeTruthy();
  });

  it("is a skeleton while the datasets load, and says why on a failure, with the dates still there", () => {
    region({ modelParameters: { status: "loading" } });
    expect(screen.getByText("Loading the parameters…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit Run period" })).toBeTruthy();
    cleanup();
    const onRetry = vi.fn();
    region({ modelParameters: { status: "error", message: "The datasets could not be loaded." }, onRetryModelParameters: onRetry });
    expect(screen.getByText("The datasets could not be loaded.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("the climate forcing rows", () => {
  it("says for each of precipitation and air temperature the dataset and one short line", () => {
    stepOf("climate");
    const rain = row("MT_Precip.Primary");
    expect(within(rain).getByText("Precipitation")).toBeTruthy();
    expect(within(rain).getByText("A precipitation")).toBeTruthy();
    expect(within(rain).getByText("Daily · mm/day · covers 2000–2015")).toBeTruthy();
    expect(within(row("MT_airT.Primary")).getByText("Daily · C · covers 2000–2015")).toBeTruthy();
    expect(within(row("MT_airT.Primary")).getByText("Air temperature")).toBeTruthy();
    expect(within(rain).getByRole("button", { name: "Change Precipitation" })).toBeTruthy();
  });

  it("keeps the init key, the file and the model input out of the row: they are in the drawer", () => {
    stepOf("climate");
    const rain = row("MT_Precip.Primary");
    expect(rain.textContent).not.toContain("MT_Precip.Primary");
    expect(rain.textContent).not.toContain("/wbm/data/climate");
    expect(rain.textContent).not.toContain("Climate A");
    fireEvent.click(within(rain).getByRole("button", { name: "Change Precipitation" }));
    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.getByText("MT_Precip.Primary")).toBeTruthy();
    expect(sheet.getAllByText("a_precip.init").length).toBeGreaterThan(0);
    expect(sheet.getByText(/declares 2000–2015 · Climate A/)).toBeTruthy();
  });

  it("draws the dataset's coverage with the run period over it, and says nothing when it covers the run", () => {
    stepOf("climate");
    const rain = row("MT_Precip.Primary");
    expect(within(rain).getByTestId("coverage-bar").closest("[aria-hidden='true']")).not.toBeNull();
    expect(within(rain).getByTestId("coverage-period").getAttribute("data-covered")).toBe("true");
    expect(rain.textContent).not.toMatch(/before your run|after your run/);
  });

  it("says in the warning colour that a dataset ends before the run does", () => {
    stepOf("climate", { parameters: { ...PARAMETERS, temporal_range_start: "2010-01-01", temporal_range_end: "2018-12-31" } });
    const rain = row("MT_Precip.Primary");
    const note = within(rain).getByText("Ends 2015-12-31, before your run ends");
    expect(note.className).toContain("text-warning");
    expect(within(rain).getByTestId("coverage-period").getAttribute("data-covered")).toBe("false");
  });

  it("follows the run period as it is edited", () => {
    const { rerender } = stepOf("climate");
    expect(screen.queryByText(/before your run ends/)).toBeNull();
    rerender(
      <DraftTreeStep
        step="climate"
        ctx={FOUND}
        datasetId="snap-1"
        parameters={{ ...PARAMETERS, temporal_range_end: "2020-12-31" }}
        modelInputIds={null}
        modelParameters={READY}
        onParametersChange={vi.fn()}
      />
    );
    // precipitation and air temperature both end in 2015
    expect(screen.getAllByText("Ends 2015-12-31, before your run ends")).toHaveLength(2);
  });

  it("shows Climatology and no bar for a climatology", () => {
    const tree = fakeDataTree();
    const precip = tree.groups.flatMap((g) => (g.kind === "group" ? g.children : [])).find((n) => n.kind === "field" && n.path === "MT_Precip.Primary");
    if (precip?.kind !== "field") throw new Error("field");
    for (const c of precip.candidates ?? []) {
      c.temporal_coverage = null;
      c.time_series = "yearly_clim";
    }
    stepOf("climate", { modelParameters: { status: "ready", tree } });
    const rain = row("MT_Precip.Primary");
    expect(within(rain).getByText("Climatology · mm/day")).toBeTruthy();
    expect(within(rain).queryByTestId("coverage-bar")).toBeNull();
  });

  it("marks a changed dataset, names the snapshot's, and takes it back", () => {
    const { onParametersChange } = stepOf("climate", {
      modelInputIds: [...base, CLIMATE_B.id],
      parameters: { ...PARAMETERS, custom_params: { "MT_Precip.Primary": PRECIP_B } },
    });
    const rain = row("MT_Precip.Primary");
    expect(within(rain).getByText("was A precipitation")).toBeTruthy();
    fireEvent.click(within(rain).getByRole("button", { name: "Reset Precipitation" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("chooses a dataset in the picker, and passes the choice up with the parameters", () => {
    const { onParametersChange } = stepOf("climate");
    fireEvent.click(screen.getByRole("button", { name: "Change Precipitation" }));
    fireEvent.click(within(screen.getAllByRole("region", { name: "Climate A" })[0]).getAllByRole("radio")[1]);
    expect(onParametersChange).not.toHaveBeenCalled();
    apply();
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { "MT_Precip.Primary": PRECIP_A_WIDE } });
  });

  it("shows what the server said about a field", () => {
    stepOf("climate", { customErrors: { "MT_Precip.Primary": "Not a dataset WBM can read." } });
    expect(within(row("MT_Precip.Primary")).getByText("Not a dataset WBM can read.")).toBeTruthy();
  });

  it("marks the group for an Edit link or a Fix to focus", () => {
    stepOf("climate");
    expect(document.querySelector('[data-draft-field="custom"]')!.contains(row("MT_Precip.Primary"))).toBe(true);
  });

  it("says a field needs a choice when the input swap left it without a match, next to the field", () => {
    stepOf("climate", { modelInputIds: [CLIMATE_B.id, SOIL_S.id, NETWORKS_N.id, MASKS_M.id, CROPS_C.id] });
    expect(within(row("MT_Precip.Primary")).getByText(/Climate A is no longer one of this run's model inputs/)).toBeTruthy();
  });

  it("notes precipitation and air temperature from different inputs, and not when they come from one", () => {
    stepOf("climate");
    expect(screen.queryByText(/air temperature from/)).toBeNull();
    cleanup();
    stepOf("climate", {
      modelInputIds: [...base, CLIMATE_B.id],
      parameters: { ...PARAMETERS, custom_params: { "MT_Precip.Primary": PRECIP_B } },
    });
    expect(screen.getByText(/Precipitation comes from Climate B and air temperature from Climate A/)).toBeTruthy();
  });

  it("switches every control off while a submit is under way", () => {
    stepOf("climate", { disabled: true });
    expect(screen.getByRole("button", { name: "Change Precipitation" }).matches(":disabled")).toBe(true);
  });
});

describe("the other datasets: a row of their own, chosen in the drawer", () => {
  it("chooses the soil dataset on its row, and takes it back", () => {
    const first = stepOf("land");
    const soil = row("soilAWCapacity");
    expect(within(soil).getByText("Soil water")).toBeTruthy();
    fireEvent.click(within(soil).getByRole("button", { name: "Change Soil water" }));
    const choices = within(screen.getByRole("dialog")).getAllByRole("radio");
    fireEvent.click(choices.find((r) => r.closest("label")!.textContent!.includes(AWC_S.split("/").pop()!))!);
    apply();
    expect(first.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { soilAWCapacity: AWC_S } });
    first.unmount();
    const second = stepOf("land", { parameters: { ...PARAMETERS, custom_params: { soilAWCapacity: AWC_S } }, modelInputIds: base });
    expect(within(row("soilAWCapacity")).getByText(/^was /)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset Soil water" }));
    expect(second.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("shows what the server refused at the row", () => {
    stepOf("land", { customErrors: { soilAWCapacity: "No such dataset." } });
    expect(within(row("soilAWCapacity")).getByText("No such dataset.")).toBeTruthy();
  });

  it("says next to the field that it needs another dataset when its model input left the run", () => {
    stepOf("land", { modelInputIds: [CLIMATE_A.id, NETWORKS_N.id, MASKS_M.id, CROPS_C.id], parameters: { ...PARAMETERS, custom_params: { soilAWCapacity: AWC_S } } });
    expect(within(row("soilAWCapacity")).getByText(/Soil S is no longer one of this run's model inputs/)).toBeTruthy();
  });
});
