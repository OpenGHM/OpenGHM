import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { JobParameters } from "@/lib/jobs/types";
import type { Dataset, PostProcessingSettings } from "@/lib/repository/types";

import { DraftOutputStep } from "@/components/workspace/draft-output-step";
import type { DraftContext } from "@/lib/workspace/draft-state";
import {
  MASK_OTHER,
  MASK_STATE,
  TABLE_OTHER,
  fakeDataTree,
  fakeDataset,
  fakeModelParameters,
} from "@/lib/workspace/fixtures";
import type { ParamField, ParamModule } from "@/lib/workspace/model-parameters";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

afterEach(cleanup);

/** The block a snapshot's init sets: post-processing on, temporal aggregation, default climatology. */
const SETTINGS: PostProcessingSettings = {
  run: true,
  temporalAggregation: true,
  climatology: true,
  climatologyDefault: true,
  multiYear: null,
  polygonAggregation: false,
  forks: 8,
};

// 2001-01-01 .. 2001-12-31, one file per year, three variables.
const dataset = fakeDataset({
  runStartAlignment: "year",
  climatologyAvailable: true,
  postProcessingSettings: SETTINGS,
  simulation: {
    ...fakeDataset().simulation,
    outputVariables: [
      { name: "discharge", fullName: "Discharge", unit: "m3/s" },
      { name: "runoff", fullName: "Runoff", unit: "mm" },
      { name: "streamAge", fullName: "Stream age", unit: "d" },
    ],
    // 15 min for the run, 45 min for the post-processing a climatology choice adds.
    recommendedCompute: { cores: 16, walltime: "15:00", postProcessingWalltime: "0:45:00" },
  },
});
/** A snapshot with more variables than a flat list holds: runoff, runoff_ps, ... */
function manyVariables() {
  const names = ["runoff", "runoff_ps", "runoff_pu", "discharge", "discharge_ps", "soilMoist", "soilMoist_ps",
    "glMelt", "irrRunoff", "etIrrCrops", "grndWater", "grndWater_pu", "streamAge"];
  return fakeDataset({
    simulation: {
      ...fakeDataset().simulation,
      outputVariables: names.map((name) => ({ name, fullName: name.toUpperCase(), unit: "mm" })) as [
        { name: string; fullName: string; unit: string },
        ...{ name: string; fullName: string; unit: string }[],
      ],
    },
  });
}
const FOUND: DraftContext = { dataset, snapshotState: "found" };
const PARAMETER_TREE: ModelParametersState = { status: "ready", tree: fakeModelParameters() };
const NO_SNAPSHOT: DraftContext = { dataset: null, snapshotState: "unavailable" };

const PARAMETERS: JobParameters = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge", "runoff", "streamAge"],
  custom_params: null,
};

function step(props: Partial<React.ComponentProps<typeof DraftOutputStep>> = {}) {
  const onParametersChange = vi.fn();
  const view = render(
    <DraftOutputStep
      ctx={FOUND}
      datasetId="snap-1"
      parameters={PARAMETERS}
      modelInputIds={null}
      serverErrors={{}}
      onParametersChange={onParametersChange}
      {...props}
    />
  );
  return { onParametersChange, ...view };
}

const checkbox = (name: string | RegExp) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
/** Output variables are closed until asked for. */
const openVariables = () => fireEvent.click(screen.getByRole("button", { name: "Choose output variables" }));

/** The output-variable checkboxes: every checkbox but the post-processing one. */
const variableBoxes = () =>
  screen.queryAllByRole("checkbox").filter((c) => c.getAttribute("data-draft-field") !== "postProcessing");

describe("the draft output step: fields the wizard can focus", () => {
  const marked = (field: string) => document.querySelector(`[data-draft-field="${field}"]`) as HTMLElement;

  it("marks each control an Edit link can send focus to", () => {
    step();
    openVariables();
    // A short list: focus goes to its first checkbox.
    expect(marked("variables").querySelector("input")).toBe(checkbox("discharge"));
    expect(marked("postProcessing")).toBeTruthy();
    // What the Model and Review steps own is not here.
    expect(marked("cores")).toBeNull();
    expect(marked("spatial")).toBeNull();
    expect(marked("custom")).toBeNull();
  });

  it("sends focus to the search box of a long list", () => {
    step({
      ctx: { dataset: manyVariables(), snapshotState: "found" },
      parameters: { ...PARAMETERS, variables: [] },
    });
    openVariables();
    expect(marked("variables")).toBe(screen.getByRole("searchbox", { name: "Search output variables" }));
  });
});

