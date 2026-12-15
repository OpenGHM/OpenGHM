import { describe, expect, it } from "vitest";
import { FORMS, formOf, offeredForms, type ShowEnv } from "./show-env";

const env: ShowEnv = { tree: null, custom: null, opened: new Set(), chosen: {} };

describe("offeredForms", () => {
  it("does not offer soil water as field capacity and wilting point: the catalogue has no dataset for either", () => {
    expect(offeredForms(FORMS.soil_water).map((o) => o.value)).toEqual(["awc"]);
  });

  it("offers both forms of air temperature", () => {
    expect(offeredForms(FORMS.air_temp).map((o) => o.value)).toEqual(["mean", "min_max"]);
  });

  it("still reads a form that is not offered", () => {
    expect(formOf(FORMS.soil_water, { ...env, chosen: { soil_water: "fc_wp" } }, "soil_water")).toBe("fc_wp");
  });
});
