import { describe, expect, it } from "vitest";
import {
  allFields,
  numberProblem,
  UNREADABLE_NUMBER,
  allModules,
  calibrationBar,
  changedBelow,
  changedPaths,
  chooseDataset,
  columnChoice,
  customParamErrors,
  defaultDiffers,
  describeChanges,
  displayValue,
  normalNumber,
  effectiveValue,
  hasCandidates,
  indexByPath,
  isChanged,
  isColumnField,
  isEditableField,
  isInitUnavailable,
  isRemoved,
  isSwitchedOn,
  moduleIsOn,
  pruneColumns,
  resetModule,
  resetPath,
  sameValue,
  customValueProblem,
  setFieldValue,
  stepGroup,
  stepsByPath,
  switchOffModule,
  switchOnModule,
  type ParamField,
  type ParamModule,
  withLeadingZero,
} from "@/lib/workspace/model-parameters";
import {
  FORK_PRECIP_INIT,
  FORK_REPAIRED_INIT,
  fakeForkTree,
  OTHER_COLUMNS,
  STATE_COLUMNS,
  TABLE_OTHER,
  TABLE_STATE,
  fakeModelParameters,
  fakeParamField,
  fakeRunoffMaskTree,
  fakeStepTree,
  fakeSwitchOnTree,
} from "@/lib/workspace/fixtures";

const tree = fakeModelParameters();
const field = (path: string) => allFields(tree.groups).find((f) => f.path === path) as ParamField;
const glaciers = allModules(tree.groups)[0] as ParamModule;

describe("reading the tree", () => {
  it("lists every field and module, module children included", () => {
    expect(allFields(tree.groups).map((f) => f.path)).toContain("Glaciers.glMelt");
    expect(allModules(tree.groups).map((m) => m.path)).toEqual(["Glaciers"]);
    const index = indexByPath(tree);
    expect(index.get("wbmParam.alpha")?.kind).toBe("field");
    expect(index.get("Glaciers")?.kind).toBe("module");
  });

  it("calls a field editable when the tree says so and its type is a scalar", () => {
    expect(isEditableField(field("wbmParam.alpha"))).toBe(true);
    expect(isEditableField(field("wbmParam.RhRt2"))).toBe(false);
    expect(isEditableField({ ...field("wbmParam.alpha"), editable: false })).toBe(false);
    expect(isEditableField({ ...field("wbmParam.alpha"), type: "list" })).toBe(false);
  });

  it("calls a dataset editable only as a constant number (edit_as number) and when the tree says so", () => {
    const beta = field("wbmParam.groundWatBETA");
    expect(isEditableField(beta)).toBe(true);
    expect(isEditableField({ ...beta, editable: false })).toBe(false);
    expect(isEditableField({ ...beta, edit_as: null })).toBe(false);
  });

  it("sets and clears a constant for a dataset: an empty box is the dataset back", () => {
    const beta = field("wbmParam.groundWatBETA");
    expect(setFieldValue(null, beta, "0.02")).toEqual({ "wbmParam.groundWatBETA": "0.02" });
    expect(setFieldValue({ "wbmParam.groundWatBETA": "0.02" }, beta, "")).toBeNull();
    expect(displayValue(beta, beta.current)).toBe("/wbm/data_init/groundwater/beta.init");
    expect(displayValue(beta, "0.02")).toBe("0.02 1/day");
  });
});