describe("the draft output step: the quiet path", () => {
  const marked = (field: string) => document.querySelector(`[data-draft-field="${field}"]`);

  it("shows only a line and a button for the variables, and nothing of the other steps", () => {
    step();
    for (const label of ["Start", "End", "Name", "Cores"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByTestId("run-period-bar")).toBeNull();
    expect(variableBoxes()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Choose output variables" }).textContent).toBe("Choose…");
    expect(screen.queryByRole("heading", { name: "Compute" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Model parameters" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Spin-up" })).toBeNull();
  });

  it("is a white card for each part, with no tinted band", () => {
    const { container } = step();
    const sections = Array.from(container.querySelectorAll("section"));
    expect(sections).toHaveLength(2);
    for (const section of sections) expect(section.className).toContain("rounded-card");
    expect(container.innerHTML).not.toContain("bg-muted/40");
  });

  it("marks the variables button so that an Edit link can open it", () => {
    step();
    expect(screen.getByRole("button", { name: "Choose output variables" }).getAttribute("data-draft-reveals")).toBe("variables");
    expect(marked("variables")).toBeNull();
  });

  it("draws the variables as a bar of segments for the eye only, and says how many are selected", () => {
    const { container } = step();
    const bar = screen.getByTestId("variables-bar");
    expect(bar.getAttribute("aria-hidden")).toBe("true");
    expect(bar.children.length).toBeGreaterThan(0);
    expect(container.querySelector('[data-testid="variables-bar"] > div')?.className).toContain("bg-data-1/20");
    expect(screen.getByText("All 3 variables").parentElement?.textContent).toContain("All 3 variables selected");
  });

  it("fills a segment of the bar as far as its variables are chosen", () => {
    step({ parameters: { ...PARAMETERS, variables: [] } });
    const fills = screen.getByTestId("variables-bar").querySelectorAll(":scope > div > div");
    expect(fills.length).toBeGreaterThan(0);
    for (const fill of fills) {
      expect((fill as HTMLElement).style.width).toBe("0%");
    }
  });

  it("says in one line what the variables are", () => {
    const { unmount } = step();
    expect(screen.getByText("All 3 variables")).toBeTruthy();
    unmount();
    step({ parameters: { ...PARAMETERS, variables: ["runoff", "streamAge"] } });
    expect(screen.getByText("2 of 3 variables")).toBeTruthy();
    expect(screen.getByText(/runoff, streamAge/)).toBeTruthy();
  });

  it("names the first few variables when not all are chosen, and counts the rest", () => {
    const names = manyVariables().simulation.outputVariables.map((v) => v.name);
    step({
      ctx: { dataset: manyVariables(), snapshotState: "found" },
      parameters: { ...PARAMETERS, variables: names.slice(0, 5) },
    });
    expect(screen.getByText("5 of 13 variables")).toBeTruthy();
    expect(screen.getByText(/runoff, runoff_ps, runoff_pu and 2 more/)).toBeTruthy();
  });

  it("says All N and nothing more for a long list that is all chosen", () => {
    const names = manyVariables().simulation.outputVariables.map((v) => v.name);
    step({ ctx: { dataset: manyVariables(), snapshotState: "found" }, parameters: { ...PARAMETERS, variables: names } });
    expect(screen.getByText("All 13 variables")).toBeTruthy();
    expect(screen.queryByText(/runoff, runoff_ps/)).toBeNull();
  });

  it("opens the variables with Choose… and closes them with Done, keeping the summary", () => {
    step();
    const toggle = screen.getByRole("button", { name: "Choose output variables" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(variableBoxes()).toHaveLength(3);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Done");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toBeTruthy();
    expect(screen.getByText("All 3 variables")).toBeTruthy();
    fireEvent.click(toggle);
    expect(variableBoxes()).toHaveLength(0);
  });
  it("keeps a variables problem in view with the list closed", () => {
    const { unmount } = step({ parameters: { ...PARAMETERS, variables: [] } });
    expect(screen.getByText("None selected")).toBeTruthy();
    expect(screen.getByText(/Choose at least one output variable/)).toBeTruthy();
    expect(variableBoxes()).toHaveLength(0);
    unmount();
    step({ serverErrors: { variables: "Unknown variable." } });
    expect(screen.getByText("Unknown variable.")).toBeTruthy();
    expect(variableBoxes()).toHaveLength(0);
  });

  it("keeps the list open, with no way to close it, while a variable is not in the snapshot", () => {
    step({ parameters: { ...PARAMETERS, variables: ["discharge", "legacyVar"] } });
    expect(variableBoxes()).toHaveLength(4);
    expect(screen.queryByRole("button", { name: /output variables/ })).toBeNull();
  });
});

describe("the draft output step: without a snapshot", () => {
  it("lists only the stored variables", () => {
    step({
      ctx: NO_SNAPSHOT,
      parameters: { ...PARAMETERS, variables: ["discharge"] },
    });
    // Nothing to compare with, so no "All" and no "of": the stored variables, as they are.
    expect(screen.getByText("1 variable")).toBeTruthy();
    expect(screen.getByText(/own list isn't\s+available/)).toBeTruthy();
    openVariables();
    expect(variableBoxes().map((c) => (c as HTMLInputElement).checked)).toEqual([true]);
    expect(screen.getByRole("checkbox", { name: "discharge" })).toBeTruthy();
    expect(screen.queryByText("not in this snapshot")).toBeNull();
  });
});

describe("the draft output step: output variables", () => {
  it("lists the snapshot's variables and keeps the stored order when one is ticked", () => {
    const { onParametersChange } = step({ parameters: { ...PARAMETERS, variables: ["runoff", "streamAge"] } });
    openVariables();
    expect(screen.getByText("2 of 3 variables")).toBeTruthy();
    expect(checkbox("discharge").checked).toBe(false);
    fireEvent.click(checkbox("discharge"));
    // Stored in the snapshot's own order, not in the order they were ticked.
    expect(onParametersChange).toHaveBeenCalledWith({
      ...PARAMETERS,
      variables: ["discharge", "runoff", "streamAge"],
    });
  });

  it("unticks a variable", () => {
    const { onParametersChange } = step();
    openVariables();
    fireEvent.click(checkbox("runoff"));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, variables: ["discharge", "streamAge"] });
  });

  it("keeps a stored variable the snapshot does not list, marks it, and lets it go", () => {
    const { onParametersChange } = step({
      parameters: { ...PARAMETERS, variables: ["discharge", "legacyVar"] },
    });
    expect(screen.getByText("2 of 4 variables")).toBeTruthy();
    // The mark is part of the checkbox's name, so a screen reader hears it too.
    expect(checkbox("legacyVar not in this snapshot").checked).toBe(true);
    expect(screen.getByText("not in this snapshot")).toBeTruthy();

    fireEvent.click(checkbox(/^legacyVar/));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, variables: ["discharge"] });
  });

  it("keeps an unknown variable last when another is ticked", () => {
    const { onParametersChange } = step({
      parameters: { ...PARAMETERS, variables: ["legacyVar", "runoff"] },
    });
    fireEvent.click(checkbox("discharge"));
    expect(onParametersChange).toHaveBeenCalledWith({
      ...PARAMETERS,
      variables: ["discharge", "runoff", "legacyVar"],
    });
  });

  it("warns when none is chosen", () => {
    step({ parameters: { ...PARAMETERS, variables: [] } });
    expect(screen.getByText(/Choose at least one output variable/)).toBeTruthy();
  });

  it("titles each variable with its full name and unit", () => {
    step();
    openVariables();
    expect(screen.getByText("discharge").getAttribute("title")).toBe("Discharge (m3/s)");
  });

  it("shows what the server said about the variables", () => {
    step({ serverErrors: { variables: "Unknown variable." } });
    expect(screen.getByText("Unknown variable.")).toBeTruthy();
  });
});

describe("the draft output step: disabled", () => {
  it("switches every control off while a submit is under way", () => {
    step({ disabled: true });
    expect(screen.getByRole("button", { name: "Choose output variables" }).matches(":disabled")).toBe(true);
    expect(screen.getByRole("checkbox", { name: /post-processing/i }).matches(":disabled")).toBe(true);
  });
});

describe("the draft output step: a long list of output variables", () => {
  const all = () => manyVariables().simulation.outputVariables.map((v) => v.name);
  const long = (variables = all()) => ({
    ctx: { dataset: manyVariables(), snapshotState: "found" } as DraftContext,
    parameters: { ...PARAMETERS, variables },
  });

  it("has a search box, Select all and Clear, and the summary says how much is selected", () => {
    step(long());
    openVariables();
    expect(screen.getByRole("searchbox", { name: "Search output variables" })).toBeTruthy();
    expect(screen.getByText("All 13 variables")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Select all" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy();
  });

  it("has none of them for a short list, which is just the checkboxes", () => {
    step();
    openVariables();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByText("Other variables")).toBeNull();
    expect(variableBoxes()).toHaveLength(3);
  });

  it("groups the names that share a base, and the rest follow as other variables", () => {
    step(long());
    openVariables();
    const group = (name: RegExp) => screen.getByRole("checkbox", { name });
    expect(group(/^runoff: all 3 variables/)).toBeTruthy();
    expect(group(/^discharge: all 2 variables/)).toBeTruthy();
    expect(group(/^soilMoist: all 2 variables/)).toBeTruthy();
    expect(group(/^grndWater: all 2 variables/)).toBeTruthy();
    expect(screen.getByText("Other variables")).toBeTruthy();
  });

  it("ticks and unticks a whole group, in the snapshot's order", () => {
    const { onParametersChange } = step(long(["discharge"]));
    openVariables();
    fireEvent.click(screen.getByRole("checkbox", { name: /^runoff: all 3 variables/ }));
    expect(onParametersChange).toHaveBeenLastCalledWith({
      ...PARAMETERS,
      variables: ["runoff", "runoff_ps", "runoff_pu", "discharge"],
    });
  });

  it("clears everything, and selects everything", () => {
    const { onParametersChange } = step(long(["discharge"]));
    openVariables();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, variables: all() });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, variables: [] });
  });

  it("filters by name or title, and then Select and Clear act on the matches only", () => {
    const { onParametersChange } = step(long(["streamAge"]));
    openVariables();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search output variables" }), {
      target: { value: "soil" },
    });
    expect(screen.queryByRole("checkbox", { name: "runoff" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "soilMoist_ps" })).toBeTruthy();
    // The count is of the draft, not of the matches.
    expect(screen.getByText("1 of 13 variables")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Select shown" }));
    expect(onParametersChange).toHaveBeenLastCalledWith({
      ...PARAMETERS,
      variables: ["soilMoist", "soilMoist_ps", "streamAge"],
    });
  });

  it("says when nothing matches", () => {
    step(long());
    openVariables();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search output variables" }), {
      target: { value: "zzz" },
    });
    expect(screen.getByText(/No variable matches/)).toBeTruthy();
  });
});

