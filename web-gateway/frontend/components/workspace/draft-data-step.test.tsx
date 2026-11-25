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
const NO_SNAPSHOT: DraftContext = { dataset: null, snapshotState: "unavailable" };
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
  const onNameChange = vi.fn();
  const onDescriptionChange = vi.fn();
  const view = render(
    <DraftDataStep
      datasetId="snap-1"
      datasetTitle="Kept title"
      ctx={FOUND}
      parameters={PARAMETERS}
      modelInputIds={null}
      inputCatalogue={catalogue}
      name=""
      description=""
      onNameChange={onNameChange}
      onDescriptionChange={onDescriptionChange}
      serverErrors={{}}
      startRefusal={null}
      onParametersChange={onParametersChange}
      onSwapModelInput={onSwapModelInput}
      {...props}
    />
  );
  return { onParametersChange, onSwapModelInput, onNameChange, onDescriptionChange, ...view };
}

const start = () => screen.getByLabelText("Start") as HTMLInputElement;
const end = () => screen.getByLabelText("End") as HTMLInputElement;
const row = (path: string) => document.querySelector<HTMLElement>(`[data-dataset-path="${path}"]`)!;

describe("the draft data step: name and description", () => {
  it("starts the card with them, an empty Name that shows an example and no generated name", () => {
    step();
    const sections = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(sections[0]).toBe("Name and description");
    const name = screen.getByLabelText("Name") as HTMLInputElement;
    expect(name.value).toBe("");
    expect(name.placeholder).toMatch(/^e\.g\. /);
    expect(name.placeholder).not.toContain("Untitled");
    expect((screen.getByLabelText(/^Description/) as HTMLTextAreaElement).value).toBe("");
  });

  it("shows what it is given, and reports what is typed, whole", () => {
    const { onNameChange, onDescriptionChange } = step({ name: "My run", description: "A test" });
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("My run");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: "New text" } });
    expect(onNameChange).toHaveBeenCalledWith("Renamed");
    expect(onDescriptionChange).toHaveBeenCalledWith("New text");
  });

  it("marks both for the wizard's focus", () => {
    step();
    expect(screen.getByLabelText("Name").getAttribute("data-draft-field")).toBe("name");
    expect(screen.getByLabelText(/^Description/).getAttribute("data-draft-field")).toBe("description");
  });

  it("focuses the Name as the step opens when asked to, and not otherwise", () => {
    const first = step({ autoFocusName: true });
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    first.unmount();
    step();
    expect(document.activeElement).not.toBe(screen.getByLabelText("Name"));
  });

  it("shows what the server said about each, and ties it to the field", () => {
    step({ serverErrors: { name: "Name is too long.", description: "Description is too long." } });
    const name = screen.getByLabelText("Name");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.getAttribute("aria-describedby")).toContain(screen.getByText("Name is too long.").id);
    expect(screen.getByLabelText(/^Description/).getAttribute("aria-describedby")).toContain(
      screen.getByText("Description is too long.").id
    );
  });

  it("switches both off while a submit is under way", () => {
    step({ disabled: true });
    expect(screen.getByLabelText("Name").matches(":disabled")).toBe(true);
    expect(screen.getByLabelText(/^Description/).matches(":disabled")).toBe(true);
  });
});

