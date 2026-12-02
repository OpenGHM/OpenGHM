import { describe, expect, it } from "vitest";
import type { CheckFinding } from "@/lib/jobs/types";
import {
  AIR_MAX_PATH,
  AIR_MEAN_PATH,
  AIR_MIN_PATH,
  PRECIP_PATH,
  airTemperatureForm,
  dataIncomplete,
  defaultSpinup,
  forcingCoverage,
  missingByPath,
  offersMinMax,
  periodIncomplete,
  slotsFor,

  withAirTemperatureForm,
  withSpinupDefault,
  wholeYears,
} from "@/lib/workspace/code-basis";
import { checkProblems } from "@/lib/workspace/draft-checks";
import { CLIMATE_A, fakeChoice, fakeParamField } from "@/lib/workspace/fixtures";
import type { ModelParameters } from "@/lib/workspace/model-parameters";

const finding = (rule: string, paths: string[], message = "m"): CheckFinding => ({ rule, level: "error", message, paths });

/** A code basis's tree: nothing is set (`current` null) and each slot is offered datasets. */
function emptyTree(options: { minMax?: boolean } = {}): ModelParameters {
  const precip = [
    fakeChoice("/wbm/data/climate/precip/a.init", CLIMATE_A, "Precipitation", {
      name: "Precip A",
      temporal_coverage: { start: "2000-01-01", end: "2015-12-31" },
    }),
  ];
  const mean = [
    fakeChoice("/wbm/data/climate/airT/a.init", CLIMATE_A, "Mean daily air temperature", {
      name: "Temp A",
      temporal_coverage: { start: "1980-03-01", end: "2018-12-31" },
    }),
  ];
  const field = (path: string, candidates: typeof precip | null) =>
    fakeParamField(path, { type: "dataset", editable: true, candidates, current: null });
  return {
    code_version: "23.9.0",
    groups: [
      {
        kind: "group",
        key: "climate",
        label: "Climate",
        doc: null,
        tier: "basic",
        children: [
          field(PRECIP_PATH, precip),
          field(AIR_MEAN_PATH, mean),
          field(AIR_MIN_PATH, options.minMax ? mean : null),
          field(AIR_MAX_PATH, options.minMax ? mean : null),
        ],
      },
    ],
  };
}

describe("the required slots", () => {
  it("are precipitation, air temperature, soil and rooting depth, in WBM's order", () => {
    expect(slotsFor("mean").map((s) => [s.title, s.paths])).toEqual([
      ["Precipitation", ["MT_Precip.Primary"]],
      ["Air temperature", ["MT_airT.Primary"]],
      ["Soil available water capacity", ["soilAWCapacity"]],
      ["Rooting depth", ["rootingDepth"]],
    ]);
  });

  it("offer a minimum and a maximum as the other form of air temperature, and never field capacity", () => {
    const paths = slotsFor("min-max").flatMap((s) => s.paths);
    expect(paths).toContain("MT_airT.airTmin");
    expect(paths).toContain("MT_airT.airTmax");
    expect(paths).not.toContain("MT_airT.Primary");
    expect(paths).not.toContain("FieldCap");
    expect(paths).not.toContain("WiltingPoint");
  });
});

describe("the air temperature form", () => {
  it("is the mean until a minimum or a maximum is set without one", () => {
    expect(airTemperatureForm(null)).toBe("mean");
    expect(airTemperatureForm({ [AIR_MEAN_PATH]: "/x.init" })).toBe("mean");
    expect(airTemperatureForm({ [AIR_MIN_PATH]: "/n.init" })).toBe("min-max");
    expect(airTemperatureForm({ [AIR_MIN_PATH]: "/n.init", [AIR_MEAN_PATH]: "/x.init" })).toBe("mean");
  });

  it("is switched by dropping the keys of the form left", () => {
    const custom = { [AIR_MEAN_PATH]: "/m.init", [PRECIP_PATH]: "/p.init" };
    expect(withAirTemperatureForm(custom, "min-max")).toEqual({ [PRECIP_PATH]: "/p.init" });
    expect(withAirTemperatureForm({ [AIR_MIN_PATH]: "/n.init", [AIR_MAX_PATH]: "/x.init" }, "mean")).toBeNull();
  });

  it("is offered as minimum and maximum only where the tree has datasets for both", () => {
    expect(offersMinMax(emptyTree())).toBe(false);
    expect(offersMinMax(emptyTree({ minMax: true }))).toBe(true);
    expect(offersMinMax(null)).toBe(false);
  });
});