describe("the draft output step: the Post-processing choice", () => {
  const CHECKBOX = "Run post-processing after the simulation";
  const box = () => screen.getByRole("checkbox", { name: CHECKBOX }) as HTMLInputElement;
  const climatologyDataset = fakeDataset({
    ...dataset,
    postProcessing: "climatology",
  });

  it("is a switch to look at and a checkbox to everything else: one input with its own label, and a track hidden from assistive technology", () => {
    step();
    const input = box();
    expect(input.type).toBe("checkbox");
    expect(screen.getByLabelText(CHECKBOX)).toBe(input);
    expect(input.nextElementSibling?.getAttribute("aria-hidden")).toBe("true");
  });

  it("is one checkbox, unchecked when the snapshot's own is standard and the draft has none", () => {
    step({ ctx: { dataset: fakeDataset({ ...dataset, postProcessing: "standard" }), snapshotState: "found" } });
    expect(screen.getAllByRole("checkbox", { name: CHECKBOX })).toHaveLength(1);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(box().checked).toBe(false);
  });

  it("is checked for the snapshot's climatology, and unchecked when the init could not be read", () => {
    const { unmount } = step({ ctx: { dataset: climatologyDataset, snapshotState: "found" } });
    expect(box().checked).toBe(true);
    unmount();
    const unread = step({ ctx: { dataset: fakeDataset({ ...dataset, postProcessing: null, postProcessingSettings: null }), snapshotState: "found" } });
    expect(box().checked).toBe(false);
    expect(box().disabled).toBe(false);
    expect(screen.getByText("What it writes depends on the snapshot's init, which could not be read just now.")).toBeTruthy();
    unread.unmount();
    step({ ctx: NO_SNAPSHOT });
    expect(box().checked).toBe(false);
  });

  it("shows the draft's own choice over the snapshot's", () => {
    step({
      ctx: { dataset: climatologyDataset, snapshotState: "found" },
      parameters: { ...PARAMETERS, post_processing: "standard" },
    });
    expect(box().checked).toBe(false);
    cleanup();
    step({ parameters: { ...PARAMETERS, post_processing: "climatology" } });
    expect(box().checked).toBe(true);
  });

  it("reports the toggled value whole, even the snapshot's own, and changes nothing else", () => {
    const first = step();
    fireEvent.click(box());
    expect(first.onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, post_processing: "climatology" });
    first.unmount();
    // On a climatology snapshot, unchecking stores standard.
    const second = step({ ctx: { dataset: climatologyDataset, snapshotState: "found" } });
    fireEvent.click(box());
    expect(second.onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, post_processing: "standard" });
  });

  it("says what post-processing writes: the file count (variables chosen x 3) and the measurement", () => {
    const { unmount } = step();
    expect(
      screen.getByText("Writes daily, monthly and yearly climatologies of each output variable (9 files).")
    ).toBeTruthy();
    expect(
      screen.getByText(/Measured on this snapshot's reference period at 16 cores: about 45 min on top of the run time/)
    ).toBeTruthy();
    expect(screen.queryByText(/CONUS/)).toBeNull();
    unmount();
    step({ parameters: { ...PARAMETERS, variables: ["runoff"] } });
    expect(screen.getByText(/\(3 files\)/)).toBeTruthy();
  });

  it("leaves the count out when no variable is chosen", () => {
    step({ parameters: { ...PARAMETERS, variables: [] } });
    expect(screen.getByText("Writes daily, monthly and yearly climatologies of each output variable.")).toBeTruthy();
  });

  it.each([
    [
      "multi-year climatologies",
      { multiYear: { start: 2001, step: 2 } },
      "Writes daily, monthly and yearly climatologies of each output variable (9 files) and yearly climatologies over 2-year periods from 2001.",
    ],
    [
      "polygon aggregates",
      { polygonAggregation: true },
      "Writes daily, monthly and yearly climatologies of each output variable (9 files) and aggregates over polygons.",
    ],
    [
      "all three",
      { multiYear: { start: 1990, step: 5 }, polygonAggregation: true },
      "Writes daily, monthly and yearly climatologies of each output variable (9 files), yearly climatologies over 5-year periods from 1990 and aggregates over polygons.",
    ],
    [
      "polygons only (climatology off)",
      { climatology: false, polygonAggregation: true },
      "Writes aggregates over polygons.",
    ],
    [
      "polygons only (temporal aggregation off)",
      { temporalAggregation: false, polygonAggregation: true },
      "Writes aggregates over polygons.",
    ],
    [
      "no multi-year without climatology",
      { climatology: false, multiYear: { start: 2001, step: 2 } },
      "This snapshot's init sets nothing for post-processing to write, so running it produces nothing.",
    ],
    [
      "nothing",
      { climatology: false },
      "This snapshot's init sets nothing for post-processing to write, so running it produces nothing.",
    ],
  ] as [string, Partial<PostProcessingSettings>, string][])("describes %s from the snapshot's init", (_label, changes, line) => {
    step({
      ctx: { dataset: fakeDataset({ ...dataset, postProcessingSettings: { ...SETTINGS, ...changes } }), snapshotState: "found" },
    });
    expect(screen.getByText(line)).toBeTruthy();
  });

  describe("the read-only list of what the init sets", () => {
    const dlElement = () => {
      const dl = screen.getByText("Set in this snapshot's init").parentElement!.querySelector("dl");
      if (!dl) throw new Error("no list");
      return dl;
    };
    const list = () => within(dlElement());
    /** The dt/dd pairs as [label + key, value + note] texts, in order. */
    const rows = () => {
      return Array.from(dlElement().querySelectorAll("dt")).map((dt) => [
        dt.textContent,
        dt.nextElementSibling?.textContent,
      ]);
    };
    const withSettings = (changes: Partial<PostProcessingSettings>, extra: Partial<Dataset> = {}) =>
      step({
        ctx: {
          dataset: fakeDataset({ ...dataset, ...extra, postProcessingSettings: { ...SETTINGS, ...changes } }),
          snapshotState: "found",
        },
      });

    it("lists each setting with its init key, in order, for a plain init", () => {
      withSettings({});
      expect(rows()).toEqual([
        ["Run after the simulationRun", "On"],
        ["Temporal aggregationTemporal_Aggregation", "On"],
        ["ClimatologyClimatology", "On (default)"],
        ["Multi-year climatologyTA_multi_year_start, TA_multi_year_timestep", "Not set"],
        ["Polygon aggregationPolygon_Aggregation", "Not set"],
        ["ForksForks", "8A run that post-processes uses the simulation's cores instead."],
      ]);
    });

    it("shows v1_Global_tracking.init: run off, temporal aggregation on, nothing else set", () => {
      withSettings({ run: false });
      const [run, temporal, climatology, multiYear, polygon] = rows();
      expect(run[1]).toBe("Off");
      expect(temporal[1]).toBe("On");
      expect(climatology[1]).toBe("On (default)");
      expect(multiYear[1]).toBe("Not set");
      expect(polygon[1]).toBe("Not set");
    });

    it("shows init_files_wbm_test.init: the multi-year pair and 4 forks, no default marker when Climatology is stated", () => {
      withSettings({ multiYear: { start: 2001, step: 2 }, forks: 4, climatologyDefault: false });
      const r = rows();
      expect(r[2][1]).toBe("On");
      expect(r[3][1]).toBe("Every 2 years from 2001");
      expect(r[5][1]).toMatch(/^4/);
      expect(screen.queryByText(/No effect/)).toBeNull();
    });

    it("says one year, and a missing Forks falls back to WBM's default", () => {
      withSettings({ multiYear: { start: 1990, step: 1 }, forks: null });
      expect(list().getByText("Every 1 year from 1990")).toBeTruthy();
      expect(list().getByText("Not set (WBM's default is 8)")).toBeTruthy();
    });

    it("says a set polygon aggregation is Set", () => {
      withSettings({ polygonAggregation: true });
      expect(list().getByText("Set")).toBeTruthy();
    });

    it("marks climatology and multi-year as without effect when temporal aggregation is off", () => {
      withSettings({ temporalAggregation: false, multiYear: { start: 2001, step: 2 } });
      const r = rows();
      expect(r[1][1]).toBe("Off");
      expect(r[2][1]).toBe("On (default)No effect: temporal aggregation is off.");
      expect(r[3][1]).toBe("Every 2 years from 2001No effect: temporal aggregation is off.");
    });

    it("marks multi-year as without effect when climatology is off, and says nothing about the off climatology itself", () => {
      withSettings({ climatology: false, climatologyDefault: false, multiYear: { start: 2001, step: 2 } });
      const r = rows();
      expect(r[2][1]).toBe("Off");
      expect(r[3][1]).toBe("Every 2 years from 2001No effect: climatology is off.");
    });

    it("does not note an unset multi-year pair", () => {
      withSettings({ temporalAggregation: false });
      expect(rows()[3][1]).toBe("Not set");
    });

    it("is shown while the checkbox is disabled", () => {
      withSettings({}, { climatologyAvailable: false });
      expect(box().disabled).toBe(true);
      expect(rows()).toHaveLength(6);
    });

    it("puts each value in a pill, green for what the init switches on", () => {
      withSettings({ run: false });
      const pills = (text: string) => list().getAllByText(text);
      expect(pills("Off")[0].className).toContain("bg-muted");
      expect(pills("On")[0].className).toContain("bg-success/10");
      expect(pills("On (default)")[0].className).toContain("bg-success/10");
      expect(pills("Not set")[0].className).toContain("bg-muted");
    });

    it("has nothing to edit", () => {
      withSettings({});
      expect(dlElement().querySelectorAll("input, select, textarea, button")).toHaveLength(0);
      expect(dlElement().getAttribute("aria-labelledby")).toBe(screen.getByText("Set in this snapshot's init").id);
    });

    it("is absent when the init has no block, or could not be read", () => {
      const none = step({
        ctx: { dataset: fakeDataset({ ...dataset, postProcessing: "none", postProcessingSettings: null }), snapshotState: "found" },
      });
      expect(screen.queryByText("Set in this snapshot's init")).toBeNull();
      none.unmount();
      step({
        ctx: { dataset: fakeDataset({ ...dataset, postProcessing: null, postProcessingSettings: null }), snapshotState: "found" },
      });
      expect(screen.queryByText("Set in this snapshot's init")).toBeNull();
    });
  });

  it("is disabled, with one line, for a snapshot whose init has no post-processing settings", () => {
    step({
      ctx: {
        dataset: fakeDataset({ ...dataset, postProcessing: "none", postProcessingSettings: null }),
        snapshotState: "found",
      },
    });
    expect(box().disabled).toBe(true);
    expect(box().checked).toBe(false);
    expect(screen.getByText("This snapshot's init has no post-processing settings.")).toBeTruthy();
    expect(screen.queryByText(/^Writes /)).toBeNull();
  });

  it.each([
    ["false", false],
    ["absent", undefined],
  ])("disables the checkbox, still saying what it would write, while climatologyAvailable is %s", (_label, available) => {
    step({ ctx: { dataset: fakeDataset({ ...dataset, climatologyAvailable: available }), snapshotState: "found" } });
    expect(box().disabled).toBe(true);
    expect(box().checked).toBe(false);
    // The pill beside the label says it, and the line says why.
    const pill = screen.getByText("Not available yet");
    expect(pill.closest("label")).toBeNull();
    expect(box().getAttribute("aria-describedby")).toContain(pill.id);
    const why = screen.getByText(
      "WBM's post-processing time grows with a snapshot's size and period, and the gateway does not plan for it yet."
    );
    expect(screen.getByText(/^Writes /)).toBeTruthy();
    expect(screen.queryByText(/Measured on this snapshot/)).toBeNull();
    expect(box().getAttribute("aria-describedby")).toContain(why.parentElement!.id);
  });

  it("lets a stored climatology be unchecked while it is off", () => {
    const view = step({
      ctx: { dataset: fakeDataset({ ...dataset, climatologyAvailable: false }), snapshotState: "found" },
      parameters: { ...PARAMETERS, post_processing: "climatology" },
    });
    expect(box().disabled).toBe(false);
    fireEvent.click(box());
    expect(view.onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, post_processing: "standard" });
  });

  it("shows a stored climatology checked while it is off, with the server's refusal on the field", () => {
    step({
      ctx: { dataset: fakeDataset({ ...dataset, climatologyAvailable: false }), snapshotState: "found" },
      parameters: { ...PARAMETERS, post_processing: "climatology" },
      serverErrors: { postProcessing: "Climatology is not available yet." },
    });
    expect(box().checked).toBe(true);
    const error = screen.getByText("Climatology is not available yet.");
    expect(box().getAttribute("aria-describedby")).toContain(error.id);
  });

  it("shows what the server said about it, tied to the checkbox", () => {
    step({ serverErrors: { postProcessing: "Not for this snapshot." } });
    expect(box().getAttribute("aria-describedby")).toContain(screen.getByText("Not for this snapshot.").id);
  });

  it("is marked for the wizard's focus, and switched off while a submit is under way", () => {
    const { unmount } = step();
    expect(box().getAttribute("data-draft-field")).toBe("postProcessing");
    unmount();
    step({ disabled: true });
    expect(box().matches(":disabled")).toBe(true);
  });
});

