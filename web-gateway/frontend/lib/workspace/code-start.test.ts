import { describe, expect, it } from "vitest";
import { codeOptions } from "@/lib/workspace/code-start";
import type { WbmCodeResponse } from "@/lib/repository/types";

const pinned = { image: "wbm-tools-lite", version: "1.0.0", digest: `sha256:${"a".repeat(64)}` };

const response = (over: Partial<WbmCodeResponse> = {}): WbmCodeResponse => ({
  versions: [
    { version: "22.1.1", treeHash: "h1", status: "legacy", published: "2026-10-07" },
    { version: "23.9.0", treeHash: "h2", status: "current", published: "2026-10-07", container: pinned },
    { version: "24.1.0", treeHash: "h3", status: "current", published: "2026-11-01" },
    { version: "21.0.0", treeHash: "h4", status: "withdrawn", published: "2026-09-01", reason: "wrong routing" },
  ],
  current: ["23.9.0", "24.1.0"],
  startable: ["23.9.0"],
  latest: "24.1.0",
  readable: true,
  ...over,
});

describe("codeOptions", () => {
  it("lets only a current version with a pinned container be chosen", () => {
    const options = Object.fromEntries(codeOptions(response()).map((o) => [o.version, o]));
    expect(options["23.9.0"]).toEqual({ version: "23.9.0", startable: true, why: null });
    expect(options["24.1.0"].startable).toBe(false);
    expect(options["24.1.0"].why).toMatch(/container image/);
  });

  it("says why each of the others is not offered", () => {
    const options = Object.fromEntries(codeOptions(response()).map((o) => [o.version, o]));
    expect(options["22.1.1"].why).toMatch(/Legacy/);
    expect(options["21.0.0"].why).toMatch(/Withdrawn: wrong routing/);
  });

  it("lists the newest published first", () => {
    expect(codeOptions(response()).map((o) => o.version)).toEqual(["24.1.0", "23.9.0", "22.1.1", "21.0.0"]);
  });

  it("breaks a tie on the publish date by the number in the version, so 26.10.0 comes before 26.6.2 and 23.9.0", () => {
    const same = { treeHash: "h", status: "current" as const, published: "2026-11-27" };
    const versions = ["23.9.0", "26.6.2", "26.10.0"].map((version) => ({ ...same, version }));
    expect(codeOptions(response({ versions })).map((o) => o.version)).toEqual(["26.10.0", "26.6.2", "23.9.0"]);
  });

  it("offers nothing when the list could not be read", () => {
    expect(codeOptions(null)).toEqual([]);
    expect(codeOptions(response({ readable: false, versions: [] }))).toEqual([]);
  });

  it("trusts the backend's startable list over a version's own fields", () => {
    const options = codeOptions(response({ startable: [] }));
    expect(options.find((o) => o.version === "23.9.0")).toMatchObject({ startable: false });
  });
});
