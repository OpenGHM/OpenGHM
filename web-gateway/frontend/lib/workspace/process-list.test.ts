import { describe, expect, it } from "vitest";
import {
  filterProcesses,
  matchingVariables,
  needsText,
  processCounts,
  processEntries,
  processValue,
  sentenceCase,
  triggerText,
  type ProcessEntry,
} from "@/lib/workspace/process-list";
import { allModules, type DerivedModule, type ModelParameters } from "@/lib/workspace/model-parameters";
import { fakeIrrigationTree, fakeModelParameters, fakeOnModuleDatasetTree, fakeSwitchOnTree } from "@/lib/workspace/fixtures";

const WATER_AGE: DerivedModule = { key: "water_age", name: "Water age", doc: null, on_if: { output_match: "^streamAge$" } };
const RUNOFF_SOURCE: DerivedModule = {
  key: "runoff_source_tracking",
  name: "Runoff source tracking",
  doc: null,
  on_if: { output_suffix: ["_rr", "_bf", "_sm"] },
};
const withDerived = (tree: ModelParameters): ModelParameters => ({ ...tree, derived_modules: [WATER_AGE, RUNOFF_SOURCE] });
const byName = (entries: ProcessEntry[], name: string) => entries.find((e) => e.name === name)!;

describe("the processes of a draft", () => {
  it("lists every module of the tree, then the processes an output turns on", () => {
    const tree = withDerived(fakeModelParameters());
    const entries = processEntries(tree, null, []);
    expect(entries.map((e) => e.name)).toEqual([...allModules(tree.groups).map((m) => m.name), "Water age", "Runoff source tracking"]);
  });

  it("calls a module the snapshot has on On, and one the draft switches off Switched off", () => {
    const tree = fakeModelParameters();
    expect(byName(processEntries(tree, null, []), "Runoff from Glaciated Areas").state).toBe("on");
    const off = byName(processEntries(tree, { Glaciers: "" }, []), "Runoff from Glaciated Areas");
    expect(off.state).toBe("switched_off");
    expect(off.changed).toBe(true);
  });

  it("says a module the snapshot has off can be added where the backend says so, and why not where it does not", () => {
    const tree = fakeSwitchOnTree();
    const [glaciers] = allModules(tree.groups);
    expect(processEntries(tree, null, [])[0].state).toBe("can_add");
    const blocked: ModelParameters = JSON.parse(JSON.stringify(tree));
    const mod = allModules(blocked.groups)[0];
    mod.switch_on = false;
    mod.switch_on_reason = "The repository has no glacier dataset.";
    const entry = processEntries(blocked, null, [])[0];
    expect(entry.state).toBe("unavailable");
    expect(entry.reason).toBe("The repository has no glacier dataset.");
    expect(glaciers.name).toBe(entry.name);
  });

  it("is on once the draft sets a key of a module that was off, or while it is opened", () => {
    const tree = fakeIrrigationTree();
    expect(processEntries(tree, null, [])[0].state).toBe("can_add");
    expect(processEntries(tree, { "Irrigation.CropAreaFrac": "0.5" }, [])[0].state).toBe("on");
    expect(processEntries(tree, null, [], new Set(["Irrigation"]))[0].state).toBe("on");
  });

  it("keeps a process on while an output variable it unlocks is listed, and says which", () => {
    const tree = fakeModelParameters();
    const glaciers = allModules(tree.groups)[0];
    glaciers.unlocks_outputs = ["glMelt", "glArea"];
    expect(byName(processEntries(tree, null, ["discharge"]), glaciers.name).lockedBy).toEqual([]);
    expect(byName(processEntries(tree, null, ["discharge", "glMelt"]), glaciers.name).lockedBy).toEqual(["glMelt"]);
  });

  it("turns a derived process on by the draft's output variables, naming them, and says what turns it on otherwise", () => {
    const tree = withDerived(fakeModelParameters());
    const off = processEntries(tree, null, ["discharge"]);
    expect(byName(off, "Water age")).toMatchObject({ state: "output", reason: "An output named streamAge", lockedBy: [] });
    expect(byName(off, "Runoff source tracking")).toMatchObject({ state: "output", reason: "An output ending _rr, _bf and _sm" });
    const on = processEntries(tree, null, ["discharge", "streamAge", "runoff_rr"]);
    expect(byName(on, "Water age")).toMatchObject({ state: "on", lockedBy: ["streamAge"] });
    expect(byName(on, "Runoff source tracking")).toMatchObject({ state: "on", lockedBy: ["runoff_rr"] });
    expect(matchingVariables(RUNOFF_SOURCE, ["a_bf", "b_sm", "c"])).toEqual(["a_bf", "b_sm"]);
  });

  it("says in words what an output has to match", () => {
    expect(triggerText({ ...WATER_AGE, on_if: { output_match: "Moist(Gr|Bl)" } })).toBe("An output that matches Moist(Gr|Bl)");
    expect(triggerText({ ...WATER_AGE, on_if: {} })).toBe("An output variable");
  });
});

