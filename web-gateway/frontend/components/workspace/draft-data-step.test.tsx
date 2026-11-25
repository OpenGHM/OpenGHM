import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComputeEstimate, JobParameters } from "@/lib/jobs/types";

import { DraftDataStep } from "@/components/workspace/draft-data-step";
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
  TEMP_B,
  fakeDataTree,
  fakeDataset,
} from "@/lib/workspace/fixtures";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

afterEach(cleanup);

// 2001-01-01 .. 2001-12-31, one file per year; it links the model inputs the data tree's datasets come from.
const base = [CLIMATE_A.id, SOIL_S.id, NETWORKS_N.id, MASKS_M.id, CROPS_C.id];
const dataset = fakeDataset({
  runStartAlignment: "year",
  uses: { ...fakeDataset().uses, modelInputs: base.map((id) => ({ id })) as never },
});
const catalogue = [CLIMATE_A, CLIMATE_B, SOIL_S, NETWORKS_N, MASKS_M, CROPS_C];
const FOUND: DraftContext = { dataset, snapshotState: "found" };
const READY: ModelParametersState = { status: "ready", tree: fakeDataTree() };

const PARAMETERS: JobParameters = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge", "runoff", "streamAge"],
  custom_params: null,
};

function step(props: Partial<React.ComponentProps<typeof DraftDataStep>> = {}) {
  const onParametersChange = vi.fn();
  const onSwapModelInput = vi.fn();
  const view = render(
    <DraftDataStep
      ctx={FOUND}
      parameters={PARAMETERS}
      modelInputIds={null}
      inputCatalogue={catalogue}
      serverErrors={{}}
      onParametersChange={onParametersChange}
      onSwapModelInput={onSwapModelInput}
      {...props}
    />
  );
  return { onParametersChange, onSwapModelInput, ...view };
}

const row = (path: string) => document.querySelector<HTMLElement>(`[data-dataset-path="${path}"]`)!;

