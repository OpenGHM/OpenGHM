import { describe, expect, it } from "vitest";
import { draftChanges } from "@/lib/workspace/draft-changes";
import { fromJob } from "@/lib/workspace/draft-state";
import { fakeDataset, fakeDraft, fakeModelParameters } from "@/lib/workspace/fixtures";
import type { JobParameters } from "@/lib/jobs/types";

const ctx = { dataset: fakeDataset(), snapshotState: "found" } as const;
const parameters = (custom_params: JobParameters["custom_params"]): JobParameters =>
  fromJob(
    fakeDraft("DRAFT", {
      parameters: {
        temporal_range_start: "2001-01-01",
        temporal_range_end: "2001-12-31",
        spatial_domain: null,
        variables: ["discharge"],
        custom_params,
      },
    })
  ).parameters;

describe("draftChanges", () => {
  it("has none for a draft that changes nothing", () => {
    expect(draftChanges(ctx, parameters(null), null)).toEqual({ changes: [], byStep: [], count: 0 });
  });

  it("counts a changed parameter and files it under the step that holds its key", () => {
    const tree = fakeModelParameters();
    const result = draftChanges(ctx, parameters({ "wbmParam.alpha": "8" }), tree);
    expect(result.count).toBe(1);
    expect(result.changes.map((c) => c.path)).toEqual(["wbmParam.alpha"]);
    expect(result.byStep).toHaveLength(1);
    expect(result.byStep[0].changes).toEqual(result.changes);
  });

  it("files a key the tree does not place under Land surface and soil, and counts it", () => {
    const result = draftChanges(ctx, parameters({ "Not.Known": "1" }), null);
    expect(result.count).toBe(1);
    expect(result.byStep.map((e) => e.step)).toEqual(["land"]);
  });
});
