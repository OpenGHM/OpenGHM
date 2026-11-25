import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { JobParameters } from "@/lib/jobs/types";

import { DraftModelStep } from "@/components/workspace/draft-model-step";
import { FORK_PRECIP_INIT, fakeForkTree, fakeParamField, fakeStepTree } from "@/lib/workspace/fixtures";
import type { ModelParameters, ParamModule } from "@/lib/workspace/model-parameters";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

afterEach(cleanup);

const PARAMETER_TREE: ModelParametersState = { status: "ready", tree: fakeStepTree() };

const PARAMETERS: JobParameters = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge", "runoff", "streamAge"],
  custom_params: null,
};

function step(props: Partial<React.ComponentProps<typeof DraftModelStep>> = {}) {
  const onParametersChange = vi.fn();
  const view = render(
    <DraftModelStep
      datasetId="snap-1"
      parameters={PARAMETERS}
      serverErrors={{}}
      onParametersChange={onParametersChange}
      {...props}
    />
  );
  return { onParametersChange, ...view };
}

const marked = (field: string) => document.querySelector(`[data-draft-field="${field}"]`) as HTMLElement | null;

describe("the draft model step: what is on it", () => {
  it("has the heading of the step, and nothing of the other steps", () => {
    step({ modelParameters: PARAMETER_TREE });
    const heading = screen.getByRole("heading", { level: 2, name: "Model" });
    expect(heading.id).toBe("draft-step-model-heading");
    expect(heading.getAttribute("tabindex")).toBe("-1");
    for (const label of ["Start", "End", "Name", "Cores"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Compute" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Output variables" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Spin-up" })).toBeNull();
  });

  it("puts the Modules cards first, then the Model parameters section", () => {
    step({ modelParameters: PARAMETER_TREE });
    const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual(["Modules", "Model parameters"]);
  });

  it("shows each module as a card with its switch, on or off, outside the closed parameters", () => {
    step({ modelParameters: PARAMETER_TREE });
    // The parameters are closed, and the module is there all the same.
    expect(screen.queryByLabelText("Soil moisture drying coefficient")).toBeNull();
    const modules = screen.getByRole("heading", { level: 3, name: "Modules" }).closest("section")!;
    const toggle = within(modules).getByRole("switch", { name: "Runoff from Glaciated Areas" }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
  });

  it("does not repeat the modules or the spin-up in the parameter tree", () => {
    step({ modelParameters: PARAMETER_TREE });
    fireEvent.click(screen.getByRole("button", { name: "Edit model parameters" }));
    const parameters = screen.getByRole("heading", { level: 3, name: "Model parameters" }).closest("section")!;
    // One module row in the whole step, and it is not in the parameters section.
    expect(screen.getAllByRole("switch", { name: "Runoff from Glaciated Areas" })).toHaveLength(1);
    expect(within(parameters).queryByRole("switch", { name: "Runoff from Glaciated Areas" })).toBeNull();
    // The spin-up group, a group of Run, is not a card or a heading of the tree.
    fireEvent.click(within(parameters).getByRole("button", { name: /^Run/ }));
    expect(within(parameters).getByLabelText("Run description")).toBeTruthy();
    expect(within(parameters).queryByLabelText("Spin-up loops")).toBeNull();
    expect(within(parameters).queryByText(/Spin-up/)).toBeNull();
    expect(screen.queryByLabelText("Spin-up start")).toBeNull();
  });

  it("draws neither section when no tree was given", () => {
    step();
    expect(screen.queryByRole("heading", { name: "Modules" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Model parameters" })).toBeNull();
  });

  it("draws no Modules card when the tree has no modules group", () => {
    const tree = fakeStepTree();
    step({ modelParameters: { status: "ready", tree: { ...tree, groups: tree.groups.filter((g) => g.kind !== "group" || g.key !== "modules") } } });
    expect(screen.queryByRole("heading", { name: "Modules" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Model parameters" })).toBeTruthy();
  });

  it("shows a skeleton for the modules while the tree loads", () => {
    step({ modelParameters: { status: "loading" } });
    expect(screen.getByText("Loading the modules…")).toBeTruthy();
    expect(screen.getByText("Loading the parameters…")).toBeTruthy();
  });

  it("marks the model parameters for an Edit link: the button that opens them, and the modules", () => {
    step({ modelParameters: PARAMETER_TREE });
    expect(document.querySelector('[data-draft-reveals~="custom"]')).toBe(
      screen.getByRole("button", { name: "Edit model parameters" })
    );
    expect(marked("custom")).toBeTruthy();
  });
});

describe("the draft model step: what a submit refuses", () => {
  const subset = { north: 5, south: -5, east: 5, west: -5 };

  it("shows nothing about a spatial subset a draft does not have", () => {
    step();
    expect(screen.queryByText(/spatial subset/i)).toBeNull();
    expect(screen.queryByText(/Settings that can't run yet/)).toBeNull();
  });

  it("removes a stored spatial subset", () => {
    const { onParametersChange } = step({ parameters: { ...PARAMETERS, spatial_domain: subset } });
    expect(marked("spatial")).toBe(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByText(/remove it to submit/)).toBeTruthy();
    expect(screen.getByText("N5 S-5 E5 W-5")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, spatial_domain: null });
  });

  it("comes after the modules and the parameters, and lists no custom parameters", () => {
    step({
      parameters: { ...PARAMETERS, spatial_domain: subset, custom_params: { "wbmParam.alpha": "7" } },
      modelParameters: PARAMETER_TREE,
    });
    const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual(["Modules", "Model parameters", "Settings that can't run yet"]);
    expect(screen.queryByText(/custom parameters/i)).toBeNull();
  });

  it("shows what the server said about the subset", () => {
    step({ parameters: { ...PARAMETERS, spatial_domain: subset }, serverErrors: { spatial: "Not supported." } });
    expect(screen.getByText("Not supported.")).toBeTruthy();
  });
});

describe("the draft model step: model parameters", () => {
  it("has a Model parameters section, closed, that says how many it changes", () => {
    step({ modelParameters: PARAMETER_TREE });
    expect(screen.getByText("WBM 22.1.1 · No parameters changed")).toBeTruthy();
    expect(screen.queryByLabelText("Soil moisture drying coefficient")).toBeNull();
  });

  it("counts what the draft changes in the parameters, not the spin-up or the modules", () => {
    step({
      modelParameters: PARAMETER_TREE,
      parameters: {
        ...PARAMETERS,
        custom_params: { "wbmParam.alpha": "7", Glaciers: "", "Spinup.Loops": "2" },
      },
    });
    expect(screen.getByText("WBM 22.1.1 · 1 parameter changed")).toBeTruthy();
  });

  it("writes a changed value into custom_params with the rest of the parameters, and a reset takes it out", () => {
    const first = step({ modelParameters: PARAMETER_TREE });
    fireEvent.click(screen.getByRole("button", { name: "Edit model parameters" }));
    fireEvent.click(screen.getByRole("button", { name: /^WBM parameters/ }));
    fireEvent.change(screen.getByLabelText("Soil moisture drying coefficient"), { target: { value: "7" } });
    expect(first.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { "wbmParam.alpha": "7" } });
    first.unmount();

    const second = step({
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { "wbmParam.alpha": "7" } },
    });
    fireEvent.click(screen.getByRole("button", { name: "Edit model parameters" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset Soil moisture drying coefficient" }));
    expect(second.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("writes a dataset's copy into forks with the rest of the parameters, and a reset takes it out", () => {
    const forkTree: ModelParametersState = { status: "ready", tree: fakeForkTree() };
    const first = step({ modelParameters: forkTree });
    fireEvent.click(screen.getByRole("button", { name: "Edit model parameters" }));
    fireEvent.click(screen.getByRole("button", { name: /^Climate forcing/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit dataset merra2_prectotcorr_d.init" }));
    fireEvent.change(screen.getByLabelText("Var_Scale"), { target: { value: "95040" } });
    const copy = { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "95040" } };
    expect(first.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null, forks: [copy] });
    first.unmount();

    const second = step({ modelParameters: forkTree, parameters: { ...PARAMETERS, forks: [copy] } });
    fireEvent.click(screen.getByRole("button", { name: "Edit model parameters" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset Primary dataset" }));
    expect(second.onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null, forks: null });
  });

  it("shows the backend's messages at the fields, and the message for the whole set", () => {
    step({
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { "wbmParam.alpha": "abc" } },
      customErrors: { "wbmParam.alpha": "Enter a number." },
      serverErrors: { custom: "Some model parameters are not valid." },
    });
    expect(screen.getByText("Some model parameters are not valid.")).toBeTruthy();
    expect(screen.getByLabelText("Soil moisture drying coefficient").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Enter a number.")).toBeTruthy();
  });

  it("leaves a message about a spin-up key to the Period step", () => {
    step({
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "x" } },
      customErrors: { "Spinup.Loops": "Enter a whole number." },
    });
    // The parameters stay closed: the message is not theirs.
    expect(screen.queryByText("Enter a whole number.")).toBeNull();
  });

  it("is still a section, and says so, when the tree could not be read", () => {
    step({ modelParameters: { status: "unavailable" } });
    expect(screen.getByText("Not available for this snapshot")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Modules" })).toBeNull();
  });

  it("switches its controls off while a submit is under way", () => {
    step({
      disabled: true,
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { "wbmParam.alpha": "7" } },
    });
    expect(screen.getByRole("button", { name: "Edit model parameters" }).matches(":disabled")).toBe(true);
    expect(screen.getByRole("switch", { name: "Runoff from Glaciated Areas" }).matches(":disabled")).toBe(true);
  });
});

describe("the draft model step: modules", () => {
  it("switches a module off with an empty value", () => {
    const { onParametersChange } = step({ modelParameters: PARAMETER_TREE });
    fireEvent.click(screen.getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: { Glaciers: "" } });
  });

  it("switches it back on with a reset, and counts nothing for the parameters", () => {
    const { onParametersChange } = step({
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { Glaciers: "" } },
    });
    expect(screen.getByText("Switched off")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, custom_params: null });
    expect(screen.getByText("WBM 22.1.1 · No parameters changed")).toBeTruthy();
  });

  it("shows the backend's message at a module", () => {
    step({
      modelParameters: PARAMETER_TREE,
      parameters: { ...PARAMETERS, custom_params: { Glaciers: "" } },
      customErrors: { Glaciers: "Glaciers can't be switched off here." },
    });
    expect(screen.getByText("Glaciers can't be switched off here.")).toBeTruthy();
  });
});

// ---- the Modules section: every module, the derived ones, and the natural-flow preset ----------------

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

const MODULES_TREE: ModelParameters = {
  code_version: "23.9.0",
  groups: [
    {
      kind: "group",
      key: "modules",
      label: "Modules",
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
  derived_modules: [
    { key: "water_age", name: "Water age", doc: null, on_if: { output_match: "^streamAge$" } },
    { key: "primary_source_tracking", name: "Primary water source tracking", doc: null, on_if: { output_suffix: ["_ps", "_pg"] } },
  ],
};

function modulesStep(initial: Partial<JobParameters> = {}) {
  const seen = vi.fn();
  function Harness() {
    const [parameters, setParameters] = useState<JobParameters>({ ...PARAMETERS, variables: ["discharge"], ...initial });
    return (
      <DraftModelStep
        datasetId="snap-1"
        parameters={parameters}
        serverErrors={{}}
        modelParameters={{ status: "ready", tree: MODULES_TREE }}
        onParametersChange={(next) => {
          seen(next);
          setParameters(next);
        }}
      />
    );
  }
  render(<Harness />);
  return { seen, section: screen.getByRole("heading", { level: 3, name: "Modules" }).closest("section")! };
}

describe("the Modules section lists every module", () => {
  it("lists the advanced-tier modules too, without Show advanced", () => {
    const { section } = modulesStep();
    for (const name of ["Reservoirs", "Water demand", "Irrigation"]) {
      expect(within(section).getByRole("switch", { name })).toBeTruthy();
    }
    expect(within(section).getByText("Inter-basin transfers")).toBeTruthy();
    // the advanced tier gates the inner settings, not the module
    expect(within(section).queryByLabelText("Search distance")).toBeNull();
    fireEvent.click(within(section).getByRole("switch", { name: /^Show advanced/ }));
    fireEvent.click(within(section).getByRole("button", { name: /^Show settings of / }));
    expect(within(section).getByLabelText("Search distance")).toBeTruthy();
  });

  it("says inline why a module that is off cannot be switched on, with no switch", () => {
    const { section } = modulesStep();
    const row = within(section).getByText("Inter-basin transfers").closest("[data-param-path]") as HTMLElement;
    expect(within(row).getByText("It needs a transfer file, which the model input does not have.")).toBeTruthy();
    expect(within(row).queryByRole("switch")).toBeNull();
    expect(within(row).getByText("Off")).toBeTruthy();
    const none = within(section).getByText("Runoff from Glaciated Areas").closest("[data-param-path]") as HTMLElement;
    expect(within(none).getByText("Can't be switched on here.")).toBeTruthy();
    expect(within(section).queryByText(/can't be switched on here$/)).toBeNull();
    // a module that can be switched on keeps its switch, off
    expect((within(section).getByRole("switch", { name: "Water demand" }) as HTMLInputElement).checked).toBe(false);
  });

  it("puts the modules that are on first", () => {
    const { section } = modulesStep();
    const names = [...section.querySelectorAll("[data-param-path] h4")].map((h) => h.textContent);
    expect(names).toEqual([
      "Reservoirs",
      "Irrigation",
      "Inter-basin transfers",
      "Water demand",
      "Runoff from Glaciated Areas",
    ]);
  });

  it("lists the derived modules apart, On where an output variable turns them on, with no switch", () => {
    const { section } = modulesStep({ variables: ["discharge", "streamAge"] });
    const derived = section.querySelector("[data-derived-modules]") as HTMLElement;
    expect(within(derived).getByText("Turned on by output variables")).toBeTruthy();
    const items = within(derived).getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual(["Water ageOn", "Primary water source trackingOff"]);
    expect(within(derived).queryByRole("switch")).toBeNull();
    // and the primary-source one is on when a suffix matches
  });

  it("turns a derived module on by a suffix", () => {
    const { section } = modulesStep({ variables: ["runoff_ps"] });
    const derived = section.querySelector("[data-derived-modules]") as HTMLElement;
    expect(within(derived).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Primary water source trackingOn",
      "Water ageOff",
    ]);
  });
});

describe("the natural-flow preset", () => {
  const preset = (section: HTMLElement) => within(section).queryByRole("button", { name: "Switch off human water use" });
  const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)![0] as JobParameters;

  it("is hidden when no human water-use module is on", () => {
    const { section } = modulesStep({ custom_params: { Irrigation: "", Reservoirs: "" } });
    expect(preset(section)).toBeNull();
    expect(section.querySelector("[data-natural-flow]")).toBeNull();
  });

  it("switches off exactly the human modules that are on, with the keys their own switches write", () => {
    // the preset
    const first = modulesStep();
    fireEvent.click(preset(first.section)!);
    const viaPreset = last(first.seen).custom_params;
    cleanup();
    // each switch, one by one
    const second = modulesStep();
    fireEvent.click(within(second.section).getByRole("switch", { name: "Reservoirs" }));
    fireEvent.click(within(second.section).getByRole("switch", { name: "Irrigation" }));
    expect(viaPreset).toEqual({ Reservoirs: "", Irrigation: "" });
    expect(last(second.seen).custom_params).toEqual(viaPreset);
    // the modules that were off, and cannot or need not change, are untouched
    expect(viaPreset).not.toHaveProperty("WaterDemand");
    expect(viaPreset).not.toHaveProperty("ConnectivityNetwork");
  });

  it("drops what was set below a module with it, as its own switch does", () => {
    const { seen, section } = modulesStep({ custom_params: { "Reservoirs.search_dist": "7", "wbmParam.alpha": "3" } });
    fireEvent.click(preset(section)!);
    expect(last(seen).custom_params).toEqual({ "wbmParam.alpha": "3", Reservoirs: "", Irrigation: "" });
  });

  it("says which modules it switched off, with one Undo that puts them back", () => {
    const { seen, section } = modulesStep({ custom_params: { "Reservoirs.search_dist": "7" } });
    fireEvent.click(preset(section)!);
    expect(within(section).getByRole("status").textContent).toContain("Switched off: Reservoirs, Irrigation.");
    expect(preset(section)).toBeNull();
    expect((within(section).getByRole("switch", { name: "Reservoirs" }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(within(section).getByRole("button", { name: "Undo" }));
    expect(last(seen).custom_params).toEqual({ "Reservoirs.search_dist": "7" });
    expect((within(section).getByRole("switch", { name: "Reservoirs" }) as HTMLInputElement).checked).toBe(true);
    expect(within(section).queryByRole("button", { name: "Undo" })).toBeNull();
    expect(preset(section)).toBeTruthy();
  });

  it("lists the output variables that need a module and asks before removing them", () => {
    const { seen, section } = modulesStep({ variables: ["discharge", "irrigationGross"] });
    fireEvent.click(preset(section)!);
    expect(seen).not.toHaveBeenCalled();
    const confirm = within(section).getByRole("group", { name: "Confirm the natural-flow baseline" });
    expect(confirm.textContent).toContain("irrigationGross");
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(seen).not.toHaveBeenCalled();
    expect(within(section).queryByRole("group", { name: "Confirm the natural-flow baseline" })).toBeNull();

    fireEvent.click(preset(section)!);
    fireEvent.click(within(section).getByRole("button", { name: "Switch off and remove them" }));
    expect(last(seen).custom_params).toEqual({ Reservoirs: "", Irrigation: "" });
    expect(last(seen).variables).toEqual(["discharge"]);
    expect(within(section).getByRole("status").textContent).toContain("Removed from the output: irrigationGross");

    fireEvent.click(within(section).getByRole("button", { name: "Undo" }));
    expect(last(seen).custom_params).toBeNull();
    expect(last(seen).variables).toEqual(["discharge", "irrigationGross"]);
  });
});
