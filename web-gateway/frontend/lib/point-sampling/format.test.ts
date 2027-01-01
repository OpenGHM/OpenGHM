import { describe, expect, it } from "vitest";
import type { ActionFailure } from "@/lib/jobs/types";
import type { OutputInventory } from "@/lib/repository/output";
import {
  describePointSamplingFailure,
  kmText,
  offersPointSampling,
  secondsText,
  splitVariable,
  stateText,
  variableLabel,
  variableOptions,
} from "@/lib/point-sampling/format";

const inventory: OutputInventory = {
  grid: { bounds: { west: -180, south: -90, east: 180, north: 90 }, cellSize: 0.5 },
  resolutions: {
    daily: { years: [2001], first: "2001-01-01", last: "2001-12-31" },
    monthly: { years: [2001], first: "2001-01", last: "2001-12" },
    yearly: { years: [2001], first: "2001", last: "2001" },
  },
  variables: [
    { name: "runoff", longName: "Runoff", units: "mm/d", resolutions: { daily: { years: [2001] }, monthly: { years: [2001] } } },
    { name: "discharge", longName: null, units: null, resolutions: { yearly: { years: [2001] }, climatology: { daily: {} } } },
  ],
};

const error = (code: string, message: string, status?: number): ActionFailure => ({ ok: false, reason: "error", code, message, status });

describe("offersPointSampling", () => {
  it("is for a completed run with its files, outside a preview", () => {
    expect(offersPointSampling("COMPLETED", "present", false)).toBe(true);
    expect(offersPointSampling("COMPLETED", null, false)).toBe(true);
  });
  it("is not for any other state, gone files or a preview", () => {
    for (const status of ["DRAFT", "PENDING", "SUBMITTED", "RUNNING", "COMPLETING", "FAILED", "CANCELLED", undefined])
      expect(offersPointSampling(status, "present", false)).toBe(false);
    expect(offersPointSampling("COMPLETED", "purged", false)).toBe(false);
    expect(offersPointSampling("COMPLETED", "expired", false)).toBe(false);
    expect(offersPointSampling("COMPLETED", "present", true)).toBe(false);
  });
});

describe("variableOptions", () => {
  const options = variableOptions(inventory);
  it("offers each variable at each resolution it has, with the suffix the request wants", () => {
    expect(options.map((o) => o.value)).toEqual(["runoff_d", "runoff_m", "discharge_y"]);
  });
  it("labels with the long name, units and resolution, falling back to the name", () => {
    expect(options[0].label).toBe("Runoff (mm/d), daily");
    expect(options[2].label).toBe("discharge, yearly");
  });
  it("makes the period bounds cover the last month or year", () => {
    expect(options[0].bounds).toEqual({ first: "2001-01-01", last: "2001-12-31" });
    expect(options[1].bounds).toEqual({ first: "2001-01-01", last: "2001-12-31" });
    expect(options[2].bounds).toEqual({ first: "2001-01-01", last: "2001-12-31" });
  });
  it("covers whole months and years when the files are stamped mid-month and mid-year, as WBM's are", () => {
    const [m, y] = variableOptions({
      ...inventory,
      resolutions: {
        monthly: { years: [2000, 2009], first: "2000-01-16", last: "2009-12-16" },
        yearly: { years: [2000, 2009], first: "2000-07-01", last: "2009-07-01" },
      },
      variables: [{ name: "runoff", longName: null, units: "mm/day", resolutions: { monthly: { years: [2000] }, yearly: { years: [2000] } } }],
    });
    expect(m.bounds).toEqual({ first: "2000-01-01", last: "2009-12-31" });
    expect(y.bounds).toEqual({ first: "2000-01-01", last: "2009-12-31" });
  });
  it("takes the units the MT shows at that resolution, which are the ones networkTools writes", () => {
    const [d, m] = variableOptions({
      ...inventory,
      variables: [
        {
          name: "runoff",
          longName: "Runoff",
          units: "mm/day",
          resolutions: { daily: { years: [2001], display: null }, monthly: { years: [2001], display: { units: "mm/month" } } },
        },
      ],
    });
    expect([d.units, m.units]).toEqual(["mm/day", "mm/month"]);
    expect(m.label).toBe("Runoff (mm/month), monthly");
  });
  it("never offers climatology", () => {
    expect(options.some((o) => o.value.includes("climatology"))).toBe(false);
  });
});

