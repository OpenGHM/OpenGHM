import { describe, expect, it } from "vitest";
import { startingValue } from "@/lib/workspace/dataset-choices";
import { fakeParamField } from "@/lib/workspace/fixtures";

const cand = (value: string, current?: boolean) => ({ value, name: value, current }) as never;

describe("startingValue", () => {
  it("keeps a value that is a listed card", () => {
    const field = fakeParamField("soilAWCapacity", { candidates: [cand("a"), cand("b", true)] });
    expect(startingValue(field, "a")).toBe("a");
  });
  it("selects the dataset the field reads now when the init's spelling matches no card", () => {
    const field = fakeParamField("soilAWCapacity", { candidates: [cand("a"), cand("/soil/AWC.nc", true)] });
    expect(startingValue(field, "NETCDF:/soil/AWC.nc:layer")).toBe("/soil/AWC.nc");
  });
  it("selects WBM's default when nothing is set and it is listed", () => {
    const field = fakeParamField("soilAWCapacity", { default: "a", candidates: [cand("a"), cand("b")] });
    expect(startingValue(field, "")).toBe("a");
  });
  it("leaves a constant as it is", () => {
    const field = fakeParamField("soilAWCapacity", { candidates: [cand("a")] });
    expect(startingValue(field, "120")).toBe("120");
  });
  it("keeps a constant the draft holds over the snapshot's dataset it replaced", () => {
    const field = fakeParamField("rootingDepth", { edit_as: "number", candidates: [cand("a"), cand("/soil/root.init", true)] });
    expect(startingValue(field, "1000")).toBe("1000");
  });
});
