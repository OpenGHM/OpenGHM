import { describe, expect, it } from "vitest";
import {
  NETWORK_PATH,
  applyChoice,
  chooseFile,
  networkChanged,
  resetFile,
  addedInputs,
  candidateGroups,
  categoryOfInputs,
  datasetRows,
  describeInputs,
  effectiveList,
  groupRows,
  knownInputs,
  markedFields,
  mixedProducts,
  readsOf,
  reconcileList,
  sameInputs,
  standingReplacements,
  storedList,
  swapInput,
  swapSlots,
} from "@/lib/workspace/dataset-choices";
import { allFields, chooseDataset, describeChanges } from "@/lib/workspace/model-parameters";
import {
  MASKS_M,
  MASK_OTHER,
  MASK_STATE,
  fakeRunoffMaskTree,
  NETWORKS_N,
  NET_MERRIMACK,
  TABLE_OTHER,
  TABLE_STATE,
  fakeFileTree,
  CLIMATE_A,
  CLIMATE_B,
  PRECIP_A,
  PRECIP_A_WIDE,
  PRECIP_B,
  SOIL_S,
  TEMP_A,
  TEMP_B,
  fakeChoice,
  fakeCandidate,
  fakeChoiceTree,
  fakeModelParameters,
  fakeParamField,
} from "@/lib/workspace/fixtures";

const tree = fakeChoiceTree();
const base = [CLIMATE_A.id, SOIL_S.id];
const known = knownInputs(tree, []);
const categoryOf = categoryOfInputs(known);

describe("the rows", () => {
  it("lists the marked fields of the tree, and none of an ordinary tree", () => {
    expect(markedFields(tree, null).map((f) => f.path)).toEqual(["MT_Precip.Primary", "MT_airT.Primary", "soilAWCapacity"]);
    expect(markedFields(fakeModelParameters(), null)).toEqual([]);
    expect(markedFields(null, null)).toEqual([]);
  });

  it("gives each row the dataset in use, its input and the category it is grouped by", () => {
    const rows = datasetRows(tree, null, base);
    expect(rows.map((r) => [r.field.path, r.category, r.candidate?.model_input?.name ?? null])).toEqual([
      ["MT_Precip.Primary", "Climate", "Climate A"],
      ["MT_airT.Primary", "Climate", "Climate A"],
      // the snapshot's own file is no dataset of the catalogue: the category comes from the field's choices
      ["soilAWCapacity", "Soil", null],
    ]);
    expect(groupRows(rows).map((g) => [g.category, g.rows.length])).toEqual([["Climate", 2], ["Soil", 1]]);
    expect(rows.every((r) => !r.changed && !r.orphan)).toBe(true);
  });

  it("follows the draft's own value and marks it changed", () => {
    const rows = datasetRows(tree, { "MT_Precip.Primary": PRECIP_B }, [...base, CLIMATE_B.id]);
    const row = rows.find((r) => r.field.path === "MT_Precip.Primary")!;
    expect(row.candidate?.model_input?.name).toBe("Climate B");
    expect(row.changed).toBe(true);
    expect(row.orphan).toBe(false);
  });

  it("marks a field that reads an input the run no longer uses", () => {
    const rows = datasetRows(tree, null, [CLIMATE_B.id, SOIL_S.id]);
    expect(rows.find((r) => r.field.path === "MT_Precip.Primary")!.orphan).toBe(true);
  });

  it("leaves out a field of a module that is off", () => {
    const off = fakeChoiceTree();
    const [group] = off.groups;
    if (group.kind !== "group") throw new Error("group");
    off.groups = [
      {
        kind: "group", key: "m", label: "M", doc: null, tier: "basic",
        children: [{
          kind: "module", key: "x", name: "X", doc: null, tier: "basic", path: "X", state: "off", switch_off: false,
          children: group.children,
        }],
      },
    ];
    expect(markedFields(off, null)).toEqual([]);
  });
});

