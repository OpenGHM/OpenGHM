import { describe, expect, it } from "vitest";
import { candidateRefs, cellsDiffer, coverageMark, gridLabel, gridMarks, gridPeers, judgesCoverage, networkRef, refKey } from "@/lib/workspace/dataset-coverage";
import { CLIMATE_A, PRECIP_A, fakeChoice, fakeParamField } from "@/lib/workspace/fixtures";

const NETWORK = "/wbm/data/network/05min_flwdir.tif";
const INPUT = { id: "c".repeat(64), name: "Rivers", category: "Digital river network" };

describe("dataset coverage marks", () => {
  it("says a few words for a dataset that does not cover the network, and nothing for any other state", () => {
    expect(coverageMark("smaller")).toBe("Covers a smaller area than this network");
    expect(coverageMark("partial")).toBe("Covers only part of this network");
    expect(coverageMark("covers")).toBeNull();
    expect(coverageMark("unknown")).toBeNull();
    expect(coverageMark(undefined)).toBeNull();
  });

  it("asks about the network by its model input, and has none for a file the chooser does not list", () => {
    const listed = [fakeChoice(NETWORK, INPUT, "Digital river network flow direction")];
    expect(networkRef(NETWORK, listed)).toEqual({ model_input_id: INPUT.id, value: NETWORK });
    expect(networkRef("/wbm/data/network/other.tif", listed)).toBeNull();
    expect(networkRef("", listed)).toBeNull();
    expect(networkRef(NETWORK, null)).toBeNull();
  });

  it("asks about the datasets that can be chosen, each with the model input that holds it", () => {
    const usable = fakeChoice(PRECIP_A, CLIMATE_A, "Precipitation");
    const unusable = { ...fakeChoice("/wbm/data/climate/x.init", CLIMATE_A, "Precipitation"), disabled: "no files" };
    const loose = { ...fakeChoice("/wbm/data/climate/y.init", CLIMATE_A, "Precipitation"), model_input: undefined };
    expect(candidateRefs([usable, unusable, loose])).toEqual([{ model_input_id: CLIMATE_A.id, value: PRECIP_A }]);
    expect(refKey({ model_input_id: "a", value: "b" })).not.toBe(refKey({ model_input_id: "ab", value: "" }));
  });

  it("leaves the network itself and a field meant to cover part of it alone", () => {
    expect(judgesCoverage(fakeParamField("MT_Precip.Primary", {}))).toBe(true);
    expect(judgesCoverage(fakeParamField("Network", {}))).toBe(false);
    expect(judgesCoverage(fakeParamField("Runoff_mask.maskFile", { covers_part: true }))).toBe(false);
  });
});

describe("dataset grids", () => {
  it("names a cell size as a person reads a grid", () => {
    expect(gridLabel({ x: 5 / 60, y: 5 / 60 })).toBe("5 arc-min");
    expect(gridLabel({ x: 0.1, y: 0.1 })).toBe("6 arc-min");
    expect(gridLabel({ x: 1 / 120, y: 1 / 120 })).toBe("30 arc-sec");
    expect(gridLabel({ x: 0.1, y: 1 / 120 })).toBe("6 arc-min by 30 arc-sec");
    expect(gridLabel({ x: 1000, y: 1000 })).toBe("1000");
  });

  it("tells two cell sizes apart by WBM's tolerance", () => {
    expect(cellsDiffer({ x: 0.1, y: 0.1 }, { x: 0.1000001, y: 0.1 })).toBe(false);
    expect(cellsDiffer({ x: 0.1, y: 0.1 }, { x: 1 / 120, y: 1 / 120 })).toBe(true);
  });

  const melt = fakeParamField("Glaciers.glMelt", { label: "Glacier melt discharge", same_grid: ["Glaciers.glMelt", "Glaciers.glArea"], candidates: [fakeChoice("/m.init", INPUT, "Glacier runoff")], current: "/m.init" });
  const area = fakeParamField("Glaciers.glArea", { label: "Glacier area fraction", same_grid: ["Glaciers.glMelt", "Glaciers.glArea"], candidates: [fakeChoice("/a.init", INPUT, "Glacier area")] });

  it("takes as peers the datasets the other fields of the group read now, the draft's own before the snapshot's", () => {
    expect(gridPeers(area, [melt, area], null)).toEqual([{ label: "Glacier melt discharge", ref: { model_input_id: INPUT.id, value: "/m.init" } }]);
    expect(gridPeers(melt, [melt, area], null)).toEqual([]); // glArea reads nothing
    expect(gridPeers(melt, [melt, area], { "Glaciers.glArea": "/a.init" })).toHaveLength(1);
    expect(gridPeers(fakeParamField("MT_Precip.Primary", {}), [melt, area], null)).toEqual([]);
  });

  it("marks a candidate whose cells differ from a peer's, and only then", () => {
    const peers = gridPeers(area, [melt, area], null);
    const infos = { [refKey(peers[0].ref)]: { state: "unknown" as const, cell: { x: 0.1, y: 0.1 } } };
    expect(gridMarks({ x: 1 / 120, y: 1 / 120 }, peers, infos)).toEqual(["Different grid from the glacier melt discharge (6 arc-min)"]);
    expect(gridMarks({ x: 0.1, y: 0.1 }, peers, infos)).toEqual([]);
    expect(gridMarks(null, peers, infos)).toEqual([]);
    expect(gridMarks({ x: 1 / 120, y: 1 / 120 }, peers, {})).toEqual([]);
  });
});
