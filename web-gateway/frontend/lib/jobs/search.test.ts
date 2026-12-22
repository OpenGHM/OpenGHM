import { describe, expect, it } from "vitest";
import { matchesWords } from "@/lib/jobs/search";

describe("matchesWords", () => {
  it("needs every word, in any order, ignoring case and extra spaces", () => {
    expect(matchesWords("CONUS tutorial 2000", "tutorial  CONUS")).toBe(true);
    expect(matchesWords("CONUS tutorial 2000", "conus 2000")).toBe(true);
    expect(matchesWords("CONUS tutorial", "conus global")).toBe(false);
    expect(matchesWords("anything", "   ")).toBe(true);
  });
});