describe("the candidates of a field", () => {
  it("are grouped by input, the inputs the run uses first, each in the backend's order", () => {
    const field = markedFields(tree, null)[0];
    const groups = candidateGroups(field, base);
    expect(groups.map((g) => [g.input.name, g.linked, g.candidates.map((c) => c.value)])).toEqual([
      ["Climate A", true, [PRECIP_A, PRECIP_A_WIDE]],
      ["Climate B", false, [PRECIP_B]],
    ]);
    expect(candidateGroups(field, [CLIMATE_B.id])[0].input.name).toBe("Climate B");
  });
});

describe("the list of model inputs", () => {
  it("is the snapshot's own while nothing is chosen", () => {
    expect(effectiveList(base, null, tree, null, null, categoryOf)).toEqual(base);
    expect(storedList(base, base)).toBeNull();
  });

  it("gains the input of a dataset chosen from it, and loses it when the choice goes", () => {
    const withB = effectiveList(base, null, tree, { "MT_Precip.Primary": PRECIP_B }, null, categoryOf);
    expect(withB).toEqual([...base, CLIMATE_B.id]);
    expect(storedList(base, withB)).toEqual([...base, CLIMATE_B.id]);
    // the stored list keeps B only while something reads it
    expect(effectiveList(base, withB, tree, null, null, categoryOf)).toEqual(base);
    expect(effectiveList(base, withB, tree, { "MT_airT.Primary": TEMP_B }, null, categoryOf)).toEqual([...base, CLIMATE_B.id]);
  });

  it("reads the input of a dataset chosen for a module the draft switches on, which the snapshot has off", () => {
    const glaciersTree = JSON.parse(JSON.stringify(tree)) as typeof tree;
    glaciersTree.groups.push({
      kind: "group", key: "modules", label: "Modules", doc: null, tier: "basic",
      children: [{
        kind: "module", key: "glaciers", name: "Glaciers", doc: null, tier: "basic", path: "Glaciers", state: "off",
        switch_off: false, switch_on: true, switch_on_reason: null, candidates: null,
        children: [fakeParamField("Glaciers.glMelt", {
          type: "dataset", required: true,
          candidates: [{ ...fakeCandidate("/wbm/data_init/glaciers/melt.init"), model_input: { id: "glaciers-input", name: "Glaciers", category: "Glaciers" }, linked: false }],
        })],
      }],
    });
    expect(readsOf(glaciersTree, null, null, base)).toEqual([]);
    expect(readsOf(glaciersTree, { "Glaciers.glMelt": "/wbm/data_init/glaciers/melt.init" }, null, base)).toEqual(["glaciers-input"]);
  });

  it("reads the original of a copy too, and a path two inputs hold from the one in the list", () => {
    expect(readsOf(tree, null, [{ path: "MT_Precip.Primary", original: PRECIP_B, set: { Var_Scale: "2" } }], base)).toEqual([CLIMATE_B.id]);
    expect(readsOf(null, { x: PRECIP_B }, null, base)).toEqual([]);
    expect(readsOf(tree, { "MT_Precip.Primary": "7" }, null, base)).toEqual([]);
  });

  it("never drops an input of the snapshot, and keeps one that stands in for it", () => {
    expect(reconcileList(base, base, [], categoryOf)).toEqual(base);
    const swapped = [CLIMATE_B.id, SOIL_S.id];
    expect(reconcileList(base, swapped, [], categoryOf)).toEqual(swapped);
    expect([...standingReplacements(base, swapped, categoryOf)]).toEqual([[CLIMATE_A.id, CLIMATE_B.id]]);
    expect(addedInputs(base, swapped, categoryOf)).toEqual([]);
    expect(addedInputs(base, [...base, CLIMATE_B.id], categoryOf)).toEqual([CLIMATE_B.id]);
  });

  it("compares two lists by the inputs they hold", () => {
    expect(sameInputs([CLIMATE_A.id, SOIL_S.id], [SOIL_S.id, CLIMATE_A.id])).toBe(true);
    expect(sameInputs(null, [])).toBe(true);
    expect(sameInputs(base, [CLIMATE_A.id])).toBe(false);
  });
});