describe("the draft data step: the parts, in order", () => {
  it("has a heading of its own and a Help button, and no name, period, basis card or spin-up", () => {
    step({ modelParameters: READY });
    const heading = screen.getByRole("heading", { level: 2, name: "Data" });
    expect(heading.id).toBe("draft-step-data-heading");
    expect(heading.getAttribute("tabindex")).toBe("-1");
    for (const label of ["Name", "Start", "End"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByText("Fake Snapshot")).toBeNull();
    expect(screen.queryByTestId("run-period-bar")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Run period" })).toBeNull();
  });

  it("has the region, the climate forcing and the other data, then the model inputs", () => {
    step({ modelParameters: READY });
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Region",
      "Climate forcing",
      "Other data",
    ]);
    const where = screen.getByRole("heading", { level: 3, name: "Region" }).closest("section")!;
    expect(where.querySelector('[data-dataset-path="Network"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Model inputs \(/ })).toBeTruthy();
  });

  it("has no Datasets card, no polygons and no model parameters: they are on the next steps", () => {
    step({ modelParameters: READY });
    expect(screen.queryByRole("heading", { name: "Datasets" })).toBeNull();
    expect(screen.queryByText("Aggregation polygons")).toBeNull();
    expect(screen.queryByText("Polygon ID raster")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Model parameters" })).toBeNull();
  });
});

describe("the draft data step: the region", () => {
  it("is the network as a region: its name without flow direction, and its resolution and cells as the small line", () => {
    step({ modelParameters: READY });
    const region = row("Network");
    expect(within(region).getByText("Region")).toBeTruthy();
    expect(within(region).getByText("Wyoming 5 arc-minute")).toBeTruthy();
    expect(within(region).getByText("5 arc-min · 67,480 cells")).toBeTruthy();
    expect(within(region).queryByText(/Wyoming_05min_flwdir\.asc/)).toBeNull();
    fireEvent.click(within(region).getByRole("button", { name: /Details/ }));
    expect(within(region).getByText("File: Wyoming_05min_flwdir.asc")).toBeTruthy();
    expect(region.textContent).not.toContain("flow direction");
    expect(within(region).getByRole("button", { name: "Change Region" })).toBeTruthy();
    expect(within(region).queryByText("Changed")).toBeNull();
  });

  it("shows the basin IDs as a quiet line of the region, which can be changed on its own", () => {
    const { onParametersChange } = step({ modelParameters: READY });
    const basin = row("Runoff_mask.basinIDFile");
    expect(row("Network").contains(basin)).toBe(true);
    expect(basin.textContent).toContain("Basin IDs: Wyoming 5 arc-minute basin IDs");
    fireEvent.click(within(basin).getByRole("button", { name: "Change Basin IDs" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByText("Global 5 arc-minute basin IDs").closest("button")!);
    expect(onParametersChange).toHaveBeenCalledWith({
      ...PARAMETERS,
      custom_params: { "Runoff_mask.basinIDFile": BASIN_GLOBAL },
    });
  });

  it("resets the basin IDs from the line when they were changed", () => {
    const { onParametersChange } = step({ modelParameters: READY, parameters: { ...PARAMETERS, custom_params: { "Runoff_mask.basinIDFile": BASIN_GLOBAL } } });
    expect(row("Runoff_mask.basinIDFile").textContent).toContain("Basin IDs: Global 5 arc-minute basin IDs (changed)");
    fireEvent.click(screen.getByRole("button", { name: "Reset Basin IDs" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("is chosen in a picker titled Choose a region, whose candidates are regions", () => {
    const { onParametersChange } = step({ modelParameters: READY });
    fireEvent.click(screen.getByRole("button", { name: "Change Region" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Choose a region")).toBeTruthy();
    expect(within(sheet).getByText("Global 5 arc-minute")).toBeTruthy();
    expect(sheet.textContent).not.toContain("flow direction");
    fireEvent.click(within(sheet).getByText("Global 5 arc-minute").closest("button")!);
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { Network: NET_GLOBAL } });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says a changed region is changed, names the snapshot's, and notes the compute only then", () => {
    step({ modelParameters: READY, parameters: { ...PARAMETERS, custom_params: { "Runoff_mask.maskFile": "x" } } });
    expect(screen.queryByText(/not estimated yet/)).toBeNull();
    cleanup();
    const { onParametersChange } = step({ modelParameters: READY, parameters: { ...PARAMETERS, custom_params: { Network: NET_GLOBAL } } });
    const region = row("Network");
    expect(within(region).getByText("Changed")).toBeTruthy();
    expect(region.textContent).toContain("Snapshot: Wyoming 5 arc-minute flow direction");
    expect(within(region).getByText(/not estimated yet/).textContent).toContain("keeps the snapshot's compute request");
    fireEvent.click(within(region).getByRole("button", { name: "Reset Region" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("says the compute is scaled to the region when the estimate is", () => {
    step({
      modelParameters: READY,
      parameters: { ...PARAMETERS, custom_params: { Network: NET_MERRIMACK } },
      estimate: { basis: "scaled_network" } as ComputeEstimate,
    });
    expect(screen.queryByText(/not estimated yet/)).toBeNull();
    expect(screen.getByText(/run time and cores are scaled to this river network/)).toBeTruthy();
  });
});

describe("the draft data step: the climate forcing", () => {
  it("says for each of precipitation and air temperature the dataset and one short line", () => {
    step({ modelParameters: READY });
    const rain = row("MT_Precip.Primary");
    expect(within(rain).getByText("Precipitation")).toBeTruthy();
    expect(within(rain).getByText("A precipitation")).toBeTruthy();
    expect(within(rain).getByText("Daily · mm/day · 2000–2015")).toBeTruthy();
    expect(within(row("MT_airT.Primary")).getByText("Daily · C · 2000–2015")).toBeTruthy();
    expect(within(rain).getByRole("button", { name: "Change Precipitation" })).toBeTruthy();
  });

  it("keeps the init key, the paths and the model input behind Details, closed", () => {
    step({ modelParameters: READY });
    const rain = row("MT_Precip.Primary");
    expect(rain.textContent).not.toContain("MT_Precip.Primary");
    expect(rain.textContent).not.toContain("/wbm/data/climate");
    expect(rain.textContent).not.toContain("from Climate A");
    const toggle = within(rain).getByRole("button", { name: /^Details/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    const details = within(rain).getByTestId("dataset-details");
    expect(details.textContent).toContain("MT_Precip.Primary");
    expect(details.textContent).toContain("/wbm/data/climate/precip/a_precip.init");
    expect(details.textContent).toContain("from Climate A");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(within(rain).queryByTestId("dataset-details")).toBeNull();
  });

  it("draws the dataset's coverage with the run period over it, and says nothing when it covers the run", () => {
    step({ modelParameters: READY });
    const rain = row("MT_Precip.Primary");
    expect(within(rain).getByTestId("coverage-bar").getAttribute("aria-hidden")).toBe("true");
    expect(within(rain).getByTestId("coverage-period").getAttribute("data-covered")).toBe("true");
    expect(rain.textContent).not.toMatch(/before your run|after your run/);
  });

  it("says in the warning colour that a dataset ends before the run does", () => {
    step({ modelParameters: READY, parameters: { ...PARAMETERS, temporal_range_start: "2010-01-01", temporal_range_end: "2018-12-31" } });
    const rain = row("MT_Precip.Primary");
    const note = within(rain).getByText("Ends 2015-12-31, before your run ends");
    expect(note.className).toContain("text-warning");
    expect(within(rain).getByTestId("coverage-period").getAttribute("data-covered")).toBe("false");
  });

  it("follows the run period as it is edited", () => {
    const { rerender } = step({ modelParameters: READY });
    expect(screen.queryByText(/before your run ends/)).toBeNull();
    rerender(
      <DraftDataStep
        ctx={FOUND}
        parameters={{ ...PARAMETERS, temporal_range_end: "2020-12-31" }}
        modelInputIds={null}
        inputCatalogue={catalogue}
        modelParameters={READY}
        serverErrors={{}}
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
    step({ modelParameters: { status: "ready", tree } });
    const rain = row("MT_Precip.Primary");
    expect(within(rain).getByText("Climatology · mm/day")).toBeTruthy();
    expect(within(rain).queryByTestId("coverage-bar")).toBeNull();
  });

  it("marks a changed dataset, names the snapshot's, and takes it back", () => {
    const { onParametersChange } = step({
      modelParameters: READY,
      modelInputIds: [...base, CLIMATE_B.id],
      parameters: { ...PARAMETERS, custom_params: { "MT_Precip.Primary": PRECIP_B } },
    });
    const rain = row("MT_Precip.Primary");
    expect(within(rain).getByText("Changed")).toBeTruthy();
    expect(rain.textContent).toContain("Snapshot: A precipitation");
    fireEvent.click(within(rain).getByRole("button", { name: "Reset Precipitation" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("chooses a dataset in the picker, and passes the choice up with the parameters", () => {
    const { onParametersChange, onSwapModelInput } = step({ modelParameters: READY });
    fireEvent.click(screen.getByRole("button", { name: "Change Precipitation" }));
    fireEvent.click(within(screen.getAllByRole("region", { name: "Climate A" })[0]).getAllByRole("button")[1]);
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { "MT_Precip.Primary": PRECIP_A_WIDE } });
    expect(onSwapModelInput).not.toHaveBeenCalled();
  });

  it("shows what the server said about a field", () => {
    step({ modelParameters: READY, customErrors: { "MT_Precip.Primary": "Not a dataset WBM can read." } });
    expect(within(row("MT_Precip.Primary")).getByText("Not a dataset WBM can read.")).toBeTruthy();
  });

  it("marks the group for an Edit link or a Fix to focus", () => {
    step({ modelParameters: READY });
    expect(document.querySelector('[data-draft-field="custom"]')!.contains(row("MT_Precip.Primary"))).toBe(true);
  });
});

describe("the draft data step: the other data", () => {
  it("is one closed line for each kind: its name, the datasets in use, and that they are the snapshot's", () => {
    step({ modelParameters: READY });
    const soil = screen.getByRole("region", { name: "Soil" });
    expect(soil.textContent).toContain("Soil");
    expect(soil.textContent).toContain("AWC.nc:layer · Snapshot's data");
    expect(within(soil).queryByRole("button", { name: /^Change/ })).toBeNull();
    expect(screen.getByRole("region", { name: "Crops" }).textContent).toContain("Crop parameters v1 · Snapshot's data");
    // the climate forcing, the region and the polygons are not among them
    expect(screen.queryByRole("region", { name: "Climate" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Masks" })).toBeNull();
  });

  it("opens to the rows, in the same style as the climate rows, and closes again", () => {
    step({ modelParameters: READY });
    const soil = screen.getByRole("region", { name: "Soil" });
    const toggle = within(soil).getByRole("button", { name: "Show and change soil" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(within(soil).getByRole("button", { name: "Change Soil available water capacity" })).toBeTruthy();
    expect(within(soil).getByRole("button", { name: /^Details/ })).toBeTruthy();
    fireEvent.click(within(soil).getByRole("button", { name: /^Details/ }));
    expect(within(soil).getByText("the snapshot's own file, not in the repository's list")).toBeTruthy();
    fireEvent.click(within(soil).getByRole("button", { name: "Hide soil" }));
    expect(within(soil).queryByRole("button", { name: /^Change/ })).toBeNull();
  });

  it("starts open, counting what changed, for a group with a changed row", () => {
    step({ modelParameters: READY, parameters: { ...PARAMETERS, custom_params: { soilAWCapacity: AWC_S } } });
    const soil = screen.getByRole("region", { name: "Soil" });
    expect(soil.textContent).toContain("Soil AWC 30 arc-minute · 1 changed");
    expect(within(soil).getByText("Changed")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Crops" }).querySelector("[data-dataset-path]")).toBeNull();
  });

  it("changes a crop file as a file, and sets nothing else", () => {
    const { onParametersChange } = step({ modelParameters: READY });
    fireEvent.click(screen.getByRole("button", { name: "Show and change crops" }));
    fireEvent.click(screen.getByRole("button", { name: "Change Crop parameter file" }));
    fireEvent.click(screen.getByText("Crop parameters v2").closest("button")!);
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { "Irrigation.CropParFile": CROP_CSV_OTHER } });
  });

  it("opens a group whose row the server refused, so the message is seen", () => {
    step({ modelParameters: READY, customErrors: { soilAWCapacity: "No such dataset." } });
    expect(within(row("soilAWCapacity")).getByText("No such dataset.")).toBeTruthy();
  });
});

describe("the draft data step: the model inputs", () => {
  const lines = () => screen.getByRole("button", { name: /^Model inputs \(/ });

  it("is one closed disclosure with the count, holding the list and the swaps", () => {
    step({ modelParameters: READY });
    expect(lines().textContent).toBe("Model inputs (5)");
    expect(lines().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/Climate A \(Climate\)/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Use Climate B for Climate" })).toBeNull();
    fireEvent.click(lines());
    expect(screen.getByText("Climate A (Climate)")).toBeTruthy();
    expect(screen.getByText("Soil S (Soil)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use Climate B for Climate" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /for Soil/ })).toBeNull();
    expect(lines().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(lines());
    expect(screen.queryByText("Soil S (Soil)")).toBeNull();
  });

  it("swaps an input: the parameters and the list go up together", () => {
    const { onSwapModelInput, onParametersChange } = step({ modelParameters: READY });
    fireEvent.click(lines());
    fireEvent.click(screen.getByRole("button", { name: "Use Climate B for Climate" }));
    expect(onParametersChange).not.toHaveBeenCalled();
    expect(onSwapModelInput).toHaveBeenCalledWith(
      { ...PARAMETERS, custom_params: { "MT_Precip.Primary": PRECIP_B, "MT_airT.Primary": TEMP_B }, forks: null },
      [CLIMATE_B.id, SOIL_S.id, NETWORKS_N.id, MASKS_M.id, CROPS_C.id]
    );
  });

  it("marks what a chosen dataset added, and says the run builds its own spool without opening it", () => {
    step({
      modelParameters: READY,
      modelInputIds: [...base, CLIMATE_B.id],
      parameters: { ...PARAMETERS, custom_params: { "MT_Precip.Primary": PRECIP_B } },
    });
    expect(screen.getByText(/builds its own spool and takes longer/)).toBeTruthy();
    expect(lines().textContent).toBe("Model inputs (6)");
    fireEvent.click(lines());
    expect(screen.getByText("Climate B (Climate)").parentElement!.textContent).toContain("added by this draft");
  });

  it("says nothing about a spool for the snapshot's own list", () => {
    step({ modelParameters: READY });
    expect(screen.queryByText(/builds its own spool/)).toBeNull();
  });

  it("offers the way back once an input is replaced, and marks what it replaces", () => {
    step({
      modelParameters: READY,
      modelInputIds: [CLIMATE_B.id, SOIL_S.id, NETWORKS_N.id, MASKS_M.id, CROPS_C.id],
      parameters: { ...PARAMETERS, custom_params: { "MT_Precip.Primary": PRECIP_B, "MT_airT.Primary": TEMP_B } },
    });
    fireEvent.click(lines());
    expect(screen.getByText("Climate B (Climate)").parentElement!.textContent).toContain("replaces Climate A");
    expect(screen.getByRole("button", { name: "Back to Climate A" })).toBeTruthy();
  });

  it("keeps the notes that matter in view with the list closed: a field that needs a choice, and mixed climate products", () => {
    step({ modelParameters: READY, modelInputIds: [CLIMATE_B.id, SOIL_S.id, NETWORKS_N.id, MASKS_M.id, CROPS_C.id] });
    expect(within(row("MT_Precip.Primary")).getByText(/Climate A is no longer one of this run's model inputs/)).toBeTruthy();
    expect(screen.getByText(/no single dataset of the new model input matches/)).toBeTruthy();
    cleanup();
    step({
      modelParameters: READY,
      modelInputIds: [...base, CLIMATE_B.id],
      parameters: { ...PARAMETERS, custom_params: { "MT_Precip.Primary": PRECIP_B } },
    });
    expect(screen.getByText(/Precipitation comes from Climate B and air temperature from Climate A/)).toBeTruthy();
    expect(lines().getAttribute("aria-expanded")).toBe("false");
  });

  it("does not say it, when precipitation and air temperature come from one input", () => {
    step({ modelParameters: READY });
    expect(screen.queryByText(/air temperature from/)).toBeNull();
  });

  it("opens, with the message, for a model input the server refused", () => {
    step({ modelParameters: READY, serverErrors: { modelInput: "No such model input." } });
    expect(screen.getByText("No such model input.")).toBeTruthy();
    expect(lines().getAttribute("aria-expanded")).toBe("true");
  });

  it("marks the disclosure for an Edit link to focus", () => {
    step({ modelParameters: READY });
    expect(document.querySelector('[data-draft-field="modelInput"]')!.contains(lines())).toBe(true);
  });
});

describe("the draft data step: while the datasets load", () => {
  it("shows a skeleton and says it is loading, instead of nothing", () => {
    step({ modelParameters: { status: "loading" } });
    expect(screen.getByRole("status").textContent).toContain("Loading the datasets…");
    expect(screen.getByRole("heading", { level: 3, name: "Climate forcing" })).toBeTruthy();
    expect(screen.queryByText("Other data")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Model inputs/ })).toBeNull();
    // the heading does not wait for it
    expect(screen.getByRole("heading", { level: 2, name: "Data" })).toBeTruthy();
  });

  it("says why on a failure, and tries again", () => {
    const onRetry = vi.fn();
    step({ modelParameters: { status: "error", message: "The datasets could not be loaded." }, onRetryModelParameters: onRetry });
    expect(screen.getByText("The datasets could not be loaded.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("says a snapshot whose init could not be read has no datasets to show, without a retry", () => {
    step({ modelParameters: { status: "unavailable" } });
    expect(screen.getByText(/The datasets can't be shown right now/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("draws nothing for the datasets when no tree was given", () => {
    step();
    expect(screen.queryByRole("heading", { level: 3, name: "Climate forcing" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("the draft data step: disabled", () => {
  it("switches every control off while a submit is under way", () => {
    step({ disabled: true, modelParameters: READY });
    const off = (el: Element) => el.matches(":disabled");
    expect(off(screen.getByRole("button", { name: "Change Region" }))).toBe(true);
    expect(off(screen.getByRole("button", { name: "Change Precipitation" }))).toBe(true);
  });
});
