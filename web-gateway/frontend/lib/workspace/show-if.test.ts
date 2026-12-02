import { describe, expect, it } from "vitest";
import { describeShowIf, showIfHolds, type ShowIfScope } from "@/lib/workspace/show-if";

const values: Record<string, string> = { input_form: "awc", loops: "0", method: "LRR", params: "", infiltration: "HBV" };
const scope: ShowIfScope = {
  value: (k) => (k in values ? values[k] : null),
  label: (k) => ({ input_form: "Soil water given as", infiltration: "Infiltration method", loops: "Spin-up loops" })[k] ?? null,
  optionLabel: (_k, v) => (v === "awc" ? "available water capacity" : v),
  moduleOn: (k) => (k === "irrigated_crops" ? true : k === "land_cover_et" ? false : null),
};

describe("showIfHolds", () => {
  it("reads ==, in, >, not, is empty and @enabled", () => {
    expect(showIfHolds("input_form == awc", scope)).toBe(true);
    expect(showIfHolds("input_form == fc_wp", scope)).toBe(false);
    expect(showIfHolds("method in [Muskingum, Flush]", scope)).toBe(false);
    expect(showIfHolds("method in [LRR, Flush]", scope)).toBe(true);
    expect(showIfHolds("loops > 0", scope)).toBe(false);
    expect(showIfHolds("not params", scope)).toBe(true);
    expect(showIfHolds("params is empty", scope)).toBe(true);
    expect(showIfHolds("land.land_cover.land_cover_et@enabled or water_use.use.irrigated_crops@enabled", scope)).toBe(true);
    expect(showIfHolds("land.land_cover.land_cover_et@enabled", scope)).toBe(false);
  });

  it("counts what it cannot read as applying", () => {
    expect(showIfHolds("any output name ends with _twt", scope)).toBe(true);
    expect(showIfHolds("unknown_key == x", scope)).toBe(true);
    expect(showIfHolds(null, scope)).toBe(true);
  });
});

describe("describeShowIf", () => {
  it("says a plain condition in words, and nothing for the rest", () => {
    expect(describeShowIf("input_form == awc", scope)).toBe("Used when soil water is given as available water capacity");
    expect(describeShowIf("infiltration == HBV", scope)).toBe("Used when infiltration method is HBV");
    expect(describeShowIf("loops > 0", scope)).toBe("Used when spin-up loops is above 0");
    expect(describeShowIf("a or b", scope)).toBeNull();
  });
});