describe("replacing an input", () => {
  const catalogue = knownInputs(tree, [
    { ...CLIMATE_A },
    { ...CLIMATE_B },
    { ...SOIL_S },
  ]);

  it("offers another input of the category, and nothing where there is none", () => {
    const slots = swapSlots(base, base, catalogue, categoryOf);
    expect(slots.map((s) => [s.occupant.name, s.others.map((o) => o.name)])).toEqual([["Climate A", ["Climate B"]]]);
  });

  it("offers the way back once an input is replaced", () => {
    const slots = swapSlots(base, [CLIMATE_B.id, SOIL_S.id], catalogue, categoryOf);
    expect(slots.map((s) => [s.occupant.name, s.others.map((o) => o.name)])).toEqual([["Climate B", ["Climate A"]]]);
  });

  it("repoints the fields that read the old input to the dataset of the same subcategory", () => {
    const swapped = swapInput(tree, base, null, null, CLIMATE_A.id, CLIMATE_B.id);
    expect(swapped.listed).toEqual([CLIMATE_B.id, SOIL_S.id]);
    expect(swapped.custom).toEqual({ "MT_Precip.Primary": PRECIP_B, "MT_airT.Primary": TEMP_B });
    expect(swapped.unmatched).toEqual([]);
  });

  it("leaves a field with no single match, and says which", () => {
    const two = fakeChoiceTree();
    const field = markedFields(two, null)[0];
    field.candidates = [...(field.candidates ?? []), fakeChoice("/wbm/data/climate/precip/b_precip2.init", CLIMATE_B, "Precipitation", { linked: false })];
    const swapped = swapInput(two, base, null, null, CLIMATE_A.id, CLIMATE_B.id);
    expect(swapped.unmatched).toEqual(["MT_Precip.Primary"]);
    expect(swapped.custom).toEqual({ "MT_airT.Primary": TEMP_B });
  });

  it("moves a copy's original with its field", () => {
    const swapped = swapInput(tree, base, null, [{ path: "MT_airT.Primary", original: TEMP_A, set: { Var_Scale: "2" } }], CLIMATE_A.id, CLIMATE_B.id);
    expect(swapped.forks).toEqual([{ path: "MT_airT.Primary", original: TEMP_B, set: { Var_Scale: "2" } }]);
  });

  it("back to the snapshot's input clears what the swap set", () => {
    const there = swapInput(tree, base, null, null, CLIMATE_A.id, CLIMATE_B.id);
    const back = swapInput(tree, there.listed, there.custom, there.forks, CLIMATE_B.id, CLIMATE_A.id);
    expect(back.listed).toEqual(base);
    expect(back.custom).toBeNull();
  });

  it("names what the draft added and what it replaces", () => {
    const lines = describeInputs(base, [CLIMATE_B.id, SOIL_S.id, "c".repeat(64)], knownInputs(tree, [CLIMATE_A, SOIL_S]), (id) => ({ [CLIMATE_A.id]: "Climate", [CLIMATE_B.id]: "Climate", [SOIL_S.id]: "Soil" })[id] ?? "");
    expect(lines.map((l) => [l.name, l.kind, l.replaces ?? null])).toEqual([
      ["Climate B", "replaces", "Climate A"],
      ["Soil S", "same", null],
      ["cccccccc", "added", null],
    ]);
  });
});

describe("mixed products", () => {
  it("says so when precipitation and air temperature come from different inputs", () => {
    const rows = datasetRows(tree, { "MT_Precip.Primary": PRECIP_B }, [...base, CLIMATE_B.id]);
    expect(mixedProducts(rows)).toEqual({ precipitation: "Climate B", temperature: "Climate A" });
    expect(mixedProducts(datasetRows(tree, null, base))).toBeNull();
  });
});

