import { describe, expect, it } from "vitest";
import { fakeIrrigationTree, fakeModelParameters } from "@/lib/workspace/fixtures";
import type { DerivedModule, DerivedRequirement, ModelParameters } from "@/lib/workspace/model-parameters";
import { requirementMet, trackingGroups } from "@/lib/workspace/tracking-outputs";

const req = (path: string | null, kind: "module" | "field", label: string): DerivedRequirement => ({ path, kind, label });

const WATER_AGE: DerivedModule = {
  key: "water_age",
  name: "Water age",
  doc: null,
  on_if: { output_match: "^streamAge$" },
  suggested_outputs: ["streamAge"],
};
const RUNOFF: DerivedModule = {
  key: "runoff_source_tracking",
  name: "Runoff source tracking",
  doc: null,
  on_if: { output_suffix: ["_rr", "_bf"] },
  suggested_outputs: ["runoff_rr", "runoff_bf", "discharge_rr"],
};
const PRIMARY: DerivedModule = {
  key: "primary_source_tracking",
  name: "Primary water source tracking",
  doc: null,
  on_if: { output_suffix: ["_ps", "_pg"] },
  suggested_outputs: ["runoff_ps", "runoff_pg"],
  requires_for_output: { _pg: [req("Glaciers", "module", "Runoff from Glaciated Areas")] },
};
const TEMPERATURE: DerivedModule = {
  key: "water_temperature",
  name: "Water temperature",
  doc: null,
  on_if: { output_suffix: ["_twt"] },
  suggested_outputs: ["discharge_twt"],
  requires: [req("MT_windU", "field", "Wind speed U"), req("MT_humidity", "field", "Humidity")],
};
const REUSE: DerivedModule = {
  key: "irrigation_reuse_tracking",
  name: "Irrigation water re-use tracking",
  doc: null,
  on_if: { output_suffix: ["_irr"] },
  suggested_outputs: ["runoff_irr"],
  warn_unless: [req("Irrigation", "module", "Irrigated Crops")],
};
const NO_NAMES: DerivedModule = { key: "green_blue_water", name: "Green and blue water", doc: null, on_if: { output_match: "Moist" }, suggested_outputs: [] };

const withDerived = (tree: ModelParameters, ...derived: DerivedModule[]): ModelParameters => ({ ...tree, derived_modules: derived });

describe("the tracking outputs the Outputs section offers", () => {
  it("lists a group per process with the names the tree suggests, and none for a process with no names", () => {
    const tree = withDerived(fakeModelParameters(), WATER_AGE, RUNOFF, NO_NAMES);
    const groups = trackingGroups(tree, null, ["runoff", "discharge"]);
    expect(groups.map((g) => g.name)).toEqual(["Water age", "Runoff source tracking"]);
    expect(groups[1].options.map((o) => o.name)).toEqual(["runoff_rr", "runoff_bf", "discharge_rr"]);
    expect(groups[1].note).toBe(
      "Choosing any of these turns on runoff source tracking in WBM: the run takes longer and needs more memory.",
    );
    expect(groups.every((g) => g.options.every((o) => o.disabled === null) && g.warning === null)).toBe(true);
  });

  it("leaves out an output the snapshot already lists, and a group with nothing left", () => {
    const tree = withDerived(fakeModelParameters(), WATER_AGE, RUNOFF);
    const groups = trackingGroups(tree, null, ["runoff", "streamAge", "runoff_rr"]);
    expect(groups.map((g) => g.name)).toEqual(["Runoff source tracking"]);
    expect(groups[0].options.map((o) => o.name)).toEqual(["runoff_bf", "discharge_rr"]);
  });

  it("offers nothing without a tree", () => {
    expect(trackingGroups(null, null, [])).toEqual([]);
  });

  it("disables every output of a process whose requirements the draft does not meet, with the reason", () => {
    const tree = withDerived(fakeModelParameters(), TEMPERATURE);
    const [group] = trackingGroups(tree, null, []);
    expect(group.options).toEqual([{ name: "discharge_twt", disabled: "Needs wind speed U and humidity" }]);
    // one already chosen can still be unticked
    expect(trackingGroups(tree, null, [], undefined, ["discharge_twt"])[0].options[0].disabled).toBeNull();
  });

  it("disables only the outputs a suffix needs more for: _pg needs glaciated-area runoff on", () => {
    const withGlaciers = withDerived(fakeModelParameters(), PRIMARY);
    expect(trackingGroups(withGlaciers, null, [])[0].options.every((o) => o.disabled === null)).toBe(true);
    // the draft switches Glaciers off
    const [group] = trackingGroups(withGlaciers, { Glaciers: "" }, []);
    expect(group.options).toEqual([
      { name: "runoff_ps", disabled: null },
      { name: "runoff_pg", disabled: "Needs runoff from glaciated areas on" },
    ]);
  });

  it("warns, and still lets the outputs be chosen, where WBM would cancel the process", () => {
    const tree = withDerived(fakeModelParameters(), REUSE);
    const [group] = trackingGroups(tree, null, []);
    expect(group.warning).toBe("Without irrigated crops on, WBM cancels this and drops these outputs with no error.");
    expect(group.options[0].disabled).toBeNull();
    // Irrigation on: no warning
    const on = withDerived(fakeIrrigationTree(), REUSE);
    expect(trackingGroups(on, null, [], new Set(["Irrigation"]))[0].warning).toBeNull();
  });

  it("reads a requirement as met when a module is on or a field has a value, and not when its node is unknown", () => {
    const tree = fakeModelParameters();
    expect(requirementMet(req("Glaciers", "module", "x"), tree, null)).toBe(true);
    expect(requirementMet(req("Glaciers", "module", "x"), tree, { Glaciers: "" })).toBe(false);
    expect(requirementMet(req(null, "field", "x"), tree, null)).toBe(false);
    expect(requirementMet(req("NoSuchKey", "field", "x"), tree, null)).toBe(false);
  });
});
