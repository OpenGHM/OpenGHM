import { describe, expect, it } from "vitest";
import { candidateRefs, coverageMark, judgesCoverage, networkRef, refKey } from "@/lib/workspace/dataset-coverage";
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