describe("the change a choice makes, as Review lists it", () => {
  it("names the dataset the snapshot read, the one chosen and its input", () => {
    const field = markedFields(tree, null)[0];
    const chosen = chooseDataset(null, null, field, PRECIP_B);
    const [entry] = describeChanges(chosen.custom, tree);
    expect(entry).toMatchObject({ path: "MT_Precip.Primary", label: "Precipitation", value: PRECIP_B });
    expect(entry.shown).toBe("A precipitation → B precipitation (Climate B)");
    expect(entry.choice).toEqual({ was: "A precipitation", now: "B precipitation", input: "Climate B" });
  });

  it("names two descriptors of one dataset by their dates", () => {
    const field = markedFields(tree, null)[0];
    const [entry] = describeChanges({ "MT_Precip.Primary": PRECIP_A_WIDE }, tree);
    expect(entry.shown).toBe("A precipitation (2000–2015) → A precipitation (1980–2018) (Climate A)");
    expect(field.path).toBe("MT_Precip.Primary");
  });

  it("reverting to the snapshot's dataset leaves no change", () => {
    const field = markedFields(tree, null)[0];
    expect(chooseDataset({ "MT_Precip.Primary": PRECIP_B }, null, field, PRECIP_A).custom).toBeNull();
  });
});

describe("file fields (ADR 0047)", () => {
  const files = fakeFileTree();
  const mixed = { ...fakeChoiceTree(), groups: [...fakeChoiceTree().groups, ...files.groups] };
  const filesBase = [NETWORKS_N.id];

  it("lists the file fields under Files, the network first, ahead of the data fields", () => {
    const rows = datasetRows(mixed, null, [...base, NETWORKS_N.id, MASKS_M.id]);
    expect(rows.map((r) => r.field.path)).toEqual([
      NETWORK_PATH,
      "Runoff_mask.maskFile",
      "Runoff_mask.attFile",
      "MT_Precip.Primary",
      "MT_airT.Primary",
      "soilAWCapacity",
    ]);
    expect(groupRows(rows)[0].category).toBe("Files");
    expect(rows[0].candidate?.name).toBe("Wyoming 5 arc-minute");
  });

  it("sets the mask's raster and table together, from either row", () => {
    const [, maskField, attField] = allFields(files.groups);
    expect(chooseFile(files, null, maskField, MASK_OTHER)).toEqual({
      "Runoff_mask.maskFile": MASK_OTHER,
      "Runoff_mask.attFile": TABLE_OTHER,
    });
    expect(chooseFile(files, null, attField, TABLE_OTHER)).toEqual({
      "Runoff_mask.maskFile": MASK_OTHER,
      "Runoff_mask.attFile": TABLE_OTHER,
    });
    // back to the snapshot's own mask: no change left
    expect(chooseFile(files, { "Runoff_mask.maskFile": MASK_OTHER, "Runoff_mask.attFile": TABLE_OTHER }, maskField, MASK_STATE)).toBeNull();
    expect(resetFile(files, { "Runoff_mask.maskFile": MASK_OTHER, "Runoff_mask.attFile": TABLE_OTHER }, attField)).toBeNull();
  });

  it("knows when the network differs from the snapshot's", () => {
    expect(networkChanged(datasetRows(files, null, filesBase))).toBe(false);
    expect(networkChanged(datasetRows(files, { Network: NET_MERRIMACK }, filesBase))).toBe(true);
    expect(networkChanged(datasetRows(files, { "Runoff_mask.maskFile": MASK_OTHER }, filesBase))).toBe(false);
  });

  it("counts a file candidate as a read of its input", () => {
    expect(readsOf(files, { "Runoff_mask.maskFile": MASK_OTHER, "Runoff_mask.attFile": TABLE_OTHER }, null, filesBase)).toEqual([MASKS_M.id]);
    const own = knownInputs(files, []);
    expect(effectiveList(filesBase, null, files, { Network: NET_MERRIMACK }, null, categoryOfInputs(own))).toEqual(filesBase);
    expect(
      effectiveList(filesBase, null, files, { "Runoff_mask.maskFile": MASK_OTHER, "Runoff_mask.attFile": TABLE_OTHER }, null, categoryOfInputs(own))
    ).toEqual([NETWORKS_N.id, MASKS_M.id]);
  });

  it("names the change as <old> → <new> (<input>)", () => {
    const shown = describeChanges({ Network: NET_MERRIMACK }, files).map((e) => [e.label, e.shown]);
    expect(shown).toEqual([["River network", "Wyoming 5 arc-minute → Merrimack subset (Networks N)"]]);
  });
});