describe("what an empty slot says", () => {
  const errors = [
    finding("required_input", ["Network"], "Choose a river network: WBM cannot run without one."),
    finding("required_input", ["soilAWCapacity"], "Choose a soil dataset"),
    finding("run_period_required", ["MT_Code_Name.Run_Start", "MT_Code_Name.Run_End"]),
  ];

  it("maps each required_input error to its init key and leaves the period's rules out", () => {
    expect(missingByPath(errors)).toEqual({
      Network: "Choose a river network: WBM cannot run without one.",
      soilAWCapacity: "Choose a soil dataset",
    });
  });

  it("tells whether the data or the period is still short", () => {
    expect(dataIncomplete(errors)).toBe(true);
    expect(dataIncomplete([errors[2]])).toBe(false);
    expect(periodIncomplete(errors)).toBe(true);
    expect(periodIncomplete([errors[0]])).toBe(false);
    expect(periodIncomplete([finding("run_start_not_aligned", ["MT_Code_Name.Run_Start"])])).toBe(true);
    expect(periodIncomplete([finding("run_period_outside_forcing", ["MT_Code_Name.Run_End"])])).toBe(true);
  });

  it("lists a missing input as a problem on the step of its key, a period problem on Region and period", () => {
    const problems = checkProblems(errors, null, emptyTree());
    expect(problems.map((p) => p.step)).toEqual(["region_period", "land", "region_period"]);
    expect(problems[2]).toMatchObject({ field: "start" });
  });
});

describe("the period the forcing allows", () => {
  it("is the latest start and the earliest end of the chosen precipitation and air temperature", () => {
    const custom = { [PRECIP_PATH]: "/wbm/data/climate/precip/a.init", [AIR_MEAN_PATH]: "/wbm/data/climate/airT/a.init" };
    expect(forcingCoverage(emptyTree(), custom)).toEqual({
      start: "2000-01-01",
      end: "2015-12-31",
      limitedBy: "Precip A",
    });
  });

  it("is none while nothing that states a coverage is chosen", () => {
    expect(forcingCoverage(emptyTree(), null)).toBeNull();
    expect(forcingCoverage(null, { [PRECIP_PATH]: "x" })).toBeNull();
  });

  it("names both datasets when they limit it one at each end", () => {
    const tree = emptyTree();
    const custom = { [PRECIP_PATH]: "/wbm/data/climate/precip/a.init", [AIR_MEAN_PATH]: "/wbm/data/climate/airT/a.init" };
    const precip = tree.groups[0];
    expect(precip.kind).toBe("group");
    const covered = forcingCoverage(
      {
        ...tree,
        groups: [
          {
            ...(precip as Extract<typeof precip, { kind: "group" }>),
            children: (precip as Extract<typeof precip, { kind: "group" }>).children.map((c) =>
              c.kind === "field" && c.path === PRECIP_PATH
                ? { ...c, candidates: c.candidates!.map((k) => ({ ...k, temporal_coverage: { start: "2002-01-01", end: "2020-12-31" } })) }
                : c
            ),
          },
        ],
      },
      custom
    );
    expect(covered).toMatchObject({ start: "2002-01-01", end: "2018-12-31", limitedBy: "Precip A and Temp A" });
  });

  it("offers the whole years inside a coverage", () => {
    expect(wholeYears({ start: "2000-01-01", end: "2015-12-31" })).toEqual({ start: "2000-01-01", end: "2015-12-31" });
    expect(wholeYears({ start: "1980-03-01", end: "2018-06-30" })).toEqual({ start: "1981-01-01", end: "2017-12-31" });
    expect(wholeYears({ start: "2000-03-01", end: "2000-11-30" })).toBeNull();
    expect(wholeYears({ start: "nope", end: "2000-11-30" })).toBeNull();
  });
});

describe("the default spin-up", () => {
  it("is ten loops over the first year of the run", () => {
    expect(defaultSpinup("2001-01-01")).toEqual({
      "Spinup.Loops": "10",
      "Spinup.Start": "2001-01-01",
      "Spinup.End": "2001-12-31",
    });
    expect(defaultSpinup("2003-04-01")?.["Spinup.End"]).toBe("2004-03-31");
    expect(defaultSpinup("2000-02-29")?.["Spinup.End"]).toBe("2001-02-28");
    expect(defaultSpinup("2001-13-01")).toBeNull();
  });

  it("is written when the start is first chosen", () => {
    expect(withSpinupDefault(null, "", "2001-01-01")).toEqual(defaultSpinup("2001-01-01"));
    expect(withSpinupDefault({ [PRECIP_PATH]: "/p" }, "", "2001-01-01")).toMatchObject({ [PRECIP_PATH]: "/p", "Spinup.Loops": "10" });
  });

  it("follows the start while the person has not touched it", () => {
    const first = withSpinupDefault(null, "", "2001-01-01");
    expect(withSpinupDefault(first, "2001-01-01", "2005-01-01")).toEqual(defaultSpinup("2005-01-01"));
  });

  it("keeps a spin-up the person edited", () => {
    const edited = { ...defaultSpinup("2001-01-01"), "Spinup.Loops": "3", "Spinup.End": "2002-12-31" };
    expect(withSpinupDefault(edited, "2001-01-01", "2005-01-01")).toEqual(edited);
    expect(withSpinupDefault({ "Spinup.Loops": "0" }, "", "2001-01-01")).toEqual({ "Spinup.Loops": "0" });
  });

  it("is left alone for a start that is not a date yet", () => {
    expect(withSpinupDefault(null, "2001-01-01", "2001-0")).toBeNull();
  });
});
