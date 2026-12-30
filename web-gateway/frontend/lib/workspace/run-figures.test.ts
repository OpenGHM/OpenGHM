import { describe, expect, it } from "vitest";
import type { ComputeEstimate } from "@/lib/jobs/types";
import { fromJob } from "@/lib/workspace/draft-state";
import { fakeDataset, fakeDraft } from "@/lib/workspace/fixtures";
import { runFigures } from "@/lib/workspace/run-figures";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { SpoolCheckState } from "@/lib/workspace/use-spool-check";

const dataset = fakeDataset();
const ctx = { dataset, snapshotState: "found" } as const;
const recommended = dataset.simulation.recommendedCompute;
const local = (cores: number | null) => fromJob(fakeDraft("DRAFT", { slurm_config: { cores } }));

const ESTIMATE: ComputeEstimate = {
  cores: 3,
  walltime: "6:45:00",
  walltime_seconds: 24300,
  estimated_seconds: 16200,
  estimated_seconds_again: 9000,
  memory_bytes: 7_600_000_000,
  basis: "measured",
  simulated_days: 41,
  reference_days: 41,
  capped: false,
  reference: {},
};
const ready = (compute: ComputeEstimate | null): DraftChecksState => ({
  status: "ready",
  errors: [],
  warnings: [],
  filesChecked: true,
  compute,
});
const spool = (state: "cached" | "partial" | "none" | "unlisted" | "unknown"): SpoolCheckState => ({
  status: "ready",
  check: { state, variant: null, needed: null, missing: null, years: null, checked_at: "2026-12-03T10:00:00Z" },
});

describe("runFigures", () => {
  it("is the snapshot's recommendation when nothing was measured and the draft sets no cores", () => {
    const f = runFigures(local(null), ctx, recommended, { status: "none" });
    expect(f.cores).toBe(recommended?.cores);
    expect(f.recommended).toBe(true);
    expect(f.slurm).toBeNull();
    expect(f.cache).toBeNull();
    expect(f.time).not.toBe("Not known");
  });

  it("shows no recommended cores or time while the checks are asked again, but the draft's own cores", () => {
    const checking = runFigures(local(null), ctx, recommended, { status: "loading" });
    expect(checking.cores).toBeNull();
    expect(checking.recommended).toBe(false);
    expect(checking.checking).toBe(true);
    expect(checking.time).toBe("Checking…");
    const own = runFigures(local(5), ctx, recommended, { status: "loading" });
    expect(own.cores).toBe(5);
    expect(own.checking).toBe(false);
  });

  it("is the draft's own cores when it sets them", () => {
    const f = runFigures(local(5), ctx, recommended, { status: "none" });
    expect(f.cores).toBe(5);
    expect(f.recommended).toBe(false);
  });

  it("says the time is not known without a recommendation", () => {
    const f = runFigures(local(null), ctx, null, { status: "none" });
    expect(f.cores).toBeNull();
    expect(f.time).toBe("Not known");
  });

  it("takes the measured estimate over the recommendation: its cores, a range of times, SLURM's walltime", () => {
    const f = runFigures(local(8), ctx, recommended, ready(ESTIMATE));
    expect(f.cores).toBe(3);
    expect(f.recommended).toBe(false);
    expect(f.time).toContain("–");
    expect(f.slurm).toBe("6 h 45 min");
  });

  it("narrows the time and names the cache by what the spool check says", () => {
    const cached = runFigures(local(8), ctx, recommended, ready(ESTIMATE), spool("cached"));
    expect(cached.cache).toBe("Cached");
    expect(cached.time).not.toContain("–");
    expect(runFigures(local(8), ctx, recommended, ready(ESTIMATE), spool("partial")).cache).toBe("Partly cached");
    expect(runFigures(local(8), ctx, recommended, ready(ESTIMATE), spool("none")).cache).toBe("Not cached yet");
    expect(runFigures(local(8), ctx, recommended, ready(ESTIMATE), spool("unlisted")).cache).toBe("Some cached");
    expect(runFigures(local(8), ctx, recommended, ready(ESTIMATE), spool("unknown")).cache).toBe("Not checked");
    expect(runFigures(local(8), ctx, recommended, ready(ESTIMATE), { status: "pending" }).cache).toBe("Checking…");
    expect(runFigures(local(8), ctx, recommended, ready(ESTIMATE), { status: "failed" }).cache).toBe("Not checked");
  });
});