describe("the draft output step: the tracking group of the tree, and what moved", () => {
  /** The outputs group as the backend serves it: the source-water process (on) holding the polygon pair. */
  function outputsTree(): ModelParametersState {
    const data = fakeDataTree();
    const fields = data.groups
      .flatMap((g) => (g.kind === "group" ? g.children : []))
      .filter((n): n is ParamField => n.kind === "field" && n.path.startsWith("Runoff_mask.") && n.path !== "Runoff_mask.basinIDFile");
    const mod: ParamModule = {
      kind: "module",
      key: "source_water_by_land_area",
      name: "Source water tracking by land area",
      doc: null,
      tier: "basic",
      path: "Runoff_mask",
      state: "on",
      switch_off: true,
      switch_on: false,
      switch_on_reason: null,
      candidates: null,
      children: fields,
    };
    return {
      status: "ready",
      tree: {
        code_version: "23.9.0",
        groups: [
          {
            kind: "group",
            key: "outputs",
            label: "Outputs",
            doc: null,
            tier: "basic",
            children: [{ kind: "group", key: "tracking", label: "Tracking", doc: null, tier: "basic", children: [mod] }],
          },
        ],
      },
    };
  }
  const TREE = outputsTree();
  const select = (path: string) =>
    within(document.querySelector<HTMLElement>(`[data-param-path="${path}"]`)!).getByRole("combobox") as HTMLSelectElement;

  it("has a heading of its own and a Help button, and no name, period or datasets", () => {
    step({ modelParameters: TREE });
    const heading = screen.getByRole("heading", { level: 2, name: "Outputs" });
    expect(heading.id).toBe("draft-step-outputs-heading");
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(screen.queryByRole("heading", { name: "Datasets" })).toBeNull();
    expect(screen.queryByText("Climate forcing")).toBeNull();
    expect(screen.queryByText("Precipitation")).toBeNull();
    expect(screen.queryByText("Wyoming 5 arc-minute")).toBeNull();
  });

  it("puts the tracking group after post-processing, and nothing of the other steps", () => {
    step({ modelParameters: TREE });
    const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual(["Output variables", "Post-processing", "Tracking"]);
  });

  it("shows the polygon pair on the process's card, and choosing one file chooses its partner too", () => {
    const { onParametersChange } = step({ modelParameters: TREE });
    fireEvent.click(screen.getByRole("button", { name: "Show settings of Source water tracking by land area" }));
    expect(select("Runoff_mask.maskFile").value).toBe(MASK_STATE);
    expect(document.querySelector('[data-dataset-path="Runoff_mask.attFile"]')).toBeNull();
    fireEvent.change(select("Runoff_mask.maskFile"), { target: { value: MASK_OTHER } });
    expect(onParametersChange).toHaveBeenCalledWith({
      ...PARAMETERS,
      custom_params: { "Runoff_mask.maskFile": MASK_OTHER, "Runoff_mask.attFile": TABLE_OTHER },
    });
  });

  it("calls the pair changed when only its table is, and resets both", () => {
    const { onParametersChange } = step({
      modelParameters: TREE,
      parameters: { ...PARAMETERS, custom_params: { "Runoff_mask.attFile": TABLE_OTHER } },
    });
    const row = document.querySelector<HTMLElement>('[data-param-path="Runoff_mask.attFile"]')!;
    expect(within(row).getByText("Changed")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Reset Polygon attribute file" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("draws nothing of the tree when it has no outputs group, or was not given", () => {
    step({ modelParameters: PARAMETER_TREE });
    expect(screen.queryByRole("heading", { name: "Tracking" })).toBeNull();
    cleanup();
    step();
    expect(screen.queryByRole("heading", { name: "Tracking" })).toBeNull();
  });

  it("shows what the server said about the polygons", () => {
    step({ modelParameters: TREE, customErrors: { "Runoff_mask.attFile": "The table does not match the raster." } });
    const row = document.querySelector<HTMLElement>('[data-param-path="Runoff_mask.attFile"]')!;
    expect(within(row).getByText("The table does not match the raster.")).toBeTruthy();
  });

  it("lists the processes the output variables turn on, On or Off, with no switch", () => {
    const tree = outputsTree();
    if (tree.status !== "ready") throw new Error("ready");
    tree.tree.derived_modules = [
      { key: "water_age", name: "Water age", doc: null, on_if: { output_match: "^streamAge$" } },
      { key: "primary_source_tracking", name: "Primary water source tracking", doc: null, on_if: { output_suffix: ["_ps"] } },
    ];
    step({ modelParameters: tree });
    const derived = document.querySelector("[data-derived-modules]") as HTMLElement;
    expect(within(derived).getByText("Turned on by output variables")).toBeTruthy();
    expect(within(derived).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Water ageOn",
      "Primary water source trackingOff",
    ]);
    expect(within(derived).queryByRole("switch")).toBeNull();
  });
});
