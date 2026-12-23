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
    expect(draftChanges(ctx, parameters(null), null)).toEqual({ changes: [], byStep: [], sections: [], run: [], modelInputs: false, count: 0 });
  });

  it("counts a changed parameter and files it under the step that holds its key", () => {
    const tree = fakeModelParameters();
    const result = draftChanges(ctx, parameters({ "wbmParam.alpha": "8" }), tree);
    expect(result.count).toBe(1);
    expect(result.changes.map((c) => c.path)).toEqual(["wbmParam.alpha"]);
    expect(result.byStep).toHaveLength(1);
    expect(result.byStep[0].changes).toEqual(result.changes);
  });

  it("groups by the settings page's sections: a coefficient is under Model parameters, a land key under Land surface and soil, the period under When", () => {
    const tree = fakeModelParameters();
    const result = draftChanges(
      ctx,
      { ...parameters({ "wbmParam.alpha": "8", rootingDepth: "500" }), temporal_range_end: "2001-06-30" },
      tree
    );
    const sections = Object.fromEntries(result.sections.map((s) => [s.id, s.changes.map((c) => c.path)]));
    expect(sections.parameters).toEqual(["wbmParam.alpha"]);
    expect(sections.land ?? []).not.toContain("wbmParam.alpha");
    expect(result.sections.find((s) => s.id === "when")?.run.map((r) => r.field)).toEqual(["start"]);
    expect(result.sections.map((s) => s.title)).toContain("Model parameters");
    // in the page's order
    const order = result.sections.map((s) => s.id);
    expect(order.indexOf("when")).toBeLessThan(order.indexOf("parameters"));
  });

  it("files a key the tree does not place under Land surface and soil, and counts it", () => {
    const result = draftChanges(ctx, parameters({ "Not.Known": "1" }), null);
    expect(result.count).toBe(1);
    expect(result.byStep.map((e) => e.step)).toEqual(["land"]);
  });

  describe("outputs written monthly only", () => {
    const outputs = (custom: JobParameters["custom_params"], variables: string[], dataset = ctx.dataset) =>
      draftChanges({ dataset, snapshotState: "found" }, { ...parameters(custom), variables }, null);

    it("says a daily variable became monthly only, once, and not that it was removed", () => {
      const result = outputs({ Output_vars_m: "discharge" }, []);
      expect(result.run.map((r) => r.value)).toEqual(["now monthly only: discharge"]);
      expect(result.changes).toEqual([]);
      expect(result.count).toBe(1);
    });

    it("marks an added one, and reads the ones the snapshot itself writes monthly", () => {
      expect(outputs({ Output_vars_m: "runoff" }, ["discharge"]).run[0].value).toBe("+runoff (monthly only)");
      const base = fakeDataset();
      const dataset = {
        ...base,
        simulation: {
          ...base.simulation,
          outputVariables: [
            ...base.simulation.outputVariables,
            { name: "runoff", fullName: "Runoff", unit: "mm/day", monthlyOnly: true },
          ] as typeof base.simulation.outputVariables,
        },
      };
      expect(outputs(null, ["discharge"], dataset).count).toBe(0);
      const back = outputs({ Output_vars_m: "" }, ["discharge", "runoff"], dataset).run[0];
      expect(back.value).toBe("now daily: runoff");
      expect(back.was).toBe("discharge, runoff (monthly only)");
    });
  });

  describe("run settings against the snapshot", () => {
    const withRun = (over: Partial<JobParameters>): JobParameters => ({ ...parameters(null), ...over });

    it("counts a changed run period, with what the snapshot had", () => {
      const result = draftChanges(ctx, withRun({ temporal_range_end: "2001-06-30" }), null);
      expect(result.count).toBe(1);
      expect(result.run).toEqual([
        { field: "start", step: "region_period", label: "Run period", value: "2001-01-01 → 2001-06-30", was: "2001-01-01 → 2001-12-31" },
      ]);
    });

    it("counts added and removed output variables, in any order", () => {
      const result = draftChanges(ctx, withRun({ variables: ["runoff"] }), null);
      expect(result.run).toMatchObject([{ field: "variables", step: "outputs", value: "+runoff, −discharge", was: "discharge" }]);
      expect(draftChanges(ctx, withRun({ variables: ["discharge"] }), null).count).toBe(0);
    });

    it("counts a post-processing choice only when it differs from the snapshot's", () => {
      expect(draftChanges(ctx, withRun({ post_processing: "standard" }), null).count).toBe(0);
      const result = draftChanges(ctx, withRun({ post_processing: "climatology" }), null);
      expect(result.run).toMatchObject([{ field: "postProcessing", value: "climatology", was: "standard" }]);
    });

    it("counts a changed model input list once, and not again beside a swapped dataset", () => {
      const own = ctx.dataset.uses.modelInputs.map((m) => m.id);
      expect(draftChanges(ctx, parameters(null), null, own).count).toBe(0);
      const swapped = draftChanges(ctx, parameters(null), null, [...own, "extra-input"]);
      expect(swapped.modelInputs).toBe(true);
      expect(swapped.count).toBe(1);
    });

    it("compares nothing for a draft from a WBM code version", () => {
      const code = { ...ctx, dataset: null, code: {} } as never;
      expect(draftChanges(code, withRun({ temporal_range_end: "2001-06-30" }), null).count).toBe(0);
    });
  });
});
