import { describe, expect, it } from "vitest";
import { distinctSubcategories, splitSubcategories } from "./subcategories";

describe("distinctSubcategories", () => {
  it("keeps the distinct non-empty values in order of first appearance", () => {
    expect(
      distinctSubcategories([
        { subcategory: "B" },
        {},
        { subcategory: "A" },
        { subcategory: "B" },
        { subcategory: "" },
        { subcategory: null },
      ])
    ).toEqual(["B", "A"]);
    expect(distinctSubcategories([])).toEqual([]);
  });
});

describe("splitSubcategories", () => {
  it("shows up to max and counts the rest", () => {
    expect(splitSubcategories(["a", "b", "c"], 2)).toEqual({ shown: ["a", "b"], more: 1, hidden: ["c"] });
    expect(splitSubcategories(["a"], 4)).toEqual({ shown: ["a"], more: 0, hidden: [] });
  });
});
