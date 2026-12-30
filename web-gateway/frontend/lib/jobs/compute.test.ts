import { describe, expect, it } from "vitest";
import type { ComputeEstimate, SpoolCheck } from "@/lib/jobs/types";
import {
  ANVIL_SHARED_MB_PER_CORE,
  automaticWalltimeLabel,
  describeCoresBelowRecommended,
  describeEstimateMemory,
  describeEstimateWalltime,
  describeHours,
  describeEstimateRange,
  describeEstimateWithCache,
  SPOOL_UNAVAILABLE_NOTE,
  SPOOL_UNLISTED_NOTE,
  spoolForDisplay,
  estimateBasisLabel,
  ESTIMATE_RANGE_NOTE,
  describeSlurmTime,
  effectiveCompute,
  estimatedRunLabel,
  estimatedRunSeconds,
  formatSlurmTime,
  withHeadroom,
  parseSlurmTime,
  postProcessingShare,
  recommendedSeconds,
  runOverLimit,
  runOverLimitFor,
  runsClimatology,
  sharedMemoryGb,
  submitBlockedReason,
  validateSlurmConfig,
} from "@/lib/jobs/compute";

describe("parseSlurmTime", () => {
  it.each([
    ["15", 900],
    ["15:00", 900],
    ["01:30:00", 5400],
    ["111:30:00", 401400],
    ["1-12", 129600],
    ["1-12:30:15", 131415],
  ])("reads %s as SLURM does", (value, seconds) => {
    expect(parseSlurmTime(value)).toBe(seconds);
  });

  it("refuses what is not a time", () => {
    expect(parseSlurmTime("soon")).toBeNull();
    expect(parseSlurmTime("")).toBeNull();
  });

  it("describes a duration for a person", () => {
    expect(describeSlurmTime("15:00")).toBe("15 min");
    expect(describeSlurmTime("22:30")).toBe("22 min 30 s");
    expect(describeSlurmTime("02:30:00")).toBe("2 h 30 min");
    expect(describeSlurmTime("111:30:00")).toBe("4 d 15 h");
  });
});

describe("withHeadroom", () => {
  // The same cases as tests/test_job_script.py: the two sides must agree.
  it.each([
    ["15:00", "37:30"],
    ["4:30:00", "7:00:00"],
    ["04:30:00", "7:00:00"],
    ["10:00", "30:00"],
    ["1:00", "16:30"],
    ["60", "1:45:00"],
    ["1-00:00:00", "36:15:00"],
    ["0:01", "15:02"],
    ["80:00:00", "96:00:00"], // 120 h would be over the limit: capped
    ["64:00:00", "96:00:00"],
    ["111:30:00", "96:00:00"], // the recommendation alone is over it
  ])("adds 50%% and 15 minutes to %s, at most the limit: %s", (value, expected) => {
    expect(withHeadroom(value)).toBe(expected);
  });

  it("is null for what is not a time", () => {
    expect(withHeadroom("soon")).toBeNull();
  });

  it("writes SLURM's format", () => {
    expect(formatSlurmTime(1350)).toBe("22:30");
    expect(formatSlurmTime(24300)).toBe("6:45:00");
  });
});

describe("a recommendation over the limit for one job", () => {
  const unset = { cores: null };
  const snapshot = (walltime: string) => ({ cores: 16, walltime });

  it("writes hours however long, the way the backend does", () => {
    expect(describeHours(111 * 3600 + 30 * 60)).toBe("111 h 30 min");
    expect(describeHours(4 * 3600)).toBe("4 h");
    expect(describeHours(22 * 60 + 30)).toBe("22 min 30 s");
  });

  it("asks for the recommendation with headroom, at most one job's limit, and says when it is cut", () => {
    expect(effectiveCompute(unset, snapshot("111:30:00"))).toMatchObject({
      walltime: "96:00:00",
      walltimeCapped: true,
    });
    expect(effectiveCompute(unset, snapshot("80:00:00"))).toMatchObject({
      walltime: "96:00:00",
      walltimeCapped: true,
    });
    expect(effectiveCompute(unset, snapshot("4:30:00"))).toMatchObject({
      walltime: "7:00:00",
      walltimeCapped: false,
    });
    expect(effectiveCompute(unset, snapshot("15:00"))).toMatchObject({
      walltime: "37:30",
      walltimeCapped: false,
    });
  });

  it("labels the estimated run time as the recommendation, with no headroom", () => {
    expect(estimatedRunLabel()).toBe("model snapshot's recommendation");
    expect(estimatedRunLabel(true)).toBe("model snapshot's recommendation + post-processing");
  });

  it("labels the automatic time for what it is", () => {
    expect(automaticWalltimeLabel()).toBe("model snapshot's recommendation + 50% + 15 min");
    expect(automaticWalltimeLabel("placeholder")).toBe("recommended + 50% + 15 min");
  });
});