describe("choosing other polygons", () => {
  it("drops the ID and name columns the draft chose of the old table, and keeps the polygons chosen", () => {
    const runoff = fakeRunoffMaskTree();
    const field = (path: string) => allFields(runoff.groups).find((f) => f.path === path)!;
    const chosen = {
      "Runoff_mask.maskFile": MASK_STATE, "Runoff_mask.attFile": TABLE_STATE,
      "Runoff_mask.colID": "Min", "Runoff_mask.colName": "name",
    };
    expect(chooseFile(runoff, chosen, field("Runoff_mask.maskFile"), MASK_OTHER)).toEqual({
      "Runoff_mask.maskFile": MASK_OTHER, "Runoff_mask.attFile": TABLE_OTHER,
    });
    // the same polygons again: the columns stay
    expect(chooseFile(runoff, chosen, field("Runoff_mask.attFile"), TABLE_STATE)).toEqual(chosen);
    // taking the pair back takes the columns of the table that is gone, too
    expect(resetFile(runoff, chosen, field("Runoff_mask.maskFile"))).toEqual({
      "Runoff_mask.colID": "Min", "Runoff_mask.colName": "name",
    });
  });
});

describe("applying the picker (ADR 0054)", () => {
  const field = () => markedFields(tree, null)[0];
  const copy = (original: string) => ({ path: "MT_Precip.Primary", original, set: { Var_Scale: "2" } });

  it("is the choice when no copy was edited, and the way back to the snapshot's when reset", () => {
    expect(applyChoice(tree, null, null, field(), PRECIP_B)).toEqual({ custom: { "MT_Precip.Primary": PRECIP_B } });
    expect(applyChoice(tree, { "MT_Precip.Primary": PRECIP_B }, [copy(PRECIP_B)], field(), PRECIP_A, { edited: false }, true)).toEqual({
      custom: null,
      forks: null,
    });
  });

  it("writes the copy that was edited in the picker with the choice, and none for a copy of another dataset", () => {
    expect(applyChoice(tree, null, null, field(), PRECIP_A, { edited: true, fork: copy(PRECIP_A) })).toEqual({
      custom: null,
      forks: [copy(PRECIP_A)],
    });
    // the copy belongs to the dataset it was made of: a choice of another dataset drops it
    expect(applyChoice(tree, null, null, field(), PRECIP_B, { edited: true, fork: copy(PRECIP_A) })).toEqual({
      custom: { "MT_Precip.Primary": PRECIP_B },
    });
  });

  it("takes the copy out when the person removed it, and says nothing about forks when they stay as they were", () => {
    expect(applyChoice(tree, null, [copy(PRECIP_A)], field(), PRECIP_A, { edited: true, fork: null })).toEqual({ custom: null, forks: null });
    expect(applyChoice(tree, null, [copy(PRECIP_A)], field(), PRECIP_A, { edited: true, fork: copy(PRECIP_A) })).toEqual({ custom: null });
  });
});