describe("what a process needs and reads", () => {
  it("says what a process needs from the repository, in the words of its fields", () => {
    const irrigation = allModules(fakeIrrigationTree().groups)[0];
    expect(needsText(fakeIrrigationTree(), irrigation)).toBe("Needs crop area fraction and crop parameter file");
    const glaciers = allModules(fakeSwitchOnTree().groups)[0];
    expect(needsText(fakeSwitchOnTree(), glaciers)).toBe("Needs glacier melt discharge and glacier area fraction");
  });

  it("says a module that is itself a dataset needs a dataset", () => {
    const evap = allModules(fakeOnModuleDatasetTree().groups)[0];
    expect(needsText(fakeOnModuleDatasetTree(), evap)).toBe("Needs a dataset");
  });

  it("reads what a process is set to: the dataset of its own key, else the datasets it requires", () => {
    const tree = fakeOnModuleDatasetTree();
    const evap = allModules(tree.groups)[0];
    expect(processValue(evap, null)).toBe("MERRA-2 open-water evaporation");
    const alt = evap.candidates!.find((c) => c.value !== evap.current)!;
    expect(processValue(evap, { [evap.path]: alt.value })).toBe(alt.name);
    const irrigation = allModules(fakeIrrigationTree().groups)[0];
    expect(processValue(irrigation, null)).toBeNull();
    expect(processValue(irrigation, { "Irrigation.CropAreaFrac": "/wbm/other/x.init" })).toBe("x.init");
  });

  it("writes a name inside a sentence in lower case, and keeps what is an acronym", () => {
    expect(sentenceCase("Irrigated Crops")).toBe("irrigated crops");
    expect(sentenceCase("3D Groundwater Modeling")).toBe("3D groundwater modeling");
    expect(sentenceCase("Dissolved Inorganic Nitrogen (DIN) tracking")).toBe("dissolved inorganic nitrogen (DIN) tracking");
  });
});

describe("the drawer's counts, filters and search", () => {
  const tree = withDerived(fakeSwitchOnTree());
  const entries = processEntries(tree, null, ["streamAge"]);

  it("counts every filter, a process the draft switched off among the On", () => {
    // glaciers, impervious surfaces and nitrogen can be added, irrigation cannot, one derived process is on and one is not
    expect(processCounts(entries)).toEqual({ all: 6, on: 1, can_add: 3, output: 1, unavailable: 1 });
    const off = processEntries(fakeModelParameters(), { Glaciers: "" }, []);
    expect(processCounts(off).on).toBe(1);
  });

  it("filters by state and by search, in the name, the init key and what a process needs", () => {
    expect(filterProcesses(entries, "on", "").map((e) => e.name)).toEqual(["Water age"]);
    expect(filterProcesses(entries, "can_add", "").map((e) => e.name)).toEqual([
      "Runoff from Glaciated Areas",
      "Impervious surface runoff",
      "Nitrogen tracking",
    ]);
    expect(filterProcesses(entries, "unavailable", "").map((e) => e.name)).toEqual(["Irrigated crops"]);
    expect(filterProcesses(entries, "all", "glaciers").map((e) => e.name)).toEqual(["Runoff from Glaciated Areas"]);
    expect(filterProcesses(entries, "all", "impervious").map((e) => e.mod?.path)).toEqual(["Impervious"]);
    expect(filterProcesses(entries, "all", "  GLACIER MELT ").map((e) => e.name)).toEqual(["Runoff from Glaciated Areas"]);
    expect(filterProcesses(entries, "all", "_rr").map((e) => e.name)).toEqual(["Runoff source tracking"]);
    expect(filterProcesses(entries, "on", "glaciers")).toEqual([]);
  });
});