describe("values", () => {
  const alpha = field("wbmParam.alpha");

  it("is the draft's value when it has one, else the snapshot's", () => {
    expect(effectiveValue(alpha, null)).toBe("5");
    expect(effectiveValue(alpha, {})).toBe("5");
    expect(effectiveValue(alpha, { "wbmParam.alpha": "7" })).toBe("7");
    expect(effectiveValue(field("wbmParam.HBV_Beta"), null)).toBeNull();
  });

  it("is changed when the draft holds the key, even with an empty value", () => {
    expect(isChanged("wbmParam.alpha", null)).toBe(false);
    expect(isChanged("wbmParam.alpha", { "wbmParam.alpha": "7" })).toBe(true);
    expect(isChanged("Glaciers", { Glaciers: "" })).toBe(true);
  });

  it("compares numbers and flags by value, other text as written", () => {
    expect(sameValue("number", "5.0", "5")).toBe(true);
    expect(sameValue("int", " 3 ", 3)).toBe(true);
    expect(sameValue("bool01", "1", 1)).toBe(true);
    expect(sameValue("number", "", "0")).toBe(false);
    expect(sameValue("string", "a", "a ")).toBe(true);
    expect(sameValue("enum", "HBV", "hbv")).toBe(false);
    expect(sameValue("number", null, null)).toBe(true);
    expect(sameValue("number", null, "0")).toBe(false);
  });

  it("shows WBM's default only when it is not what the snapshot already has", () => {
    expect(defaultDiffers(field("wbmParam.alpha"))).toBe(false);
    expect(defaultDiffers(field("wbmParam.HBV_Beta"))).toBe(true);
    expect(defaultDiffers({ ...field("wbmParam.alpha"), current: "6" })).toBe(true);
    expect(defaultDiffers({ ...field("wbmParam.alpha"), default: null })).toBe(false);
  });

  it("writes a value as a person reads it", () => {
    expect(displayValue(field("wbmParam.maxRffStorage"), "1000")).toBe("1000 mm");
    expect(displayValue(field("wbmParam.endorheicDir"), "1")).toBe("On");
    expect(displayValue(field("wbmParam.endorheicDir"), "0")).toBe("Off");
    expect(displayValue(field("wbmParam.Infiltration"), "HBV")).toBe("HBV");
    expect(displayValue(field("wbmParam.Infiltration"), null)).toBe("Not set");
    expect(displayValue(field("Comment"), "Wyoming baseline")).toBe("Wyoming baseline");
  });
});

describe("editing custom_params", () => {
  const alpha = field("wbmParam.alpha");

  it("sets a changed value, and returns a new object", () => {
    const before = { "wbmParam.Infiltration": "HBV" };
    const after = setFieldValue(before, alpha, "7");
    expect(after).toEqual({ "wbmParam.Infiltration": "HBV", "wbmParam.alpha": "7" });
    expect(before).toEqual({ "wbmParam.Infiltration": "HBV" });
  });

  it("drops the key when the value is the snapshot's, and is null when nothing is left", () => {
    expect(setFieldValue({ "wbmParam.alpha": "7" }, alpha, "5")).toBeNull();
    expect(setFieldValue({ "wbmParam.alpha": "7" }, alpha, "5.0")).toBeNull();
    expect(setFieldValue(null, alpha, "5")).toBeNull();
  });

  it("does not keep the WBM default typed for a key the snapshot does not set, and keeps it for a required one", () => {
    const unset = { ...field("wbmParam.alpha"), current: null, default: 0.5 } as ParamField;
    expect(setFieldValue(null, unset, "0.5")).toBeNull();
    expect(setFieldValue({ "wbmParam.alpha": "0.3" }, unset, "0.50")).toBeNull();
    expect(setFieldValue(null, unset, "0.6")).toEqual({ "wbmParam.alpha": "0.6" });
    expect(setFieldValue(null, { ...unset, required: true } as ParamField, "0.5")).toEqual({ "wbmParam.alpha": "0.5" });
  });

  it("keeps an empty value for the backend to refuse, rather than guessing", () => {
    expect(setFieldValue(null, alpha, "")).toEqual({ "wbmParam.alpha": "" });
  });

  it("resets one key, and nothing else", () => {
    expect(resetPath({ a: "1", b: "2" }, "a")).toEqual({ b: "2" });
    expect(resetPath({ a: "1" }, "a")).toBeNull();
    const same = { a: "1" };
    expect(resetPath(same, "zzz")).toBe(same);
    expect(resetPath(null, "a")).toBeNull();
  });

  it("switches a module off with an empty value, and forgets what its fields were set to", () => {
    const next = switchOffModule({ "Glaciers.glRatio": "2", "wbmParam.alpha": "7" }, glaciers);
    expect(next).toEqual({ Glaciers: "", "wbmParam.alpha": "7" });
    expect(moduleIsOn(glaciers, next)).toBe(false);
    expect(moduleIsOn(glaciers, null)).toBe(true);
    expect(moduleIsOn({ ...glaciers, state: "off" }, null)).toBe(false);
    expect(resetPath(next, "Glaciers")).toEqual({ "wbmParam.alpha": "7" });
  });

  it("finds the changes below a node", () => {
    const custom = { "Glaciers.glRatio": "2", "wbmParam.alpha": "7" };
    expect(changedBelow(glaciers, custom)).toEqual(["Glaciers.glRatio"]);
    expect(changedBelow(tree.groups[1], custom)).toEqual(["wbmParam.alpha", "Glaciers.glRatio"]);
  });
});

