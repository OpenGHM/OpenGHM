import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { JobParameters } from "@/lib/jobs/types";

import { DraftTreeStep } from "@/components/workspace/draft-tree-step";
import { ShowAdvancedProvider } from "@/components/workspace/settings-advanced";
import { RevealProvider, type RevealRequest } from "@/components/workspace/settings-reveal";
import type { DraftContext } from "@/lib/workspace/draft-state";
import {
  CLIMATE_A,
  FORK_PRECIP_INIT,
  fakeChoice,
  fakeForkTree,
  fakeParamField,
  fakeStepTree,
} from "@/lib/workspace/fixtures";
import type { ModelParameters, ParamModule } from "@/lib/workspace/model-parameters";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

afterEach(cleanup);

const CTX: DraftContext = { dataset: null, snapshotState: "unavailable" };
const PARAMETER_TREE: ModelParametersState = { status: "ready", tree: fakeStepTree() };

const PARAMETERS: JobParameters = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge", "runoff", "streamAge"],
  custom_params: null,
};

/** The page's own state, which the step reads: Show advanced (`useShowAdvanced`) and the latest request to bring a key
 *  into view (`useRevealRequest`). */
interface Page {
  advanced?: boolean;
  reveal?: RevealRequest | null;
}

function onPage(page: Page, node: React.ReactNode) {
  return (
    <ShowAdvancedProvider value={{ showAdvanced: page.advanced ?? false, setShowAdvanced: () => {} }}>
      <RevealProvider value={page.reveal ?? null}>{node}</RevealProvider>
    </ShowAdvancedProvider>
  );
}

function step(props: Partial<React.ComponentProps<typeof DraftTreeStep>> = {}, page: Page = {}) {
  const onParametersChange = vi.fn();
  const draw = (p: Page) =>
    onPage(
      p,
      <DraftTreeStep
        step="land"
        ctx={CTX}
        datasetId="snap-1"
        parameters={PARAMETERS}
        modelInputIds={null}
        onParametersChange={onParametersChange}
        {...props}
      />
    );
  const view = render(draw(page));
  return { onParametersChange, ...view, onPageChange: (next: Page) => view.rerender(draw(next)) };
}

const marked = (field: string) => document.querySelector(`[data-draft-field="${field}"]`) as HTMLElement | null;
/** What the section does not draw as a row is behind "More settings in this section". */
const openMore = () => fireEvent.click(screen.getByRole("button", { name: "More settings in this section" }));
const apply = () => fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));