describe("the estimated run time and its limit", () => {
  const snapshot = (walltime: string, postProcessingWalltime?: string) => ({
    cores: 16,
    walltime,
    ...(postProcessingWalltime ? { postProcessingWalltime } : {}),
  });

  // The same cases as tests/test_job_script.py: the two sides must agree.
  it.each([
    ["15:00", undefined, false, 15 * 60],
    ["111:30:00", undefined, false, 111 * 3600 + 30 * 60],
    ["120:00:00", undefined, false, 120 * 3600], // not capped at one job's 96 h
    ["80:00:00", "20:00:00", true, 100 * 3600],
    ["80:00:00", "20:00:00", false, 80 * 3600],
    ["0:00:01", undefined, false, 1],
  ])("%s + %s, post-processing %s is estimated at %s s", (walltime, step, postProcessing, seconds) => {
    expect(estimatedRunSeconds(snapshot(walltime, step), postProcessing)).toBe(seconds);
  });

  it("is unknown without a snapshot or with a value that is not a time", () => {
    expect(estimatedRunSeconds(null)).toBeNull();
    expect(estimatedRunSeconds(snapshot("not a time"))).toBeNull();
    expect(runOverLimit(null)).toBeNull();
  });

  it("is over the limit only above two weeks", () => {
    expect(runOverLimit(snapshot("336:00:00"))).toBeNull(); // 336 h exactly
    expect(runOverLimit(snapshot("336:00:01"))).toBe(336 * 3600 + 1);
    expect(runOverLimit(snapshot("300:00:00", "40:00:00"), true)).toBe(340 * 3600);
    expect(runOverLimit(snapshot("300:00:00", "40:00:00"))).toBeNull();
  });

  it("says how long it is estimated to take, and the limit, as the backend does", () => {
    const rec = snapshot("450:00:00");
    expect(runOverLimitFor(rec, false)!.message).toBe(
      "This simulation is estimated to take about 18 d 18 h (the reference run), over the 2-week limit for one simulation."
    );
  });

  it("names the post-processing, and offers to turn it off only when the run alone would fit", () => {
    const fits = snapshot("320:00:00", "30:00:00");
    expect(runOverLimitFor(fits, true)!.message).toBe(
      "This simulation is estimated to take about 14 d 14 h (the reference run and its post-processing), over the 2-week limit for one simulation. Turn post-processing off to run it."
    );
    const never = snapshot("360:00:00", "30:00:00");
    expect(runOverLimitFor(never, true)!.message).toBe(
      "This simulation is estimated to take about 16 d 6 h (the reference run and its post-processing), over the 2-week limit for one simulation."
    );
  });
});