describe("describeChanges", () => {
  it("names each change by the tree, in key order, and says what a module's empty value is", () => {
    const changes = describeChanges(
      { "wbmParam.maxRffStorage": "500", Glaciers: "", "wbmParam.Infiltration": "HBV", "Other.key": "x" },
      tree
    );
    expect(changes).toEqual([
      { kind: "change", path: "Glaciers", label: "Runoff from Glaciated Areas", value: "", shown: "switched off" },
      { kind: "change", path: "Other.key", label: null, value: "x", shown: "x" },
      { kind: "change", path: "wbmParam.Infiltration", label: "Infiltration method", value: "HBV", shown: "HBV" },
      { kind: "change", path: "wbmParam.maxRffStorage", label: "Runoff storage limit", value: "500", shown: "500 mm" },
    ]);
  });

  it("says a scalar set to an empty value is removed from the init, with WBM's default", () => {
    const [change] = describeChanges({ "wbmParam.maxRffStorage": "" }, tree);
    expect(change.label).toBe("Runoff storage limit");
    expect(change.shown).toMatch(/^removed( \(WBM default .+\))?$/);
    expect(isRemoved(indexByPath(tree).get("wbmParam.maxRffStorage") as ParamField, { "wbmParam.maxRffStorage": "" })).toBe(true);
    // a module's empty value is a switch-off, not a removal
    expect(describeChanges({ Glaciers: "" }, tree)[0].shown).toBe("switched off");
  });

  it("lists keys as they are without the tree, and nothing for no changes", () => {
    expect(describeChanges({ a: "1" }, null)).toEqual([
      { kind: "change", path: "a", label: null, value: "1", shown: "1" },
    ]);
    expect(describeChanges(null, tree)).toEqual([]);
  });
});

describe("the 422 and the 503", () => {
  it("reads the messages of an invalid_custom_params answer, and nothing from another", () => {
    const errors = { "wbmParam.alpha": "Enter a number." };
    expect(customParamErrors({ code: "invalid_custom_params", fieldErrors: errors })).toEqual(errors);
    expect(customParamErrors({ code: "invalid_custom_params" })).toBeNull();
    expect(customParamErrors({ code: "invalid_custom_params", fieldErrors: {} })).toBeNull();
    expect(customParamErrors({ code: "invalid_about", fieldErrors: errors })).toBeNull();
  });

  it("knows an init that could not be read", () => {
    expect(isInitUnavailable({ status: 503, code: "init_unavailable" })).toBe(true);
    expect(isInitUnavailable({ status: 503 })).toBe(true);
    expect(isInitUnavailable({ status: 500 })).toBe(false);
  });
});

