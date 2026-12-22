import { describe, expect, it } from "vitest";
import {
  filterProcesses,
  matchingVariables,
  needsText,
  ownDatasetField,
  processCounts,
  processEntries,
  processValue,
  sameColumnProblems,
  sentenceCase,
  triggerText,
  type ProcessEntry,
  switchBackOnForOutputs,
} from "@/lib/workspace/process-list";
import { allModules, moduleIsOn, numberProblem, switchOffModule, type DerivedModule, type ModelParameters } from "@/lib/workspace/model-parameters";
import { fakeParamField, fakeIrrigationTree, fakeModelParameters, fakeOnModuleDatasetTree, fakeSwitchOnTree } from "@/lib/workspace/fixtures";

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
  it("lists every module of the tree, then the processes the draft's outputs turn on", () => {
    const tree = withDerived(fakeModelParameters());
    const modules = allModules(tree.groups).map((m) => m.name);
    expect(processEntries(tree, null, []).map((e) => e.name)).toEqual(modules);
    expect(processEntries(tree, null, ["streamAge"]).map((e) => e.name)).toEqual([...modules, "Water age"]);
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

  it("keeps the glaciers on while a primary-source glacier tracking output is listed, as the backend refuses to switch them off", () => {
    const tree = fakeModelParameters();
    const glaciers = allModules(tree.groups)[0];
    glaciers.path = "Glaciers";
    glaciers.unlocks_outputs = ["glMelt"];
    expect(byName(processEntries(tree, null, ["discharge", "runoff_pg"]), glaciers.name).lockedBy).toEqual(["runoff_pg"]);
    expect(byName(processEntries(tree, null, ["glMelt", "soilMoist_pg", "runoff_ps"]), glaciers.name).lockedBy).toEqual(["glMelt", "soilMoist_pg"]);
    // another module is not held by a `_pg` output
    const other = allModules(tree.groups).find((m) => m.path !== "Glaciers");
    if (other) expect(byName(processEntries(tree, null, ["runoff_pg"]), other.name).lockedBy).not.toContain("runoff_pg");
  });

  it("brings back a module the draft switched off when an output it unlocks is ticked again", () => {
    const tree = fakeModelParameters();
    const mod = allModules(tree.groups).find((m) => m.state === "on");
    if (!mod) throw new Error("the fixture has no module that is on");
    mod.unlocks_outputs = ["irrigationGrwt"];
    const off = switchOffModule(null, mod);
    expect(moduleIsOn(mod, off)).toBe(false);
    const back = switchBackOnForOutputs(tree, off, ["discharge", "irrigationGrwt"]);
    expect(moduleIsOn(mod, back)).toBe(true);
    // an output no module needs leaves the switch-off as it was
    expect(switchBackOnForOutputs(tree, off, ["discharge"])).toBe(off);
  });

  it("lists a derived process only while the draft's output variables turn it on, naming them, and never offers it to add", () => {
    const tree = withDerived(fakeModelParameters());
    const off = processEntries(tree, null, ["discharge"]);
    // no entry at all: neither Can be added nor Not available yet; they are chosen in Outputs
    expect(off.map((e) => e.name)).not.toContain("Water age");
    expect(off.map((e) => e.name)).not.toContain("Runoff source tracking");
    expect(off.every((e) => e.derived === null)).toBe(true);
    const on = processEntries(tree, null, ["discharge", "streamAge", "runoff_rr"]);
    expect(byName(on, "Water age")).toMatchObject({ state: "on", lockedBy: ["streamAge"] });
    expect(byName(on, "Water age").reason).toContain("Outputs");
    expect(byName(on, "Runoff source tracking")).toMatchObject({ state: "on", lockedBy: ["runoff_rr"] });
    expect(matchingVariables(RUNOFF_SOURCE, ["a_bf", "b_sm", "c"])).toEqual(["a_bf", "b_sm"]);
  });

  it("marks a derived process WBM cancels (its warn_unless is unmet) as not running, with what is off", () => {
    const REUSE: DerivedModule = {
      key: "irrigation_reuse_tracking",
      name: "Irrigation water re-use tracking",
      doc: null,
      on_if: { output_suffix: ["_irr"] },
      warn_unless: [{ path: "Irrigation", kind: "module", label: "Irrigated crops" }],
    };
    const tree = { ...fakeModelParameters(), derived_modules: [REUSE] };
    // no module at that path in this tree: the requirement is not met
    const entry = byName(processEntries(tree, null, ["runoff_irr"]), "Irrigation water re-use tracking");
    expect(entry.cancelled).toBe("irrigated crops is off");
    const met = processEntries({ ...tree, derived_modules: [{ ...REUSE, warn_unless: [] }] }, null, ["runoff_irr"]);
    expect(byName(met, "Irrigation water re-use tracking").cancelled).toBeNull();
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

  it("gives a module's own constant the module's bounds", () => {
    const tree = fakeOnModuleDatasetTree();
    const impervious = { ...allModules(tree.groups).find((m) => m.path === "Impervious")!, min: 0, max: 1 };
    const own = ownDatasetField(impervious)!;
    expect([own.min, own.max]).toEqual([0, 1]);
    expect(numberProblem(own, "2")).toBe("Must be between 0 and 1.");
    expect(numberProblem(own, "0.4")).toBeNull();
  });

  it("says a module that is itself a dataset with none published can be given only a constant", () => {
    const tree = fakeOnModuleDatasetTree();
    const impervious = { ...allModules(tree.groups).find((m) => m.path === "Impervious")!, state: "off" as const, candidates: [] };
    expect(needsText(tree, impervious)).toBe("Needs a constant: no dataset for it is published yet");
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
    // glaciers, impervious surfaces and nitrogen can be added, irrigation cannot, and water age is on (an output turns it on)
    expect(processCounts(entries)).toEqual({ all: 5, on: 1, can_add: 3, unavailable: 1 });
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
    expect(filterProcesses(entries, "all", "surface  IMPERVIOUS").map((e) => e.mod?.path)).toEqual(["Impervious"]);
    expect(filterProcesses(entries, "all", "impervious nitrogen")).toEqual([]);
    expect(filterProcesses(entries, "all", "_rr").map((e) => e.name)).toEqual([]);
    expect(processCounts(processEntries(tree, null, ["streamAge"]))).toMatchObject({ can_add: 3, unavailable: 1 });
    expect(filterProcesses(entries, "on", "glaciers")).toEqual([]);
  });
});

describe("sameColumnProblems", () => {
  const id = fakeParamField("Runoff_mask.colID", { type: "column", current: "" });
  const name = fakeParamField("Runoff_mask.colName", { type: "column", current: "" });
  it("refuses the same column for the ID and the name, and nothing else", () => {
    expect(sameColumnProblems([id, name], { "Runoff_mask.colID": "Min", "Runoff_mask.colName": "Min" })).toEqual({
      "Runoff_mask.colName": "Choose a column other than the ID column (Min).",
    });
    expect(sameColumnProblems([id, name], { "Runoff_mask.colID": "Min", "Runoff_mask.colName": "name" })).toEqual({});
    expect(sameColumnProblems([id, name], null)).toEqual({});
  });
});