describe("the limit held against the draft's estimate", () => {
  const rec = { cores: 16, walltime: "400:00:00", postProcessingWalltime: "30:00:00" };
  const estimate = (hours: number, basis: ComputeEstimate["basis"] = "measured"): ComputeEstimate => ({
    cores: 4,
    walltime: "96:00:00",
    walltime_seconds: 96 * 3600,
    estimated_seconds: hours * 3600,
    memory_bytes: 0,
    basis,
    simulated_days: 1,
    reference_days: 1,
    capped: true,
    reference: {},
  });

  it("refuses a long draft by its estimate whatever the reference walltime", () => {
    expect(runOverLimitFor({ cores: 4, walltime: "1:00:00" }, false, estimate(480))).toEqual({
      seconds: 480 * 3600,
      message:
        "This simulation is estimated to take about 20 d (estimated for this draft's period from the snapshot's measured run), over the 2-week limit for one simulation.",
    });
  });

  it("does not refuse a short draft of a snapshot whose reference run is over two weeks", () => {
    expect(runOverLimitFor(rec, false, estimate(100))).toBeNull();
  });

  it("names the network when the estimate is scaled to it", () => {
    expect(runOverLimitFor(rec, false, estimate(400, "scaled_network"))!.message).toContain(
      "estimated for this draft's period and network from the snapshot's measured run"
    );
  });

  it("offers to turn post-processing off only when the estimate without it fits", () => {
    expect(runOverLimitFor(rec, true, estimate(350))!.message).toBe(
      "This simulation is estimated to take about 14 d 14 h (estimated for this draft's period from the snapshot's measured run and its post-processing), over the 2-week limit for one simulation. Turn post-processing off to run it."
    );
    expect(runOverLimitFor(rec, true, estimate(370))!.message).not.toContain("Turn post-processing off");
  });

  it("falls back to the reference run without an estimate", () => {
    expect(runOverLimitFor(rec, false)!.seconds).toBe(400 * 3600);
    expect(runOverLimitFor(rec, false, null)!.message).toContain("(the reference run)");
  });
});

describe("validateSlurmConfig", () => {
  it("accepts unset cores and the bounds", () => {
    expect(validateSlurmConfig({ cores: null })).toEqual({});
    expect(validateSlurmConfig({ cores: 128 })).toEqual({});
  });

  it("refuses what the backend refuses", () => {
    expect(validateSlurmConfig({ cores: 0 }).cores).toBeDefined();
    expect(validateSlurmConfig({ cores: 129 }).cores).toBeDefined();
    expect(validateSlurmConfig({ cores: 1.5 }).cores).toBeDefined();
  });
});

describe("effectiveCompute", () => {
  const recommended = { cores: 16, walltime: "15:00" };

  it("falls back to the snapshot's cores, and always asks for its walltime with headroom", () => {
    expect(effectiveCompute({ cores: null }, recommended)).toMatchObject({
      cores: 16,
      coresSource: "snapshot",
      walltime: "37:30", // 15:00 recommended plus 50% and 15 minutes
    });
    expect(effectiveCompute({ cores: 4 }, recommended)).toMatchObject({
      cores: 4,
      coresSource: "draft",
      walltime: "37:30",
    });
  });
});

describe("submitBlockedReason", () => {
  const user = { role: "user", is_active: true, email_verified: true, can_run_simulations: true };

  it("lets a permitted user, staff and admin through", () => {
    expect(submitBlockedReason(user)).toBeNull();
    expect(submitBlockedReason({ ...user, role: "staff", can_run_simulations: false })).toBeNull();
    expect(submitBlockedReason({ ...user, role: "admin", can_run_simulations: false })).toBeNull();
  });

  it("explains each refusal, and leaves an unreadable profile to the backend", () => {
    expect(submitBlockedReason({ ...user, can_run_simulations: false })).toMatch(/administrator/);
    expect(submitBlockedReason({ ...user, role: "guest" })).toMatch(/administrator/);
    expect(submitBlockedReason({ ...user, email_verified: false })).toMatch(/Verify your email/);
    expect(submitBlockedReason({ ...user, is_active: false })).toMatch(/deactivated/);
    expect(submitBlockedReason(null)).toBeNull();
  });
});

describe("shared-partition memory", () => {
  it("is the figure verified on Anvil, 1896 MB a core", () => {
    expect(ANVIL_SHARED_MB_PER_CORE).toBe(1896);
  });

  it("is shown in GB with one decimal, from the total and not from the rounded per-core figure", () => {
    expect(sharedMemoryGb(1)).toBe("1.9");
    expect(sharedMemoryGb(2)).toBe("3.8");
    expect(sharedMemoryGb(3)).toBe("5.7");
    expect(sharedMemoryGb(64)).toBe("121.3"); // 64 x 1.9 would read 121.6
    expect(sharedMemoryGb(128)).toBe("242.7");
  });
});