describe("switching a module on", () => {
  const on = fakeSwitchOnTree();
  const fieldOf = (path: string) => allFields(on.groups).find((f) => f.path === path) as ParamField;
  const moduleOf = (path: string) => allModules(on.groups).find((m) => m.path === path) as ParamModule;
  const glacier = moduleOf("Glaciers");
  const MELT = "/wbm/data_init/glaciers/discharge_m.init";
  const AREA = "/wbm/data_init/glaciers/area_1km.init";

  it("is off until the draft sets something of it or opens it", () => {
    expect(moduleIsOn(glacier, null)).toBe(false);
    expect(isSwitchedOn(glacier, null)).toBe(false);
    expect(moduleIsOn(glacier, null, new Set(["Glaciers"]))).toBe(true);
    expect(isSwitchedOn(glacier, null, new Set(["Glaciers"]))).toBe(true);
    expect(moduleIsOn(glacier, { "Glaciers.glMelt": MELT })).toBe(true);
    // a module of another path is not opened by it
    expect(moduleIsOn(glacier, null, new Set(["Irrigation"]))).toBe(false);
    // a module that is on in the snapshot is not "switched on"
    expect(isSwitchedOn(allModules(fakeModelParameters().groups)[0], null)).toBe(false);
  });

  it("is on by its own key when it is a dataset", () => {
    const lai = moduleOf("Impervious");
    expect(moduleIsOn(lai, { Impervious: AREA })).toBe(true);
    expect(isSwitchedOn(lai, { Impervious: AREA })).toBe(true);
  });

  it("starts a required scalar at WBM's default and leaves the datasets to be chosen", () => {
    expect(switchOnModule(null, glacier)).toBeNull();
    const nitrogen = moduleOf("DIN");
    // its dataset fields have no unit, so they take constants and start unset
    expect(switchOnModule(null, nitrogen)).toEqual({ "DIN.scale": "2" });
    expect(switchOnModule({ "DIN.scale": "3" }, nitrogen)).toEqual({ "DIN.scale": "3" });
    expect(switchOnModule({ "wbmParam.alpha": "7" }, glacier)).toEqual({ "wbmParam.alpha": "7" });
  });

  it("takes a chosen dataset into custom_params and an emptied choice out", () => {
    const melt = fieldOf("Glaciers.glMelt");
    const chosen = setFieldValue(null, melt, MELT);
    expect(chosen).toEqual({ "Glaciers.glMelt": MELT });
    expect(setFieldValue(chosen, melt, "")).toBeNull();
    expect(hasCandidates(melt)).toBe(true);
    expect(isEditableField({ ...melt, editable: false })).toBe(false);
    expect(isEditableField({ ...melt, candidates: null })).toBe(false);
    expect(isEditableField(melt)).toBe(true);
  });

  it("is taken back off by Reset: everything set of the module goes, and nothing else", () => {
    const custom = { "Glaciers.glMelt": MELT, "Glaciers.glArea": AREA, "wbmParam.alpha": "7" };
    expect(resetModule(custom, glacier)).toEqual({ "wbmParam.alpha": "7" });
    expect(resetModule({ Impervious: AREA }, moduleOf("Impervious"))).toBeNull();
    expect(resetModule(null, glacier)).toBeNull();
  });

  it("is shown by a line of its own and the datasets by name", () => {
    expect(describeChanges({ "Glaciers.glMelt": MELT, "Glaciers.glArea": AREA }, on)).toEqual([
      { kind: "switched_on", path: "Glaciers", label: "Runoff from Glaciated Areas", value: "", shown: "switched on" },
      { kind: "change", path: "Glaciers.glArea", label: "Glacier area fraction", value: AREA, shown: "Glacier area fraction, 1 km" },
      { kind: "change", path: "Glaciers.glMelt", label: "Glacier melt discharge", value: MELT, shown: "Glacier discharge, monthly" },
    ]);
    // a module that is a dataset has its own key: its line is that key, and no second line
    expect(describeChanges({ Impervious: AREA }, on)).toEqual([
      { kind: "change", path: "Impervious", label: "Impervious surface runoff", value: AREA, shown: "Glacier area fraction, 1 km" },
    ]);
    // without the tree it can only list the keys
    expect(describeChanges({ "Glaciers.glMelt": MELT }, null)).toEqual([
      { kind: "change", path: "Glaciers.glMelt", label: null, value: MELT, shown: MELT },
    ]);
  });

  it("names a dataset in displayValue, and shows a path that is no candidate as it is", () => {
    const melt = fieldOf("Glaciers.glMelt");
    expect(displayValue(melt, MELT)).toBe("Glacier discharge, monthly");
    expect(displayValue(melt, "/wbm/data_init/other.init")).toBe("/wbm/data_init/other.init");
  });
});

// ─── Dataset forks (ADR 0039) ────────────────────────────────────────────────

describe("describeChanges with forks", () => {
  const forkTree = fakeForkTree();
  const precip = { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "95040" } };

  it("lists a copy of a field's dataset with its label, the original and what it sets", () => {
    expect(describeChanges(null, forkTree, [precip])).toEqual([
      {
        kind: "fork",
        path: "MT_Precip.Primary",
        label: "Primary dataset",
        value: FORK_PRECIP_INIT,
        shown: "copy of merra2_prectotcorr_d.init, Var_Scale 95040",
      },
    ]);
  });

  it("lists it by its key alone without the tree, beside the custom parameters in key order", () => {
    const entries = describeChanges({ "MT_Precip.Scale": "1.2" }, null, [precip]);
    expect(entries.map((e) => [e.kind, e.path, e.label])).toEqual([
      ["fork", "MT_Precip.Primary", null],
      ["change", "MT_Precip.Scale", null],
    ]);
  });

  it("lists a repaired dataset chosen for a module once, as the copy, and the module as switched on", () => {
    const custom = { "Glaciers.glArea": FORK_REPAIRED_INIT, "Glaciers.glMelt": "/wbm/data_init/glaciers/discharge_m.init" };
    const copy = { path: "Glaciers.glArea", original: FORK_REPAIRED_INIT, set: {} };
    const entries = describeChanges(custom, forkTree, [copy]);
    expect(entries.filter((e) => e.path === "Glaciers.glArea")).toEqual([
      expect.objectContaining({ kind: "fork", shown: "copy of irrEfficiency.init (repaired)" }),
    ]);
    expect(entries.some((e) => e.kind === "switched_on" && e.path === "Glaciers")).toBe(true);
  });

  it("has nothing for an empty list", () => {
    expect(describeChanges(null, forkTree, [])).toEqual([]);
    expect(describeChanges(null, forkTree, null)).toEqual([]);
  });
});

