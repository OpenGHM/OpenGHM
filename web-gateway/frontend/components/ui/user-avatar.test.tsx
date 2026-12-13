import { describe, expect, it } from "vitest";
import { initialsOf } from "@/components/ui/user-avatar";

describe("initialsOf", () => {
  it("takes the first letter of the first two words", () => {
    expect(initialsOf("mia johnson smith")).toBe("MJ");
  });
  it("keeps an emoji whole instead of half a surrogate pair", () => {
    const out = initialsOf("Mia 🧑‍🔬");
    expect(out).toBe("M🧑");
    expect(Array.from(out)).toHaveLength(2);
  });
  it("is not cut short by a double space", () => {
    expect(initialsOf("Ada  Lovelace")).toBe("AL");
  });
  it("is empty for a blank string", () => {
    expect(initialsOf("   ")).toBe("");
  });
});