describe("describeCoresBelowRecommended", () => {
  const rec = { cores: 64, walltime: "15:00" };
  const cores = (n: number | null) => ({ cores: n });

  it("warns, with the numbers, when cores are below the recommended count", () => {
    expect(describeCoresBelowRecommended(cores(1), rec)).toBe(
      "This model snapshot recommends 64 cores, enough memory for its simulation. " +
        "On Anvil's shared partition each core brings about 1.9 GB of memory, " +
        "so 64 cores gives about 121.3 GB and 1 core only about 1.9 GB: " +
        "the simulation may be stopped for running out of memory."
    );
  });

  it("builds the numbers from the values, and says cores in the plural", () => {
    const text = describeCoresBelowRecommended(cores(3), { cores: 16, walltime: "15:00" });
    expect(text).toContain("recommends 16 cores, enough memory for its simulation");
    expect(text).toContain("so 16 cores gives about 30.3 GB and 3 cores only about 5.7 GB:");
  });

  it("warns one core below, and never when at or above", () => {
    expect(describeCoresBelowRecommended(cores(63), rec)).toContain("and 63 cores only about 119.4 GB:");
    expect(describeCoresBelowRecommended(cores(64), rec)).toBeNull();
    expect(describeCoresBelowRecommended(cores(65), rec)).toBeNull();
    expect(describeCoresBelowRecommended(cores(128), rec)).toBeNull();
  });

  it("says nothing when cores are unset: the recommendation is used", () => {
    expect(describeCoresBelowRecommended(cores(null), rec)).toBeNull();
  });

  it("says nothing when the snapshot has no recommendation", () => {
    expect(describeCoresBelowRecommended(cores(1), null)).toBeNull();
  });

  it("leaves a value that is not a valid number of cores to the field's own error", () => {
    expect(describeCoresBelowRecommended(cores(0), rec)).toBeNull();
    expect(describeCoresBelowRecommended(cores(-2), rec)).toBeNull();
    expect(describeCoresBelowRecommended(cores(1.5), rec)).toBeNull();
  });
});

describe("a run that post-processes", () => {
  const unset = { cores: null };
  const snapshot = (walltime: string, postProcessingWalltime?: string) => ({
    cores: 16,
    walltime,
    ...(postProcessingWalltime ? { postProcessingWalltime } : {}),
  });

  it("adds the post-processing time only when the run has it and it was measured", () => {
    const recommended = snapshot("15:00", "1:30:00");
    expect(recommendedSeconds(recommended)).toBe(15 * 60);
    expect(recommendedSeconds(recommended, true)).toBe(15 * 60 + 90 * 60);
    expect(recommendedSeconds(snapshot("15:00"), true)).toBe(15 * 60);
    expect(recommendedSeconds(snapshot("not a time", "1:00:00"), true)).toBeNull();
    expect(recommendedSeconds(null, true)).toBeNull();
    expect(postProcessingShare(recommended, true)).toBe(90 * 60);
    expect(postProcessingShare(recommended, false)).toBe(0);
    expect(postProcessingShare(snapshot("15:00"), true)).toBe(0);
  });

  it("asks for the headroom of the sum, as the backend does", () => {
    // 15:00 + 1:00:00 = 1:15:00, and half as much again.
    expect(effectiveCompute(unset, snapshot("15:00", "1:00:00"), true)).toMatchObject({
      walltime: "2:07:30",
      walltimeCapped: false,
      includesPostProcessing: true,
    });
    expect(effectiveCompute(unset, snapshot("15:00", "1:00:00"))).toMatchObject({
      walltime: "37:30",
      includesPostProcessing: false,
    });
    expect(effectiveCompute(unset, snapshot("15:00"), true)).toMatchObject({
      walltime: "37:30",
      includesPostProcessing: false,
    });
    expect(effectiveCompute(unset, snapshot("80:00:00", "10:00:00"), true)).toMatchObject({
      walltime: "96:00:00",
      walltimeCapped: true,
    });
  });

  it("names the post-processing in the labels", () => {
    expect(automaticWalltimeLabel("summary", true)).toBe(
      "model snapshot's recommendation + post-processing + 50% + 15 min"
    );
    expect(automaticWalltimeLabel("placeholder", true)).toBe("recommended + post-processing + 50% + 15 min");
  });

  it("is a climatology run when the draft asks, or asks nothing and the snapshot does", () => {
    expect(runsClimatology("climatology", "standard")).toBe(true);
    expect(runsClimatology("climatology", null)).toBe(true);
    expect(runsClimatology(null, "climatology")).toBe(true);
    expect(runsClimatology(undefined, "climatology")).toBe(true);
    expect(runsClimatology("standard", "climatology")).toBe(false);
    expect(runsClimatology(null, "standard")).toBe(false);
    expect(runsClimatology(null, "none")).toBe(false);
    expect(runsClimatology(null, null)).toBe(false);
    expect(runsClimatology(null, undefined)).toBe(false);
  });
});