describe("what a draft changes, with forks", () => {
  const forkTree = fakeForkTree();
  const precip = { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "2" } };

  it("counts the field of a fork below a group, and lists every changed path once", () => {
    const [climate] = forkTree.groups;
    expect(changedBelow(climate, null)).toEqual([]);
    expect(changedBelow(climate, null, [precip])).toEqual(["MT_Precip.Primary"]);
    expect(changedBelow(climate, { "MT_Precip.Primary": "x" }, [precip])).toEqual(["MT_Precip.Primary"]);
    expect(Object.keys(changedPaths({ custom_params: { a: "1" }, forks: [precip] })).sort()).toEqual(["MT_Precip.Primary", "a"]);
    expect(changedPaths({ custom_params: null })).toEqual({});
  });
});

describe("chooseDataset", () => {
  const forkTree = fakeForkTree();
  const area = allFields(forkTree.groups).find((f) => f.path === "Glaciers.glArea") as ParamField;
  const ok = "/wbm/data_init/glaciers/area_1km.init";

  it("chooses a dataset WBM reads as it is, with no copy", () => {
    expect(chooseDataset(null, null, area, ok)).toEqual({ custom: { "Glaciers.glArea": ok }, forks: null });
  });

  it("chooses a repaired dataset together with a copy that sets nothing", () => {
    expect(chooseDataset(null, null, area, FORK_REPAIRED_INIT)).toEqual({
      custom: { "Glaciers.glArea": FORK_REPAIRED_INIT },
      forks: [{ path: "Glaciers.glArea", original: FORK_REPAIRED_INIT, set: {} }],
    });
  });

  it("drops the copy when another dataset is chosen, or none, and keeps one of the dataset still chosen", () => {
    const copy = [{ path: "Glaciers.glArea", original: FORK_REPAIRED_INIT, set: {} }];
    const custom = { "Glaciers.glArea": FORK_REPAIRED_INIT };
    expect(chooseDataset(custom, copy, area, ok)).toEqual({ custom: { "Glaciers.glArea": ok }, forks: null });
    expect(chooseDataset(custom, copy, area, "")).toEqual({ custom: null, forks: null });
    // another field's copy is not touched
    const other = [...copy, { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "2" } }];
    expect(chooseDataset(custom, other, area, ok).forks).toEqual([other[1]]);
    // a copy of the dataset that stays chosen keeps what it sets
    const edited = [{ path: "Glaciers.glArea", original: ok, set: { Var_Scale: "2" } }];
    expect(chooseDataset({ "Glaciers.glArea": ok }, edited, area, ok).forks).toEqual(edited);
  });
});