describe("a draft step that is a tree group: what is on it", () => {
  it("has the heading of the step, and nothing of the other steps", () => {
    step({ modelParameters: PARAMETER_TREE });
    const heading = screen.getByRole("heading", { level: 2, name: "Land surface and soil" });
    expect(heading.id).toBe("draft-step-land-heading");
    expect(heading.getAttribute("tabindex")).toBe("-1");
    for (const label of ["Start", "End", "Name", "Cores"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Compute" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Output variables" })).toBeNull();
  });

  it("draws the parameters a researcher looks for first as rows, and the rest as cards under More settings", () => {
    step({ modelParameters: PARAMETER_TREE });
    const rows = screen.getByRole("list", { name: "Land surface and soil settings" });
    expect(within(rows).getByRole("button", { name: "Change Infiltration method" })).toBeTruthy();
    // closed: nothing of the rest can be tabbed into
    const more = screen.getByRole("button", { name: "More settings in this section" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText("Soil moisture drying coefficient")).toBeNull();
    expect(screen.queryByRole("switch", { name: "Runoff from Glaciated Areas" })).toBeNull();
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Soil moisture drying coefficient")).toBeTruthy();
    // the row is not drawn a second time
    expect(screen.queryByLabelText("Infiltration method")).toBeNull();
  });

  it("opens More settings when the page asks to bring one of its keys into view, once per request", () => {
    const { onPageChange } = step({ modelParameters: PARAMETER_TREE });
    const more = () => screen.getByRole("button", { name: "More settings in this section" });
    expect(more().getAttribute("aria-expanded")).toBe("false");
    // a key that is a row of its own is not in More settings: nothing opens
    onPageChange({ reveal: { path: "wbmParam.Infiltration", tick: 1 } });
    expect(more().getAttribute("aria-expanded")).toBe("false");
    onPageChange({ reveal: { path: "wbmParam.alpha", tick: 2 } });
    expect(more().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Soil moisture drying coefficient")).toBeTruthy();
    // the person's own click decides after that, and the same request does not open it again
    fireEvent.click(more());
    expect(more().getAttribute("aria-expanded")).toBe("false");
    onPageChange({ reveal: { path: "wbmParam.alpha", tick: 2 } });
    expect(more().getAttribute("aria-expanded")).toBe("false");
    // a new request for the same key counts
    onPageChange({ reveal: { path: "wbmParam.alpha", tick: 3 } });
    expect(more().getAttribute("aria-expanded")).toBe("true");
  });

  it("says a row is changed (was ...) once the draft changes it", () => {
    step({ modelParameters: PARAMETER_TREE, parameters: { ...PARAMETERS, custom_params: { "wbmParam.Infiltration": "HBV" } } });
    expect(screen.getByRole("button", { name: "Change Infiltration method" })).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Land surface and soil settings" })).getByText(/^was /)).toBeTruthy();
  });

  it("writes a method from its drawer into custom_params on Apply, and Reset takes it out", () => {
    const first = step({ modelParameters: PARAMETER_TREE }, { advanced: true });
    fireEvent.click(screen.getByRole("button", { name: "Change Infiltration method" }));
    fireEvent.click(screen.getByRole("radio", { name: /HBV/ }));
    expect(first.onParametersChange).not.toHaveBeenCalled();
    apply();
    expect(first.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { "wbmParam.Infiltration": "HBV" } });
    first.unmount();
    const second = step({ modelParameters: PARAMETER_TREE, parameters: { ...PARAMETERS, custom_params: { "wbmParam.Infiltration": "HBV" } } });
    fireEvent.click(screen.getByRole("button", { name: "Reset Infiltration method" }));
    expect(second.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("draws a card for each group of the step, in the tree's order, with the processes inside", () => {
    step({ modelParameters: PARAMETER_TREE });
    openMore();
    const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual(["Soil moisture and runoff", "Glaciers"]);
    const card = screen.getByRole("heading", { level: 3, name: "Glaciers" }).closest("section")!;
    const toggle = within(card).getByRole("switch", { name: "Runoff from Glaciated Areas" }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
  });

  it("leaves out the groups of the other steps, the spin-up among them", () => {
    step({ modelParameters: PARAMETER_TREE });
    expect(screen.queryByLabelText("Spin-up loops")).toBeNull();
    expect(screen.queryByText(/Spin-up/)).toBeNull();
    expect(screen.queryByLabelText("Run description")).toBeNull();
  });

  it("draws nothing of the tree when none was given", () => {
    step();
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
    expect(screen.queryByLabelText("Soil moisture drying coefficient")).toBeNull();
  });

  it("draws nothing for a step the tree has no group for", () => {
    const tree = fakeStepTree();
    step({ modelParameters: { status: "ready", tree: { ...tree, groups: tree.groups.filter((g) => g.kind !== "group" || g.key !== "land") } } });
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
  });

  it("shows a skeleton while the tree loads", () => {
    step({ modelParameters: { status: "loading" } });
    expect(screen.getByText("Loading the parameters…")).toBeTruthy();
  });

  it("marks the parameters for an Edit link: the group a Fix link focuses", () => {
    step({ modelParameters: PARAMETER_TREE });
    openMore();
    expect(marked("custom")).toBeTruthy();
    expect(marked("custom")!.contains(screen.getByLabelText("Soil moisture drying coefficient"))).toBe(true);
  });
});

describe("a draft step that is a tree group: parameters", () => {
  it("counts what the draft changes in this step for Reset all, not the other steps", () => {
    step({
      modelParameters: PARAMETER_TREE,
      parameters: {
        ...PARAMETERS,
        custom_params: { "wbmParam.alpha": "7", Glaciers: "", "Spinup.Loops": "2" },
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));
    expect(within(screen.getByRole("alertdialog")).getByText(/2 changes will be removed/)).toBeTruthy();
  });

  it("writes a changed value into custom_params with the rest of the parameters, and a reset takes it out", () => {
    const first = step({ modelParameters: PARAMETER_TREE });
    openMore();
    fireEvent.change(screen.getByLabelText("Soil moisture drying coefficient"), { target: { value: "7" } });
    expect(first.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { "wbmParam.alpha": "7" } });
    first.unmount();

    const second = step({
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { "wbmParam.alpha": "7" } },
    });
    // a change opens the disclosure by itself
    expect(screen.getByRole("button", { name: "More settings in this section" }).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Reset Soil moisture drying coefficient" }));
    expect(second.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("resets every parameter of this step and no other step's, after asking", () => {
    const { onParametersChange } = step({
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { "wbmParam.alpha": "7", "Spinup.Loops": "2" } },
    });
    fireEvent.click(screen.getByRole("button", { name: /Reset all/ }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Reset all" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { "Spinup.Loops": "2" }, forks: null });
  });

  it("writes a dataset's copy into forks with the rest of the parameters, and a reset takes it out", () => {
    // a dataset the repository offers no choice for is no row (and with no row in the section, no disclosure)
    const forkTree: ModelParametersState = { status: "ready", tree: fakeForkTree() };
    const first = step({ step: "climate", modelParameters: forkTree });
    fireEvent.click(screen.getByRole("button", { name: "Edit dataset merra2_prectotcorr_d.init" }));
    fireEvent.change(screen.getByLabelText("Var_Scale"), { target: { value: "95040" } });
    const copy = { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "95040" } };
    expect(first.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null, forks: [copy] });
    first.unmount();

    const second = step({ step: "climate", modelParameters: forkTree, parameters: { ...PARAMETERS, forks: [copy] } });
    fireEvent.click(screen.getByRole("button", { name: "Reset Primary dataset" }));
    expect(second.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null, forks: null });
  });

  it("shows the backend's messages at the fields, and the message for the whole set", () => {
    // a message opens the disclosure it is in
    step({
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { "wbmParam.alpha": "abc" } },
      customErrors: { "wbmParam.alpha": "Enter a number." },
      customError: "Some model parameters are not valid.",
    });
    expect(screen.getByText("Some model parameters are not valid.")).toBeTruthy();
    expect(screen.getByLabelText("Soil moisture drying coefficient").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Enter a number.")).toBeTruthy();
  });

  it("leaves a message about another step's key to that step", () => {
    step({
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "x" } },
      customErrors: { "Spinup.Loops": "Enter a whole number." },
    });
    expect(screen.queryByText("Enter a whole number.")).toBeNull();
  });

  it("says so when the tree could not be read, with a retry on an error", () => {
    const retry = vi.fn();
    step({ modelParameters: { status: "unavailable" } });
    expect(screen.getByText(/parameters can't be shown right now/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    cleanup();
    step({ modelParameters: { status: "error", message: "Could not load." }, onRetryModelParameters: retry });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("switches its controls off while a submit is under way", () => {
    step({
      disabled: true,
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { "wbmParam.alpha": "7" } },
    });
    expect(screen.getByRole("button", { name: "Change Infiltration method" }).matches(":disabled")).toBe(true);
    expect(screen.getByRole("switch", { name: "Runoff from Glaciated Areas" }).matches(":disabled")).toBe(true);
    expect(screen.getByLabelText("Soil moisture drying coefficient").matches(":disabled")).toBe(true);
  });
});

describe("a draft step that is a tree group: processes", () => {
  it("switches a process off with an empty value", () => {
    const { onParametersChange } = step({ modelParameters: PARAMETER_TREE });
    openMore();
    fireEvent.click(screen.getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { Glaciers: "" } });
  });

  it("switches it back on with a reset", () => {
    const { onParametersChange } = step({
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { Glaciers: "" } },
    });
    expect(screen.getByText("Switched off")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("shows the backend's message at a process", () => {
    step({
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { Glaciers: "" } },
      customErrors: { Glaciers: "Glaciers can't be switched off here." },
    });
    expect(screen.getByText("Glaciers can't be switched off here.")).toBeTruthy();
  });
});

// ---- the Water use step: its processes and the unavailable ones in one line ----------------------------------

const mod = (key: string, name: string, path: string, over: Partial<ParamModule> = {}): ParamModule => ({
  kind: "module",
  key,
  name,
  doc: null,
  tier: "basic",
  path,
  state: "off",
  switch_off: false,
  switch_on: false,
  switch_on_reason: null,
  unlocks_outputs: [],
  children: [],
  ...over,
});

const WATER_USE_TREE: ModelParameters = {
  code_version: "23.9.0",
  groups: [
    {
      kind: "group",
      key: "water_use",
      label: "Water use",
      doc: null,
      tier: "basic",
      children: [
        mod("inter_basin_transfers", "Inter-basin transfers", "ConnectivityNetwork", {
          tier: "advanced",
          switch_on_reason: "It needs a transfer file, which the model input does not have.",
        }),
        mod("reservoirs", "Reservoirs", "Reservoirs", {
          tier: "advanced",
          state: "on",
          switch_off: true,
          children: [fakeParamField("Reservoirs.search_dist", { label: "Search distance", current: "5" })],
        }),
        mod("water_demand", "Water demand", "WaterDemand", { tier: "advanced", switch_on: true }),
        mod("irrigated_crops", "Irrigation", "Irrigation", {
          state: "on",
          switch_off: true,
          unlocks_outputs: ["irrigationGross"],
        }),
        mod("glaciated_area_runoff", "Runoff from Glaciated Areas", "Glaciers"),
      ],
    },
  ],
};

function waterUseStep(initial: Partial<JobParameters> = {}, page: Page = {}) {
  const seen = vi.fn();
  function Harness() {
    const [parameters, setParameters] = useState<JobParameters>({ ...PARAMETERS, variables: ["discharge"], ...initial });
    return (
      <DraftTreeStep
        step="water_use"
        ctx={CTX}
        datasetId="snap-1"
        parameters={parameters}
        modelInputIds={null}
        modelParameters={{ status: "ready", tree: WATER_USE_TREE }}
        onParametersChange={(next) => {
          seen(next);
          setParameters(next);
        }}
      />
    );
  }
  render(onPage(page, <Harness />));
  return { seen, section: document.body };
}

describe("the Water use step lists its processes", () => {
  it("keeps the advanced-tier processes behind Show advanced, with their settings behind Show settings", () => {
    const closed = waterUseStep();
    expect(within(closed.section).getByRole("switch", { name: "Irrigation" })).toBeTruthy();
    expect(within(closed.section).queryByRole("switch", { name: "Reservoirs" })).toBeNull();
    cleanup();
    const { section } = waterUseStep({}, { advanced: true });
    for (const name of ["Reservoirs", "Water demand"]) expect(within(section).getByRole("switch", { name })).toBeTruthy();
    expect(within(section).queryByLabelText("Search distance")).toBeNull();
    fireEvent.click(within(section).getByRole("button", { name: /^Show settings of Reservoirs/ }));
    expect(within(section).getByLabelText("Search distance")).toBeTruthy();
  });

  it("gathers the processes that cannot be switched on in one line at the end, with the reason of each", () => {
    const { section } = waterUseStep({}, { advanced: true });
    const line = within(section).getByRole("button", { name: "2 processes aren't available for this snapshot" });
    // not rows of their own, and no switch
    expect(within(section).queryByRole("switch", { name: "Inter-basin transfers" })).toBeNull();
    expect(within(section).queryByText("It needs a transfer file, which the model input does not have.")).toBeNull();
    fireEvent.click(line);
    expect(within(section).getByText("Inter-basin transfers")).toBeTruthy();
    expect(within(section).getByText("It needs a transfer file, which the model input does not have.")).toBeTruthy();
    expect(within(section).getByText("Runoff from Glaciated Areas")).toBeTruthy();
    // a process that can be switched on keeps its switch, off
    expect((within(section).getByRole("switch", { name: "Water demand" }) as HTMLInputElement).checked).toBe(false);
  });

  it("does not list the output-variable processes here: they are on Outputs", () => {
    const { section } = waterUseStep({ variables: ["discharge", "streamAge"] });
    expect(section.querySelector("[data-derived-modules]")).toBeNull();
  });
});

// ---- a draft from a WBM code version: the climate step -----------------------------------------------------

describe("the Climate step of a draft from a WBM code version", () => {
  const CODE: DraftContext = {
    dataset: null,
    snapshotState: "found",
    code: { name: "wbm", version: "23.9.0", title: "WBM 23.9.0", variables: [] },
  };
  const CODE_PARAMETERS: JobParameters = { ...PARAMETERS, temporal_range_start: "", temporal_range_end: "", custom_params: null };

  function climateTree(): ModelParameters {
    const field = (path: string, sub: string) =>
      fakeParamField(path, {
        type: "dataset",
        editable: true,
        required: path === "MT_Precip.Primary",
        current: null,
        candidates: [fakeChoice(`/wbm/data/${path}.init`, CLIMATE_A, sub, { name: `${sub} A` })],
      });
    return {
      code_version: "23.9.0",
      groups: [
        {
          kind: "group",
          key: "climate",
          label: "Climate",
          doc: null,
          tier: "basic",
          children: [
            {
              kind: "group",
              key: "forcing",
              label: "Precipitation and temperature",
              doc: null,
              tier: "basic",
              children: [
                field("MT_Precip.Primary", "Precipitation"),
                {
                  kind: "group",
                  key: "air_temp",
                  label: "Air temperature",
                  doc: null,
                  tier: "basic",
                  children: [
                    field("MT_airT.Primary", "Mean daily air temperature"),
                    fakeParamField("MT_airT.airTmin", { type: "dataset", editable: false, current: null, candidates: null, label: "Minimum temperature dataset" }),
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
  }

  function code(props: Partial<React.ComponentProps<typeof DraftTreeStep>> = {}) {
    const onParametersChange = vi.fn();
    render(
      <DraftTreeStep
        step="climate"
        ctx={CODE}
        datasetId="code:wbm:23.9.0"
        parameters={CODE_PARAMETERS}
        modelInputIds={null}
        modelParameters={{ status: "ready", tree: climateTree() }}
        onParametersChange={onParametersChange}
        {...props}
      />
    );
    return { onParametersChange };
  }

  it("marks every empty required input and says what the checklist said about it", () => {
    code({ customErrors: { "MT_Precip.Primary": "Choose a precipitation dataset.", "MT_airT.Primary": "Choose an air temperature dataset." } });
    // the precipitation is required by the tree, the air temperature by what the checklist said
    expect(screen.getAllByText("Required")).toHaveLength(2);
    expect(screen.getByText("Choose a precipitation dataset.")).toBeTruthy();
    expect(screen.getByText("Choose an air temperature dataset.")).toBeTruthy();
    expect(screen.getByText("Daily or monthly, in mm.")).toBeTruthy();
  });

  it("writes the chosen dataset under the input's init key, with the picker", () => {
    const { onParametersChange } = code();
    fireEvent.click(screen.getByRole("button", { name: "Choose Precipitation" }));
    fireEvent.click(screen.getByRole("radio", { name: /Precipitation A/ }));
    expect(onParametersChange).not.toHaveBeenCalled();
    apply();
    expect(onParametersChange).toHaveBeenCalledOnce();
    expect(onParametersChange.mock.calls[0][0].custom_params).toEqual({ "MT_Precip.Primary": "/wbm/data/MT_Precip.Primary.init" });
  });

  it("shows a chosen input as its dataset, with no required mark and no snapshot to go back to", () => {
    code({ parameters: { ...CODE_PARAMETERS, custom_params: { "MT_Precip.Primary": "/wbm/data/MT_Precip.Primary.init" } }, modelInputIds: [CLIMATE_A.id] });
    expect(screen.queryByText("Required")).toBeNull();
    expect(screen.getByText("Precipitation A")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Reset Precipitation/ })).toBeNull();
  });

  it("does not offer minimum and maximum where no dataset is published, and shows only the mean's fields", () => {
    code();
    expect((screen.getByRole("button", { name: "Minimum & maximum" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/publishes no minimum or maximum/)).toBeTruthy();
    expect(screen.queryByText("Minimum air temperature")).toBeNull();
    expect(screen.getByRole("button", { name: "Choose Air temperature" })).toBeTruthy();
  });
});