describe("labels and words", () => {
  it("splits a variable and its resolution", () => {
    expect(splitVariable("runoff_d")).toEqual({ name: "runoff", resolution: "daily" });
    expect(splitVariable("a_b_y")).toEqual({ name: "a_b", resolution: "yearly" });
    expect(splitVariable("runoff")).toBeNull();
  });
  it("labels from the inventory, else from the code", () => {
    expect(variableLabel("runoff_d", variableOptions(inventory))).toBe("Runoff (mm/d), daily");
    expect(variableLabel("runoff_m", null)).toBe("runoff, monthly");
    expect(variableLabel("odd", null)).toBe("odd");
  });
  it("says a cancel in flight", () => {
    expect(stateText({ state: "sampling", cancel_requested: true })).toBe("Cancelling");
    expect(stateText({ state: "sampling", cancel_requested: false })).toBe("Sampling");
    expect(stateText({ state: "done", cancel_requested: false })).toBe("Done");
  });
  it("formats distances and durations", () => {
    expect(kmText(0)).toBe("0 km");
    expect(kmText(1.23456)).toBe("1.23 km");
    expect(kmText(25.04)).toBe("25 km");
    expect(kmText(null)).toBe("");
    expect(secondsText(10.2)).toBe("10 s");
    expect(secondsText(600)).toBe("10 min");
    expect(secondsText(null)).toBeNull();
  });
});

describe("describePointSamplingFailure", () => {
  it("shows the limits with the backend's numbers", () => {
    expect(describePointSamplingFailure(error("point_sampling_limit", "You already have 2 point samplings going. Wait for one to finish."))).toContain("2 point samplings");
    expect(describePointSamplingFailure(error("point_sampling_per_run_limit", "This simulation already has 20 point samplings. Delete one to start another."))).toContain("20");
  });
  it.each([
    ["not_finished", /has finished/],
    ["files_gone", /no longer on Anvil/],
    ["point_sampling_active", /Cancel it before deleting/],
    ["point_sampling_not_active", /nothing to cancel/],
    ["point_sampling_starting", /still being sent/],
    ["not_done", /no result/],
    ["result_missing", /not on Anvil/],
    ["anvil_unreachable", /could not be reached/],
    ["anvil_not_configured", /not set up/],
  ])("words %s", (code, pattern) => {
    expect(describePointSamplingFailure(error(code, "raw backend text"))).toMatch(pattern);
  });
  it("points a too-large or unreadable result to the CSV", () => {
    expect(describePointSamplingFailure(error("result_too_large", "x"))).toContain("Download series.csv");
    expect(describePointSamplingFailure(error("result_unreadable", "bad header"))).toContain("bad header");
  });
  it("says a 422 was refused with the reason", () => {
    expect(describePointSamplingFailure(error("", "points: too many", 422))).toContain("points: too many");
  });
  it("handles a session, a missing run and an unknown failure", () => {
    expect(describePointSamplingFailure({ ok: false, reason: "session_expired" })).toMatch(/Sign in/);
    expect(describePointSamplingFailure({ ok: false, reason: "not_found" })).toMatch(/no longer exists/);
    expect(describePointSamplingFailure(error("weird", "Request failed."), "start it")).toBe("Could not start it. Try again in a moment.");
    expect(describePointSamplingFailure(error("weird", "Something specific."))).toBe("Something specific.");
  });
});