describe("calibrationBar", () => {
  const none = { min: null, max: null };

  it("pads the band by a quarter on each side and puts the values on that track", () => {
    const bar = calibrationBar([10, 30], none, "20", "20");
    // track 5..35: the band is 5/30 to 25/30
    expect(bar.band.left).toBeCloseTo(16.67, 1);
    expect(bar.band.width).toBeCloseTo(66.67, 1);
    expect(bar.snapshot).toBeCloseTo(50, 5);
    expect(bar.current).toBeCloseTo(50, 5);
    expect(bar.outside).toBe(false);
  });

  it("widens the track to the bounds and the values, and says when the value is outside the band", () => {
    const bar = calibrationBar([10, 30], { min: 0, max: null }, "20", "40");
    expect(bar.outside).toBe(true);
    expect(bar.current).toBe(100);
    expect(bar.band.left).toBeGreaterThan(0);
    expect(calibrationBar([10, 30], none, "20", "30").outside).toBe(false);
    expect(calibrationBar([10, 30], none, "20", "9.9").outside).toBe(true);
  });

  it("does not let a far bound or value squash the band", () => {
    const bar = calibrationBar([10, 30], { min: 0, max: 1e9 }, "20", "1e12");
    expect(bar.current).toBe(100);
    expect(bar.band.width).toBeGreaterThan(20);
  });

  it("has no mark for a value that is no number, and copes with a band of one point", () => {
    const bar = calibrationBar([5, 5], none, null, "");
    expect(bar.snapshot).toBeNull();
    expect(bar.current).toBeNull();
    expect(bar.outside).toBe(false);
    expect(Number.isFinite(bar.band.left + bar.band.width)).toBe(true);
    expect(calibrationBar([1, 20], none, "/wbm/x.init", "abc").snapshot).toBeNull();
  });
});

describe("stepGroup and stepsByPath", () => {
  const tree = fakeStepTree();
  const paths = (nodes: Parameters<typeof allFields>[0]) => [...allFields(nodes).map((f) => f.path), ...allModules(nodes).map((m) => m.path)];

  it("finds the top-level group of a step by its key, and no other", () => {
    expect(stepGroup(tree.groups, "region_period")?.key).toBe("region_period");
    expect(stepGroup(tree.groups, "land")?.label).toBe("Land surface and soil");
    expect(stepGroup(tree.groups, "water_use")).toBeNull();
    // a group inside a step is not a step
    expect(stepGroup(tree.groups, "spinup")).toBeNull();
  });

  it("gives the spin-up its place in the first step and the process its place in the land step", () => {
    const region = stepGroup(tree.groups, "region_period")!;
    expect(allFields(region.children).map((f) => f.path)).toEqual([
      "Spinup.Loops",
      "Spinup.Start",
      "Spinup.End",
      "Spinup.Save_Vars",
    ]);
    expect(allModules(stepGroup(tree.groups, "land")!.children).map((m) => m.path)).toEqual(["Glaciers"]);
  });

  it("names the step of every field and module by its init key path, each in exactly one", () => {
    const steps = stepsByPath(tree.groups);
    expect(steps.get("Spinup.Loops")).toBe("region_period");
    expect(steps.get("wbmParam.alpha")).toBe("land");
    expect(steps.get("Glaciers")).toBe("land");
    expect(steps.get("Glaciers.glRatio")).toBe("land");
    expect(steps.get("Comment")).toBe("review");
    expect([...steps.keys()].sort()).toEqual(paths(tree.groups).sort());
  });
});

describe("a column chosen from the header of a table", () => {
  const runoff = fakeRunoffMaskTree();
  const col = (path: string) => allFields(runoff.groups).find((f) => f.path === path)!;
  const id = col("Runoff_mask.colID");

  it("is a column field the wizard can change once the tree serves its table columns", () => {
    expect(isColumnField(id)).toBe(true);
    expect(isEditableField(id)).toBe(true);
    // the tree does not serve them for a column the wizard does not choose: read-only
    expect(isColumnField({ ...id, table_columns: null })).toBe(false);
    expect(isEditableField({ ...id, table_columns: null, editable: false })).toBe(false);
    expect(isColumnField({ ...id, type: "string" })).toBe(false);
  });

  it("has no columns until the draft has chosen the table, and then those of the table it chose", () => {
    expect(columnChoice(id, null)).toEqual({ table: null, names: null, note: null });
    expect(columnChoice(id, { "Runoff_mask.attFile": TABLE_STATE })).toEqual({ table: TABLE_STATE, names: STATE_COLUMNS, note: null });
    expect(columnChoice(id, { "Runoff_mask.attFile": TABLE_OTHER })?.names).toEqual(OTHER_COLUMNS);
  });

  it("reads the snapshot's table when the draft chose none (a module that is on)", () => {
    const on = { ...id, column_table: TABLE_OTHER };
    expect(columnChoice(on, null)?.names).toEqual(OTHER_COLUMNS);
    expect(columnChoice(on, { "Runoff_mask.attFile": TABLE_STATE })?.names).toEqual(STATE_COLUMNS);
  });

  it("says why a table has no columns, and that a table is not known", () => {
    const unread = { ...id, table_columns: { [TABLE_STATE]: { names: [], note: "it holds a character that is not ASCII" } } };
    expect(columnChoice(unread, { "Runoff_mask.attFile": TABLE_STATE })).toEqual({
      table: TABLE_STATE, names: null, note: "it holds a character that is not ASCII",
    });
    expect(columnChoice(unread, { "Runoff_mask.attFile": "/wbm/data/masks/x.csv" })?.names).toBeNull();
  });

  it("drops the columns of a table the draft leaves, and keeps those the new table has", () => {
    const custom = { "Runoff_mask.attFile": TABLE_OTHER, "Runoff_mask.colID": "Min", "Runoff_mask.colName": "label" };
    expect(pruneColumns(runoff, custom)).toEqual({ "Runoff_mask.attFile": TABLE_OTHER, "Runoff_mask.colName": "label" });
    // no table chosen: nothing to say they are wrong
    expect(pruneColumns(runoff, { "Runoff_mask.colID": "Min" })).toEqual({ "Runoff_mask.colID": "Min" });
    expect(pruneColumns(null, custom)).toBe(custom);
    expect(pruneColumns(runoff, { "Runoff_mask.attFile": TABLE_OTHER, "Runoff_mask.colID": "Id" })).toEqual({
      "Runoff_mask.attFile": TABLE_OTHER,
    });
  });
});

