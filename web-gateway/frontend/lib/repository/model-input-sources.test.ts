import { describe, expect, it } from "vitest";
import { buildSources, sourceNumbers } from "@/lib/repository/model-input-sources";

const d = (code: string, citation: string) => ({ code, init: `${code}.init`, citation });

describe("buildSources", () => {
  it("numbers distinct citations in order of first appearance", () => {
    const sources = buildSources([d("a", "B 2001"), d("b", "A 1999"), d("c", "B 2001")]);
    expect(sources.map((s) => [s.n, s.citation])).toEqual([[1, "B 2001"], [2, "A 1999"]]);
    expect(sources[0].datasets.map((x) => x.code)).toEqual(["a", "c"]);
  });

  it("keeps datasets that share a code apart", () => {
    const sources = buildSources([d("x", "C"), { code: "x", init: "other.init", citation: "C" }]);
    expect(sources[0].datasets).toHaveLength(2);
  });

  it("maps a citation to its number", () => {
    const m = sourceNumbers(buildSources([d("a", "B"), d("b", "A")]));
    expect(m.get("A")).toBe(2);
  });

  it("is empty for no datasets", () => {
    expect(buildSources([])).toEqual([]);
  });
});