describe("the estimate (ADR 0048)", () => {
  const ESTIMATE: ComputeEstimate = {
    cores: 3,
    walltime: "6:45:00",
    walltime_seconds: 24300,
    estimated_seconds: 16200,
    memory_bytes: 7_600_000_000,
    basis: "measured",
    simulated_days: 41,
    reference_days: 41,
    capped: false,
    reference: {},
  };

  it("writes the run time as a range from the cached time up to the first run's", () => {
    expect(describeEstimateRange(ESTIMATE)).toBe("4 h 30 min");
    expect(describeEstimateRange({ ...ESTIMATE, estimated_seconds_again: null })).toBe("4 h 30 min");
    expect(describeEstimateRange({ ...ESTIMATE, estimated_seconds_again: 175, estimated_seconds: 307 })).toBe(
      "2 min 55 s – 5 min 7 s"
    );
    expect(describeEstimateRange({ ...ESTIMATE, estimated_seconds_again: 9000 })).toBe("2 h 30 min – 4 h 30 min");
    // not shorter, or reading alike: the single figure
    expect(describeEstimateRange({ ...ESTIMATE, estimated_seconds_again: 16200 })).toBe("4 h 30 min");
    expect(describeEstimateRange({ ...ESTIMATE, estimated_seconds_again: 20000 })).toBe("4 h 30 min");
  });

  it("refines the range by what the cache holds (ADR 0049)", () => {
    const e = { ...ESTIMATE, estimated_seconds_again: 9000 };
    const check = (state: "cached" | "partial" | "none" | "unlisted" | "unknown") => ({
      state,
      variant: "v",
      needed: 10,
      missing: 0,
      years: null,
      checked_at: new Date(2026, 10, 24, 14, 7).toISOString(),
    });
    expect(describeEstimateWithCache(e, check("cached"))).toEqual({
      time: "2 h 30 min",
      notes: ["This draft's days are in the cache (checked 14:07)"],
    });
    expect(describeEstimateWithCache(e, check("none"))).toEqual({
      time: "4 h 30 min",
      notes: ["The first run of these inputs builds its days"],
    });
    expect(describeEstimateWithCache(e, check("partial"))).toEqual({
      time: "4 h 30 min",
      notes: ["Part of this draft's days are cached; the first run builds the rest"],
    });
    expect(describeEstimateWithCache(e, check("unlisted"))).toEqual({
      time: "2 h 30 min – 4 h 30 min",
      notes: [SPOOL_UNLISTED_NOTE],
    });
    const range = { time: "2 h 30 min – 4 h 30 min", notes: [`Note: ${ESTIMATE_RANGE_NOTE}.`] };
    // asked but not answered (state unknown, or the request failed): says so, not the static range note
    const unavailable = { time: range.time, notes: [SPOOL_UNAVAILABLE_NOTE] };
    expect(describeEstimateWithCache(e, check("unknown"))).toEqual(unavailable);
    expect(describeEstimateWithCache(e, "unavailable")).toEqual(unavailable);
    expect(spoolForDisplay({ status: "ready", check: check("unknown") })).toBe("unavailable");
    expect(spoolForDisplay({ status: "failed" })).toBe("unavailable");
    expect(spoolForDisplay({ status: "none" })).toBeNull();
    expect(spoolForDisplay({ status: "pending" })).toBe("pending");
    expect(describeEstimateWithCache(e, null)).toEqual(range);
    expect(describeEstimateWithCache(e, undefined)).toEqual(range);
    expect(describeEstimateWithCache(e, "pending")).toEqual({ time: range.time, notes: [...range.notes, "Checking the cache…"] });
    // a cached answer with no shorter time to give shows the first run's
    expect(describeEstimateWithCache(ESTIMATE, check("cached")).time).toBe("4 h 30 min");
    expect(describeEstimateWithCache(ESTIMATE, "pending")).toEqual({ time: "4 h 30 min", notes: ["Checking the cache…"] });
  });

  it("says how the time came about", () => {
    expect(estimateBasisLabel(ESTIMATE)).toBe("measured for this model snapshot");
    expect(estimateBasisLabel({ ...ESTIMATE, basis: "scaled_network" })).toBe("raised for a larger river network, never below the snapshot's measured run");
    expect(estimateBasisLabel({ ...ESTIMATE, basis: "network_not_larger" })).toBe(
      "kept at the snapshot's measured run: a smaller river network is not estimated below it"
    );
    expect(estimateBasisLabel({ ...ESTIMATE, basis: "network_not_estimated" })).toBe(
      "the chosen river network's cost is not estimated"
    );
  });

  it("says what SLURM is asked for, and that a capped run goes on in more than one job", () => {
    expect(describeEstimateWalltime(ESTIMATE)).toBe("Asks SLURM for 6 h 45 min.");
    expect(describeEstimateWalltime({ ...ESTIMATE, walltime_seconds: 345600, capped: true })).toBe(
      "Asks SLURM for 4 d; the run goes on in more than one job."
    );
  });

  it("says the memory in decimal GB with one decimal", () => {
    expect(describeEstimateMemory(ESTIMATE)).toBe("for about 7.6 GB of memory");
  });
});