describe("withLeadingZero", () => {
  it("writes the zero WBM's number form needs before a bare point", () => {
    expect(withLeadingZero(".5")).toBe("0.5");
    expect(withLeadingZero("-.5")).toBe("-0.5");
    expect(withLeadingZero("+.25e3")).toBe("+0.25e3");
  });

  it("leaves everything else as typed", () => {
    for (const text of ["", "5", "5.", "0.5", "-1", "1e3", "abc", "."]) expect(withLeadingZero(text)).toBe(text);
  });
});

describe("numberProblem", () => {
  const f = (over: Partial<ParamField>): ParamField => ({ ...(allFields(fakeModelParameters().groups).find((x) => x.path === "wbmParam.alpha")!), ...over });

  it("says what the backend says, and nothing of an empty box or a value in range", () => {
    expect(numberProblem(f({ min: 0, max: 1 }), "")).toBeNull();
    expect(numberProblem(f({ min: 0, max: 1 }), "0.5")).toBeNull();
    expect(numberProblem(f({ min: 0, max: 1 }), "1.5")).toBe("Must be between 0 and 1.");
    expect(numberProblem(f({ min: 0, max: null }), "-1")).toBe("Must be at least 0.");
    // a bound WBM refuses itself (alpha: 0 gives 0/0 in the drying curve)
    expect(numberProblem(f({ min: 0, max: null, min_exclusive: true }), "0")).toBe("Must be greater than 0.");
    expect(numberProblem(f({ min: 0, max: null, min_exclusive: true }), "0.01")).toBeNull();
    expect(numberProblem(f({ min: null, max: 3 }), "4")).toBe("Must be at most 3.");
    expect(numberProblem(f({}), "abc")).toBe("Use a number like 0.5 or 2e-3.");
    expect(numberProblem(f({}), UNREADABLE_NUMBER)).toBe("Use a number like 0.5 or 2e-3.");
    expect(numberProblem(f({}), "1e400")).toBe("The number is too large.");
    expect(numberProblem(f({ type: "int" }), "1.5")).toBe("Use a whole number.");
    expect(numberProblem(f({ type: "int" }), "-2")).toBeNull();
  });

  it("judges a dataset edited as a constant by the bounds the backend applies to it, and leaves a dataset path alone", () => {
    const constant = f({ type: "dataset", edit_as: "number", min: 0, max: 1 });
    expect(numberProblem(constant, "1.5")).toBe("Must be between 0 and 1.");
    expect(numberProblem(constant, "-1e-3")).toBe("Must be between 0 and 1.");
    expect(numberProblem(constant, "0.5")).toBeNull();
    expect(numberProblem(constant, "")).toBeNull();
    expect(numberProblem(constant, UNREADABLE_NUMBER)).toBe("Use a number like 0.5 or 2e-3.");
    expect(numberProblem(constant, "/wbm/data_init/soil/awc.init")).toBeNull();
    expect(numberProblem(f({ type: "dataset", edit_as: "number" }), "-5")).toBeNull();
    // text with a slash in it is a dataset path only when it starts with one: a fraction typed into a constant is not
    // a number, and the backend refuses it on save
    expect(numberProblem(f({ type: "dataset", edit_as: "number" }), "1/2")).toBe("Use a number like 0.5 or 2e-3.");
    expect(numberProblem(f({ type: "dataset", edit_as: "number" }), "1/2/3")).toBe("Use a number like 0.5 or 2e-3.");
    expect(numberProblem(f({ type: "dataset", edit_as: "number" }), "/wbm/data/x/x.init")).toBeNull();
  });

  it("judges text typed beside a field's datasets as a constant: anything but a number or one of them is refused", () => {
    const pick = f({
      type: "dataset",
      edit_as: "number",
      min: 0,
      max: 1,
      current: "/wbm/data_init/a.init",
      candidates: [{ value: "/wbm/data_init/b.init", name: "B" }] as ParamField["candidates"],
    });
    for (const text of ["abc", "1,5", "0x1", "NaN"]) expect(numberProblem(pick, text), text).toBe("Use a number like 0.5 or 2e-3.");
    expect(numberProblem(pick, "1e400")).toBe("The number is too large.");
    expect(numberProblem(pick, "2")).toBe("Must be between 0 and 1.");
    expect(numberProblem(pick, " 0.5 ")).toBeNull();
    expect(numberProblem(pick, "/wbm/data_init/b.init")).toBeNull();
    expect(numberProblem(pick, "/wbm/data_init/a.init")).toBeNull();
  });

  it("refuses a constant that is not a number for a field with no datasets listed, but not a path", () => {
    const bare = f({ type: "dataset", edit_as: "number", min: 0 });
    expect(numberProblem(bare, "abc")).toBe("Use a number like 0.5 or 2e-3.");
    expect(numberProblem(bare, "/wbm/data_init/soil/root.init")).toBeNull();
  });

  it("writes a number without the spaces around it", () => {
    const alpha = f({ type: "number" });
    expect(setFieldValue(null, { ...alpha, path: "wbmParam.alpha", current: "5" }, "  3  ")).toEqual({ "wbmParam.alpha": "3" });
    expect(setFieldValue(null, { ...alpha, path: "wbmParam.alpha", current: "5" }, " 5 ")).toBeNull();
    expect(setFieldValue(null, { ...alpha, path: "x.name", type: "string", current: "a" }, " b ")).toEqual({ "x.name": " b " });
  });
});

