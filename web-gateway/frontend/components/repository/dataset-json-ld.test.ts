import { describe, expect, it } from "vitest";
import { jsonForScript } from "./dataset-json-ld";

describe("jsonForScript", () => {
  it("cannot close the script element or open a comment from inside a string", () => {
    const out = jsonForScript({ name: "</script><script>alert(1)</script>", d: "<!--" });
    expect(out).not.toContain("<");
    expect(JSON.parse(out)).toEqual({ name: "</script><script>alert(1)</script>", d: "<!--" });
  });
});
