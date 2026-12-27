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
  codeStartAlignment,
  forcingCoverage,
  missingByPath,
  offersMinMax,
  periodIncomplete,
  requiredProblemText,
  slotsFor,

  withAirTemperatureForm,
  withDerivedCodeSpinup,
  withSpinupDefault,
  withSpinupFollowingStart,
  withSpinupWithinRunEnd,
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
      Network: "Pick a river network. WBM needs one.",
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

  it("lists a missing input as a problem on the step of its key, a period problem on When", () => {
    const problems = checkProblems(errors, null, emptyTree());
    expect(problems.map((p) => p.step)).toEqual(["region_period", "land", "when"]);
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

  it("reads a snapshot's own forcing that names the data file itself through the dataset the backend marks current", () => {
    const tree = emptyTree();
    const precip = (tree.groups[0] as { children: { path: string; current: string | null; candidates?: { current?: boolean }[] | null }[] }).children[0];
    precip.current = "NETCDF:/wbm/data/climate/precip/a.nc:precip";
    precip.candidates = precip.candidates!.map((c) => ({ ...c, current: true }));
    expect(forcingCoverage(tree, null)).toEqual({ start: "2000-01-01", end: "2015-12-31", limitedBy: "Precip A" });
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

describe("the default spin-up of a code draft after the run's end cut it", () => {
  it("still follows a later start", () => {
    const cut = { ...defaultSpinup("2000-01-01"), "Spinup.End": "2000-01-31" };
    expect(withSpinupFollowingStart(cut, null, "2000-01-01", "2005-01-01", null, true, "2000-01-31")).toEqual(
      defaultSpinup("2005-01-01"),
    );
  });

  it("keeps a spin-up the person shortened to some other end", () => {
    const own = { ...defaultSpinup("2000-01-01"), "Spinup.End": "2000-06-30" };
    expect(withSpinupFollowingStart(own, null, "2000-01-01", "2005-01-01", null, true, "2000-01-31")).toEqual(own);
  });
});

describe("a code draft's spin-up while the person has not set it", () => {
  type Period = { start: string; end: string };
  const P = (start: string, end: string): Period => ({ start, end });
  // the period changes the way the Period step applies them, one after the other
  const walk = (periods: Period[]) => {
    let custom: Record<string, string> | null = { ...defaultSpinup(periods[0].start) };
    for (let i = 1; i < periods.length; i++) {
      const next = withDerivedCodeSpinup(custom, null, periods[i - 1], periods[i]);
      expect(next).not.toBeUndefined();
      custom = next as Record<string, string> | null;
    }
    return custom;
  };

  it("is the default again after a period shortened and restored", () => {
    expect(walk([P("2000-01-01", "2009-12-31"), P("2000-01-01", "2000-01-31"), P("2000-01-01", "2009-12-31")])).toEqual(
      defaultSpinup("2000-01-01"),
    );
  });

  it("follows the start through a short period that is moved and restored", () => {
    expect(
      walk([
        P("2000-01-01", "2009-12-31"),
        P("2000-01-01", "2000-01-31"),
        P("2005-01-01", "2005-01-31"),
        P("2005-01-01", "2008-12-31"),
        P("2000-01-01", "2009-12-31"),
      ]),
    ).toEqual(defaultSpinup("2000-01-01"));
  });

  it("is written with its loops when the draft has none", () => {
    expect(withDerivedCodeSpinup(null, null, P("2000-01-01", "2009-12-31"), P("2001-01-01", "2009-12-31"))).toEqual(
      defaultSpinup("2001-01-01"),
    );
  });

  it("is left to the other rules once the person set it", () => {
    const own = { ...defaultSpinup("2000-01-01"), "Spinup.End": "2000-06-30" };
    expect(withDerivedCodeSpinup(own, null, P("2000-01-01", "2009-12-31"), P("2000-01-01", "2000-01-31"))).toBeUndefined();
  });
});

describe("the spin-up following the run start", () => {
  const spinTree = (start = "2000-01-01", end = "2000-12-31", loops = "10"): ModelParameters => ({
    code_version: "23.9.0",
    groups: [
      {
        kind: "group",
        key: "spinup",
        label: "Spin-up",
        doc: null,
        tier: "basic",
        children: [
          fakeParamField("Spinup.Loops", { type: "int", current: loops }),
          fakeParamField("Spinup.Start", { type: "date", current: start }),
          fakeParamField("Spinup.End", { type: "date", current: end }),
        ],
      },
    ],
  });

  it("moves a snapshot's attached spin-up by the months the start moved", () => {
    expect(withSpinupFollowingStart(null, spinTree(), "2000-01-01", "2005-01-01")).toEqual({
      "Spinup.Start": "2005-01-01",
      "Spinup.End": "2005-12-31",
    });
    expect(withSpinupFollowingStart(null, spinTree("2000-01-01", "2002-02-28", "3"), "2000-01-01", "2000-03-01")).toEqual({
      "Spinup.Start": "2000-03-01",
      "Spinup.End": "2002-04-30",
    });
  });

  it("drops the keys when the start comes back to the snapshot's", () => {
    const moved = withSpinupFollowingStart({ [PRECIP_PATH]: "/p" }, spinTree(), "2000-01-01", "2005-01-01");
    expect(withSpinupFollowingStart(moved, spinTree(), "2005-01-01", "2000-01-01")).toEqual({ [PRECIP_PATH]: "/p" });
    expect(withSpinupFollowingStart(withSpinupFollowingStart(null, spinTree(), "2000-01-01", "2005-01-01"), spinTree(), "2005-01-01", "2000-01-01")).toBeNull();
  });

  it("gets the snapshot's spin-up length back after the run was made shorter and then restored", () => {
    const tree = spinTree("2000-01-01", "2004-12-31", "2");
    // 2000-2009 -> 2003-2005: the spin-up moves to 2003 and the run's end cuts it to 2005-12-31
    const short = withSpinupFollowingStart(null, tree, "2000-01-01", "2003-01-01", null, false, "2009-12-31");
    expect(short).toEqual({ "Spinup.Start": "2003-01-01", "Spinup.End": "2007-12-31" });
    const cut = withSpinupWithinRunEnd(short, tree, "2005-12-31", "2009-12-31");
    expect(cut).toEqual({ "Spinup.Start": "2003-01-01", "Spinup.End": "2005-12-31" });
    // and back to 2000-2009: the draft shows no change
    const back = withSpinupFollowingStart(cut, tree, "2003-01-01", "2000-01-01", null, false, "2005-12-31");
    expect(back).toBeNull();
    expect(withSpinupWithinRunEnd(back, tree, "2009-12-31", "2005-12-31")).toBeNull();
  });

  it("gets the snapshot's spin-up length back after a start near the coverage's end cut it short", () => {
    const tree = spinTree("2000-01-01", "2004-12-31", "2");
    const coverage = { start: "1980-01-01", end: "2024-12-31" };
    const cut = withSpinupFollowingStart(null, tree, "2000-01-01", "2022-01-01", coverage);
    expect(cut).toEqual({ "Spinup.Start": "2022-01-01", "Spinup.End": "2024-12-31" });
    expect(withSpinupFollowingStart(cut, tree, "2022-01-01", "2000-01-01", coverage)).toBeNull();
    expect(withSpinupFollowingStart(cut, tree, "2022-01-01", "1980-01-01", coverage)).toEqual({
      "Spinup.Start": "1980-01-01",
      "Spinup.End": "1984-12-31",
    });
  });

  it("keeps a spin-up of a run in the first years AD in those years (Date.UTC reads year 1 as 1901)", () => {
    expect(defaultSpinup("0001-01-01")?.["Spinup.End"]).toBe("0001-12-31");
    expect(defaultSpinup("0099-03-01")?.["Spinup.End"]).toBe("0100-02-28");
    const tree = spinTree("2000-01-01", "2004-12-31", "10");
    expect(withSpinupFollowingStart(null, tree, "2000-01-01", "0001-01-01")).toEqual({
      "Spinup.Start": "0001-01-01",
      "Spinup.End": "0005-12-31",
    });
  });

  it("leaves a spin-up the person detached from the start, or turned off", () => {
    const own = { "Spinup.Start": "1990-01-01", "Spinup.End": "1999-12-31" };
    expect(withSpinupFollowingStart(own, spinTree(), "2000-01-01", "2005-01-01")).toEqual(own);
    expect(withSpinupFollowingStart(null, spinTree("2000-01-01", "2000-12-31", "0"), "2000-01-01", "2005-01-01")).toBeNull();
  });

  it("cuts the end at the forcing's coverage", () => {
    expect(
      withSpinupFollowingStart(null, spinTree(), "2000-01-01", "2005-01-01", { start: "1990-01-01", end: "2005-06-30" }),
    ).toEqual({ "Spinup.Start": "2005-01-01", "Spinup.End": "2005-06-30" });
  });

  it("still gives a code basis its default, and follows it", () => {
    const first = withSpinupFollowingStart(null, null, "", "2001-01-01", null, true);
    expect(first).toEqual(defaultSpinup("2001-01-01"));
    expect(withSpinupFollowingStart(first, null, "2001-01-01", "2005-01-01", null, true)).toEqual(defaultSpinup("2005-01-01"));
    const edited = { ...defaultSpinup("2001-01-01"), "Spinup.Loops": "3", "Spinup.End": "2002-12-31" };
    expect(withSpinupFollowingStart(edited, null, "2001-01-01", "2005-01-01", null, true)).toEqual(edited);
    expect(withSpinupFollowingStart(null, null, "2001-01-01", "2001-0", null, true)).toBeNull();
  });
});

describe("requiredProblemText", () => {
  const WORDS = "Choose a soil available water capacity dataset: WBM cannot run without one.";
  it("names the row and uses its wording, not the backend's sentence", () => {
    expect(requiredProblemText("soilAWCapacity", WORDS, null)).toEqual({ label: "Soil water", message: "pick a dataset." });
    expect(requiredProblemText("Network", "Choose a river network: WBM cannot run without one.", null)).toEqual({
      label: "Region",
      message: "pick a river network.",
    });
  });

  it("says only that an air temperature dataset is needed while no minimum and maximum are published", () => {
    const words = "Choose an air temperature dataset: a mean, or both a minimum and a maximum. WBM cannot run without one.";
    expect(requiredProblemText("MT_airT.Primary", words, null)).toEqual({ label: "Air temperature", message: "pick a dataset." });
  });

  it("keeps the checklist's words for a half-given minimum and maximum", () => {
    const words = "Air temperature given as a minimum and a maximum needs both: choose the maximum dataset too.";
    expect(requiredProblemText("MT_airT.airTmax", words, null)).toEqual({ label: "Maximum air temperature", message: words });
  });
});

describe("the spin-up kept inside the run's end", () => {
  const tree = (end: string, loops = "2"): ModelParameters => ({
    code_version: "23.9.0",
    groups: [
      {
        kind: "group",
        key: "spinup",
        label: "Spin-up",
        doc: null,
        tier: "basic",
        children: [
          fakeParamField("Spinup.Loops", { type: "int", current: loops }),
          fakeParamField("Spinup.Start", { type: "date", current: "2000-01-01" }),
          fakeParamField("Spinup.End", { type: "date", current: end }),
        ],
      },
    ],
  });

  it("cuts a spin-up that ends after the run to the run's last month", () => {
    expect(withSpinupWithinRunEnd(null, tree("2013-12-31"), "2009-12-31")).toEqual({ "Spinup.End": "2009-12-31" });
    expect(withSpinupWithinRunEnd({ "Spinup.End": "2013-12-31" }, tree("2002-12-31"), "2009-06-15")).toEqual({ "Spinup.End": "2009-06-30" });
  });

  it("leaves a spin-up inside the run, one that is off, or one that starts after the run ends", () => {
    expect(withSpinupWithinRunEnd(null, tree("2005-12-31"), "2009-12-31")).toBeNull();
    expect(withSpinupWithinRunEnd(null, tree("2013-12-31", "0"), "2009-12-31")).toBeNull();
    expect(withSpinupWithinRunEnd(null, tree("2013-12-31"), "1999-12-31")).toBeNull();
  });

  it("drops the key when the cut value is the tree's own", () => {
    expect(withSpinupWithinRunEnd({ "Spinup.End": "2013-12-31" }, tree("2009-12-31"), "2009-12-31")).toBeNull();
  });

  it("gets the snapshot's spin-up end back when the run end moves later again", () => {
    const t = tree("2004-12-31");
    const cut = withSpinupWithinRunEnd(null, t, "2002-12-31", "2009-12-31");
    expect(cut).toEqual({ "Spinup.End": "2002-12-31" });
    expect(withSpinupWithinRunEnd(cut, t, "2009-12-31", "2002-12-31")).toBeNull();
    // a run end that is still short of the snapshot's spin-up end gets the part that fits
    expect(withSpinupWithinRunEnd(cut, t, "2003-12-31", "2002-12-31")).toEqual({ "Spinup.End": "2003-12-31" });
  });

  it("leaves a spin-up the person ended where the run ended", () => {
    const t = tree("2004-12-31");
    // not cut by the run: the end is not the previous run's last month
    expect(withSpinupWithinRunEnd({ "Spinup.End": "2001-12-31" }, t, "2009-12-31", "2002-12-31")).toEqual({ "Spinup.End": "2001-12-31" });
  });
});

describe("codeStartAlignment", () => {
  it("is the size of an output file, a year when the draft sets none, and no rule with a Time_Series", () => {
    expect(codeStartAlignment(null)).toBe("year");
    expect(codeStartAlignment({ "MT_Code_Name.File_Size": "month" })).toBe("month");
    expect(codeStartAlignment({ "MT_Code_Name.File_Size": "day" })).toBe("none");
    expect(codeStartAlignment({ "MT_Code_Name.Time_Series": "daily{8}" })).toBeNull();
  });
});