describe("text typed for a number", () => {
  const alpha = field("wbmParam.alpha");
  it("refuses what the backend refuses, as it was typed (no rewriting)", () => {
    for (const text of ["1,5", "0x10", "1_0", "NaN", "Infinity", "5e", "４"]) {
      expect(numberProblem(alpha, text), text).toBe("Use a number like 0.5 or 2e-3.");
    }
    expect(numberProblem(alpha, "1e-2")).toBeNull();
  });
  it("reads a number without the spaces around it", () => {
    for (const text of [" 4 ", "  3  ", "\t7\n"]) expect(numberProblem(alpha, text), text).toBeNull();
    expect(numberProblem({ ...alpha, min: 0, min_exclusive: true }, " 0 ")).toBe("Must be greater than 0.");
    expect(numberProblem(alpha, " 1e400 ")).toBe("The number is too large.");
  });
  it("says why 1e400 is refused", () => {
    expect(numberProblem(alpha, "1e400")).toBe("The number is too large.");
  });
  it("says text WBM cannot read (not ASCII) is refused, for any value", () => {
    expect(customValueProblem("café ☃ ok")).toMatch(/ASCII/);
    expect(customValueProblem("plain text")).toBeNull();
  });
});

describe("a constant given to a dataset field is shown as the init writes it", () => {
  const field = { ...fakeParamField("rootingDepth", { type: "dataset", edit_as: "number", unit: "mm", current: null }) };
  it("normalises 00012, 1e3 and 1e-3, with the unit", () => {
    expect(displayValue(field, "00012")).toBe("12 mm");
    expect(displayValue(field, "1e3")).toBe("1000 mm");
    expect(displayValue(field, "1e-3")).toBe("0.001 mm");
    expect(displayValue(field, "12")).toBe("12 mm");
    expect(normalNumber("00012")).toBe("12");
    expect(normalNumber("/wbm/data/x.tif")).toBe("/wbm/data/x.tif");
  });
});