describe("corner cases: no measured post-processing, odd walltimes, a cached answer with no clock", () => {
  const rec = { cores: 8, walltime: "5:14:53" };

  it("treats a missing postProcessingWalltime as zero, never as a failure, and shows an unreadable check time as no time", () => {
    // a v3 snapshot that post-processes but has no measured post-processing time
    expect(effectiveCompute({ cores: null }, rec, true)).toMatchObject({
      cores: 8,
      walltime: "8:07:20",
      walltimeCapped: false,
      includesPostProcessing: false,
    });
    expect(runOverLimitFor(rec, true)).toBeNull();
    expect(postProcessingShare({ ...rec, postProcessingWalltime: "garbage" }, true)).toBe(0);
    // a recommendation SLURM cannot read: nothing is estimated, and it is shown as written
    expect(recommendedSeconds({ cores: 1, walltime: "soon" })).toBeNull();
    expect(withHeadroom("soon")).toBeNull();
    expect(describeSlurmTime("soon")).toBe("soon");
    expect(effectiveCompute({ cores: 4 }, { cores: 1, walltime: "soon" })).toMatchObject({ walltime: null, walltimeCapped: false });
    // SLURM's own shapes: days with hours only, and the cap for one job
    expect(parseSlurmTime("4-0")).toBe(4 * 86400);
    expect(withHeadroom("4-0")).toBe("96:00:00");
    expect(effectiveCompute({ cores: null }, { cores: 8, walltime: "100:00:00" }).walltimeCapped).toBe(true);
    // an estimate of 0 s and a check whose time does not parse
    expect(describeEstimateRange({ ...ESTIMATE_ZERO, estimated_seconds: 0 })).toBe("0 s");
    const check = { state: "cached", checked_at: "not a time" } as unknown as SpoolCheck;
    const note = describeEstimateWithCache({ ...ESTIMATE_ZERO, estimated_seconds_again: 60 }, check).notes[0];
    expect(note).not.toContain("checked )");
  });
});

const ESTIMATE_ZERO: ComputeEstimate = {
  cores: 3,
  walltime: "6:45:00",
  walltime_seconds: 24300,
  estimated_seconds: 16200,
  memory_bytes: 7_600_000_000,
  basis: "measured",
  simulated_days: 41,
  reference_days: 41,
  capped: false,
  reference: {},
};