describe("the draft data step: dates", () => {
  it("has a focusable heading for the wizard to move focus to", () => {
    step();
    const heading = screen.getByRole("heading", { level: 2, name: "Region & data" });
    expect(heading.id).toBe("draft-step-data-heading");
    expect(heading.getAttribute("tabindex")).toBe("-1");
  });

  it("bounds the dates by the snapshot's coverage and states the rule", () => {
    step();
    expect(start().min).toBe("2001-01-01");
    expect(start().max).toBe("2001-12-31");
    expect(end().min).toBe("2001-01-01");
    // The limits are said once, in one line under the two dates.
    expect(screen.getByText("Start on January 1 · Coverage 2001-01-01 → 2001-12-31")).toBeTruthy();
    expect(screen.queryByText(/one file per year/)).toBeNull();
    expect(start().getAttribute("aria-invalid")).toBeNull();
    expect(start().getAttribute("aria-describedby")).toBe(end().getAttribute("aria-describedby"));
  });

  it("passes an edited date on, and nothing else of the parameters", () => {
    const { onParametersChange } = step();
    fireEvent.change(end(), { target: { value: "2001-06-30" } });
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, temporal_range_end: "2001-06-30" });
  });

  it("flags a start the rule forbids and offers the fix", () => {
    const { onParametersChange } = step({
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-15" },
    });
    expect(start().getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById(start().getAttribute("aria-describedby")!.split(" ")[1]);
    expect(error?.textContent).toContain("Start on January 1.");
    fireEvent.click(screen.getByRole("button", { name: "Use 2001-01-01" }));
    expect(onParametersChange).toHaveBeenCalledWith({
      ...PARAMETERS,
      temporal_range_start: "2001-01-01",
      temporal_range_end: "2001-12-31",
    });
  });

  it("shows the server's refusal of a start once, with the fix as a button", () => {
    // No snapshot to check against: only the server could refuse it.
    const message = "This model's runs start on January 1. Start on 2001-01-01 instead.";
    step({
      ctx: NO_SNAPSHOT,
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-15" },
      startRefusal: { message, suggestion: "2001-01-01" },
      serverErrors: { start: message },
    });
    expect(start().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("This model's runs start on January 1.")).toBeTruthy();
    expect(screen.queryAllByText(/Start on 2001-01-01 instead/)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Use 2001-01-01" })).toBeTruthy();
  });

  it("keeps a refusal's text whole when it does not end with the suggestion", () => {
    step({
      ctx: NO_SNAPSHOT,
      startRefusal: { message: "Not a valid start.", suggestion: null },
    });
    expect(screen.getByText("Not a valid start.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  });

  it("offers no fix when no allowed start is inside the coverage", () => {
    const narrow = fakeDataset({
      runStartAlignment: "year",
      simulation: {
        ...dataset.simulation,
        temporalCoverage: { start: "2001-03-01", end: "2001-12-31" },
      },
    });
    step({
      ctx: { dataset: narrow, snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2001-05-01" },
    });
    expect(start().getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  });

  it("says it could not check a model whose rule is unknown, and flags nothing", () => {
    step({
      ctx: { dataset: fakeDataset({ runStartAlignment: null }), snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-01" },
    });
    expect(screen.getByText(/Couldn.t read the model.s date rules just now/)).toBeTruthy();
    expect(start().getAttribute("aria-invalid")).toBeNull();
  });

  it("says nothing about a model with no rule", () => {
    step({
      ctx: { dataset: fakeDataset({ runStartAlignment: "none" }), snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-01" },
    });
    expect(screen.queryByText(/Couldn.t read the model/)).toBeNull();
    expect(screen.queryByText(/Start on/)).toBeNull();
    expect(start().getAttribute("aria-invalid")).toBeNull();
  });

  it("flags an end the snapshot's multi-year aggregation cannot run with, on the End field", () => {
    // 2000-01-01 .. 2001-12-31, aggregating from 2001: the simulation that failed on Anvil.
    const aggregated = fakeDataset({
      runStartAlignment: "year",
      aggregationStartYear: 2001,
      simulation: {
        ...dataset.simulation,
        temporalCoverage: { start: "2000-01-01", end: "2001-12-31" },
      },
    });
    step({
      ctx: { dataset: aggregated, snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2000-01-01", temporal_range_end: "2000-12-31" },
    });
    expect(end().getAttribute("aria-invalid")).toBe("true");
    // Red under the field, short; the line under the dates says the limit once.
    const message = document.getElementById(end().getAttribute("aria-describedby")!.split(" ")[1])?.textContent;
    expect(message).toBe("End on 2001-12-31.");
    expect(screen.getByText("Start on January 1 · End on 2001-12-31 · Coverage 2000-01-01 → 2001-12-31")).toBeTruthy();
    expect(screen.queryByText(/allowed:/)).toBeNull();
    expect(start().getAttribute("aria-invalid")).toBeNull();
  });

  it("flags a start after the aggregation's year on the Start field, and clears for valid dates", () => {
    const aggregated = fakeDataset({
      runStartAlignment: "year",
      aggregationStartYear: 2001,
      simulation: {
        ...dataset.simulation,
        temporalCoverage: { start: "2000-01-01", end: "2003-12-31" },
      },
    });
    const ctx: DraftContext = { dataset: aggregated, snapshotState: "found" };
    const { unmount } = step({
      ctx,
      parameters: { ...PARAMETERS, temporal_range_start: "2002-01-01", temporal_range_end: "2003-12-31" },
    });
    expect(start().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Start no later than 2001-12-31.")).toBeTruthy();
    unmount();
    step({
      ctx,
      parameters: { ...PARAMETERS, temporal_range_start: "2001-01-01", temporal_range_end: "2003-12-31" },
    });
    expect(start().getAttribute("aria-invalid")).toBeNull();
    expect(end().getAttribute("aria-invalid")).toBeNull();
  });

  it("says a date that does not exist and an end before the start", () => {
    step({ parameters: { ...PARAMETERS, temporal_range_start: "", temporal_range_end: "2000-01-01" } });
    expect(screen.getByText("Choose a start date that exists.")).toBeTruthy();
    expect(start().getAttribute("aria-invalid")).toBe("true");
    const { unmount } = step({ parameters: { ...PARAMETERS, temporal_range_end: "2000-12-31" } });
    expect(screen.getByText("The end date is before the start date.")).toBeTruthy();
    unmount();
  });

  it("shows what the server said about a date it refused for another reason", () => {
    step({ serverErrors: { start: "Start is not a date.", end: "End is too late." } });
    expect(screen.getByText("Start is not a date.")).toBeTruthy();
    expect(screen.getByText("End is too late.")).toBeTruthy();
    expect(end().getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(end().getAttribute("aria-describedby")!.split(" ")[1])?.textContent).toBe(
      "End is too late."
    );
  });
});

describe("the draft data step: what the draft is based on", () => {
  it("is one small card: map, the snapshot's title, one line of facts, and a link", () => {
    step();
    // The title is the headline, whole in the page, cut to two lines by CSS, and on hover.
    const name = screen.getByText("Fake Snapshot");
    expect(name.getAttribute("title")).toBe("Fake Snapshot");
    expect(name.className).toContain("line-clamp-2");
    expect(screen.getByRole("img", { name: /^Coverage: north 10°/ })).toBeTruthy();
    expect(
      screen.getByText((_, el) => el?.tagName === "P" && /^WBM 23\.9\.0 · 2001 · 0\.5°$/.test(el.textContent ?? ""))
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: /View in repository/ }).getAttribute("href")).toBe("/repository/snap-1");
  });

  it("does not list the model inputs: that is for the closed Model inputs part at the end", () => {
    step({ modelInputIds: ["fake-model-input-id", "mi-9"] });
    expect(screen.queryByText(/Model inputs?: /)).toBeNull();
    expect(screen.queryByText(/checking/)).toBeNull();
  });

  it("says a snapshot that left the repository is gone, and keeps its title", () => {
    step({ ctx: { dataset: null, snapshotState: "gone" } });
    expect(screen.getByText("Kept title")).toBeTruthy();
    expect(screen.getByText(/no longer in the repository/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /View in repository/ })).toBeNull();
  });

  it("says it could not load a snapshot it could not fetch, and links to it", () => {
    step({ ctx: NO_SNAPSHOT });
    expect(screen.getByText(/couldn't load this model snapshot/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /View in repository/ })).toBeTruthy();
  });
});

describe("the draft data step: without a snapshot", () => {
  it("sets no min or max, and says why", () => {
    step({ ctx: NO_SNAPSHOT });
    expect(start().min).toBe("");
    expect(start().max).toBe("");
    expect(end().max).toBe("");
    expect(screen.getByText(/isn't available, so the dates aren't checked/)).toBeTruthy();
  });
});

describe("the draft data step: the parts, in order", () => {
  it("has the name, where and when, the climate forcing and the other data, then the model inputs", () => {
    step({ modelParameters: READY });
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Name and description",
      "Where and when",
      "Climate forcing",
      "Other data",
    ]);
    // the region is in Where and when, before the run period
    const where = screen.getByRole("heading", { level: 3, name: "Where and when" }).closest("section")!;
    expect(within(where).getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual(["Run period"]);
    expect(where.querySelector('[data-dataset-path="Network"]')).toBeTruthy();
    expect(where.textContent!.indexOf("Region")).toBeLessThan(where.textContent!.indexOf("Run period"));
    expect(screen.getByRole("button", { name: /^Model inputs \(/ })).toBeTruthy();
  });

  it("has no Datasets card, no polygons and no model parameters: they are on the next step", () => {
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
        datasetId="snap-1"
        datasetTitle="Kept title"
        ctx={FOUND}
        parameters={{ ...PARAMETERS, temporal_range_end: "2020-12-31" }}
        modelInputIds={null}
        inputCatalogue={catalogue}
        name=""
        description=""
        modelParameters={READY}
        serverErrors={{}}
        startRefusal={null}
        onNameChange={vi.fn()}
        onDescriptionChange={vi.fn()}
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
    // the dates and the name do not wait for it
    expect(start()).toBeTruthy();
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
    expect(off(start())).toBe(true);
    expect(off(end())).toBe(true);
    expect(off(screen.getByLabelText("Name"))).toBe(true);
    expect(off(screen.getByRole("button", { name: "Change Region" }))).toBe(true);
    expect(off(screen.getByRole("button", { name: "Change Precipitation" }))).toBe(true);
  });
});
