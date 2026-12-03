import { describe, expect, it } from "vitest";
import {
  coverageBarLayout,
  coverageState,
  coverageYears,
  coversPeriod,
  coveringFirst,
  declaresLonger,
  describeCoverageMeta,
  describeMeta,
  regionName,
  rowCategory,
  rowName,
  rowTitle,
  presentedAsRow,
} from "@/lib/workspace/data-view";
import {
  chooseChange,
  datasetRows,
  pickerTitle,
  resetChange,
} from "@/lib/workspace/dataset-choices";
import {
  BASIN_GLOBAL,
  CLIMATE_A,
  MASK_OTHER,
  NET_GLOBAL,
  PRECIP_A_WIDE,
  PRECIP_B,
  TABLE_OTHER,
  fakeDataTree,
} from "@/lib/workspace/fixtures";
import type { CustomParams, DatasetCandidate } from "@/lib/workspace/model-parameters";

const LISTED = [CLIMATE_A.id];
const rowsOf = (custom: CustomParams | null = null) => datasetRows(fakeDataTree(), custom, LISTED);
const field = (path: string) => {
  const found = rowsOf().find((r) => r.field.path === path);
  if (!found) throw new Error(path);
  return found.field;
};

describe("regionName", () => {
  it("drops the words flow direction wherever they are", () => {
    expect(regionName("Wyoming 5 arc-minute flow direction")).toBe("Wyoming 5 arc-minute");
    expect(regionName("CONUS 5 arc-minute flow direction, Mississippi patched")).toBe(
      "CONUS 5 arc-minute, Mississippi patched"
    );
    expect(regionName("Merrimack River (station 210) flow direction subset")).toBe(
      "Merrimack River (station 210) subset"
    );
    expect(regionName("Global 5 arc-minute Flow Direction")).toBe("Global 5 arc-minute");
  });

  it("keeps a name that is nothing but the phrase", () => {
    expect(regionName("flow direction")).toBe("flow direction");
  });
});

describe("coverage against the run period", () => {
  const coverage = { start: "1980-01-01", end: "2018-12-31" };

  it("says nothing when the dataset covers the whole run", () => {
    expect(coverageState(coverage, { start: "2000-01-01", end: "2009-12-31" })).toEqual({ state: "covers", message: null });
    expect(coverageState(coverage, { start: "1980-01-01", end: "2018-12-31" }).state).toBe("covers");
  });

  it("says where a dataset ends before the run does", () => {
    expect(coverageState({ start: "2000-01-01", end: "2015-12-31" }, { start: "2010-01-01", end: "2018-12-31" })).toEqual({
      state: "ends-before",
      message: "Ends 2015-12-31, before your run ends",
    });
  });

  it("says where a dataset starts after the run does", () => {
    expect(coverageState({ start: "1990-01-01", end: "2018-12-31" }, { start: "1985-01-01", end: "1999-12-31" })).toEqual({
      state: "starts-after",
      message: "Starts 1990-01-01, after your run starts",
    });
  });

  it("says so when the dataset is inside the run at both ends", () => {
    expect(coverageState({ start: "1990-01-01", end: "2000-12-31" }, { start: "1985-01-01", end: "2010-12-31" })).toEqual({
      state: "inside",
      message: "Covers only 1990-01-01 to 2000-12-31 of your run",
    });
  });

  it("has a state of its own for a climatology, and compares nothing without dates", () => {
    expect(coverageState(null, { start: "2000-01-01", end: "2001-12-31" })).toEqual({ state: "climatology", message: null });
    expect(coverageState(undefined, { start: "2000-01-01", end: "2001-12-31" }).state).toBe("unknown");
    expect(coverageState(coverage, { start: "2000-02-30", end: "2001-12-31" }).state).toBe("unknown");
    expect(coverageState(coverage, { start: "2002-01-01", end: "2001-12-31" }).state).toBe("unknown");
    expect(coverageState(coverage, null).state).toBe("unknown");
  });

  it("coversPeriod is a yes, a no or not known", () => {
    expect(coversPeriod(coverage, { start: "2000-01-01", end: "2001-12-31" })).toBe(true);
    expect(coversPeriod(coverage, { start: "2000-01-01", end: "2020-12-31" })).toBe(false);
    expect(coversPeriod(null, { start: "2000-01-01", end: "2020-12-31" })).toBeNull();
    expect(coversPeriod(coverage, null)).toBeNull();
  });

  it("names the years of a coverage", () => {
    expect(coverageYears(coverage)).toBe("1980–2018");
    expect(coverageYears({ start: "2000-01-01", end: "2000-12-31" })).toBe("2000");
    expect(coverageYears(null)).toBeNull();
  });

  it("puts the datasets that cover the period before those that do not, each part in its order", () => {
    const a = { name: "a", temporal_coverage: { start: "2000-01-01", end: "2015-12-31" } };
    const b = { name: "b", temporal_coverage: { start: "1980-01-01", end: "2018-12-31" } };
    const c = { name: "c", temporal_coverage: null };
    const d = { name: "d", temporal_coverage: { start: "2000-01-01", end: "2002-12-31" } };
    const period = { start: "2010-01-01", end: "2017-12-31" };
    expect(coveringFirst([a, b, c, d], period).map((x) => x.name)).toEqual(["b", "c", "a", "d"]);
    // with no period to hold them against, nothing moves
    expect(coveringFirst([a, b, c, d], null).map((x) => x.name)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("coverageBarLayout", () => {
  it("lays the coverage and the period on one axis", () => {
    const layout = coverageBarLayout({ start: "2000-01-01", end: "2009-12-31" }, { start: "2000-01-01", end: "2004-12-31" })!;
    expect(layout.coverage.from).toBe(0);
    expect(layout.coverage.to).toBe(1);
    expect(layout.period!.from).toBe(0);
    expect(layout.period!.to).toBeCloseTo(0.5, 2);
    expect(layout.covered).toBe(true);
  });

  it("widens the axis to a period that leaves the coverage, and says it is not covered", () => {
    const layout = coverageBarLayout({ start: "2000-01-01", end: "2009-12-31" }, { start: "2005-01-01", end: "2014-12-31" })!;
    expect(layout.covered).toBe(false);
    expect(layout.coverage.from).toBe(0);
    expect(layout.coverage.to).toBeCloseTo(10 / 15, 2);
    expect(layout.period!.from).toBeCloseTo(5 / 15, 2);
    expect(layout.period!.to).toBe(1);
  });

  it("draws the coverage alone when the period is not a period yet, and nothing without dates", () => {
    const layout = coverageBarLayout({ start: "2000-01-01", end: "2009-12-31" }, { start: "", end: "2004-12-31" })!;
    expect(layout.period).toBeNull();
    expect(layout.covered).toBe(true);
    expect(coverageBarLayout(null, { start: "2000-01-01", end: "2001-12-31" })).toBeNull();
    expect(coverageBarLayout(undefined, null)).toBeNull();
  });
});

describe("describeMeta", () => {
  const candidate = (over: Partial<DatasetCandidate>): DatasetCandidate => ({
    value: "/x",
    name: "x",
    code: "x",
    time_series: "daily",
    unit: "mm/day",
    disabled: null,
    temporal_coverage: { start: "1980-01-01", end: "2018-12-31" },
    ...over,
  });

  it("is the time step, the unit and the years", () => {
    expect(describeMeta(candidate({}))).toBe("Daily · mm/day · 1980–2018");
  });

  it("says Climatology for a climatology, which has no dates", () => {
    expect(describeMeta(candidate({ temporal_coverage: null, time_series: "yearly_clim" }))).toBe("Climatology · mm/day");
    // a static dataset has no dates either, and is not a climatology
    expect(describeMeta(candidate({ temporal_coverage: null, time_series: "", unit: "" }))).toBe("");
    expect(describeMeta(candidate({ time_series: "monthly_mean" }))).toBe("Monthly mean · mm/day · 1980–2018");
  });

  it("is empty for a file, and the field's unit for a dataset the catalogue does not list", () => {
    expect(describeMeta(candidate({ kind: "raster" }))).toBe("");
    expect(describeMeta(null, "mm/m")).toBe("mm/m");
    expect(describeMeta(null)).toBe("");
  });
});

describe("rowCategory", () => {
  it("starts the category of a file row from its model input", () => {
    const crop = rowsOf().find((r) => r.field.path === "Irrigation.CropParFile")!;
    expect(crop.category).toBe("Files");
    expect(rowCategory(crop)).toBe("Crops");
  });
});

describe("presentedAsRow: which fields are rows of their own", () => {
  it("is the river network and the climate datasets, with or without a value", () => {
    const rows = rowsOf();
    const of = (path: string) => rows.find((r) => r.field.path === path)!;
    expect(presentedAsRow(of("Network").field, of("Network"))).toBe(true);
    expect(presentedAsRow(of("MT_Precip.Primary").field, of("MT_Precip.Primary"))).toBe(true);
    // a field that reads nothing yet is told by the input its candidates come from
    expect(presentedAsRow(of("MT_airT.Primary").field)).toBe(true);
  });

  it("is not a soil dataset, a file, or the polygon pair", () => {
    const rows = rowsOf();
    const of = (path: string) => rows.find((r) => r.field.path === path)!;
    expect(presentedAsRow(of("soilAWCapacity").field, of("soilAWCapacity"))).toBe(false);
    expect(presentedAsRow(of("Irrigation.CropParFile").field, of("Irrigation.CropParFile"))).toBe(false);
    expect(presentedAsRow(of("Runoff_mask.maskFile").field)).toBe(false);
  });
});

describe("what a row is called", () => {
  it("names the region and the polygons, and the rest by their subcategory", () => {
    expect(rowTitle(field("Network"))).toBe("Region");
    expect(rowTitle(field("Runoff_mask.basinIDFile"))).toBe("Basin ID raster");
    expect(rowTitle(field("Runoff_mask.maskFile"))).toBe("Aggregation polygons");
    expect(rowTitle(field("Runoff_mask.attFile"))).toBe("Aggregation polygons");
    expect(rowTitle(field("MT_Precip.Primary"))).toBe("Precipitation");
  });

  it("names the network's row as a region and the others by their dataset", () => {
    const rows = rowsOf();
    expect(rowName(rows.find((r) => r.field.path === "Network")!)).toBe("Wyoming 5 arc-minute");
    expect(rowName(rows.find((r) => r.field.path === "MT_Precip.Primary")!)).toBe("A precipitation");
    // a file the catalogue does not list: its file name
    expect(rowName(rows.find((r) => r.field.path === "soilAWCapacity")!)).toBe("AWC.nc:layer");
  });
});

describe("a choice, and its way back", () => {
  const tree = fakeDataTree();

  it("writes a dataset as a change of custom_params", () => {
    expect(chooseChange(tree, null, null, field("MT_Precip.Primary"), PRECIP_A_WIDE)).toEqual({ custom: { "MT_Precip.Primary": PRECIP_A_WIDE } });
  });

  it("writes a mask with the table it is paired with, and the way back takes both", () => {
    const chosen = chooseChange(tree, null, null, field("Runoff_mask.maskFile"), MASK_OTHER);
    expect(chosen).toEqual({ custom: { "Runoff_mask.maskFile": MASK_OTHER, "Runoff_mask.attFile": TABLE_OTHER } });
    expect(resetChange(tree, chosen.custom, null, field("Runoff_mask.maskFile"))).toEqual({ custom: null });
  });

  it("writes a region and a basin raster each on its own", () => {
    expect(chooseChange(tree, null, null, field("Network"), NET_GLOBAL).custom).toEqual({ Network: NET_GLOBAL });
    expect(chooseChange(tree, null, null, field("Runoff_mask.basinIDFile"), BASIN_GLOBAL).custom).toEqual({ "Runoff_mask.basinIDFile": BASIN_GLOBAL });
  });

  it("drops the copy of a dataset that another replaces, and says so", () => {
    const forks = [{ path: "MT_Precip.Primary", original: PRECIP_A_WIDE, set: { Var_Scale: "2" } }];
    expect(chooseChange(tree, null, forks, field("MT_Precip.Primary"), PRECIP_B)).toEqual({
      custom: { "MT_Precip.Primary": PRECIP_B },
      forks: null,
    });
    expect(resetChange(tree, { "MT_Precip.Primary": PRECIP_A_WIDE }, forks, field("MT_Precip.Primary"))).toEqual({ custom: null, forks: null });
  });

  it("titles the picker by what is chosen", () => {
    expect(pickerTitle(field("Network"))).toBe("Choose a region");
    expect(pickerTitle(field("Runoff_mask.maskFile"))).toBe("Choose aggregation polygons");
    expect(pickerTitle(field("Runoff_mask.basinIDFile"))).toBe("Choose a file for Basin ID raster");
    expect(pickerTitle(field("MT_Precip.Primary"))).toBe("Choose a dataset for Precipitation");
  });
});

describe("the line under a row of the settings page (ADR 0054)", () => {
  const field = (path: string) => {
    const found = fakeDataTree()
      .groups.flatMap((g) => (g.kind === "group" ? g.children : []))
      .find((n) => n.kind === "field" && n.path === path);
    if (found?.kind !== "field") throw new Error(path);
    return found;
  };

  it("says what the dataset covers, and a network what it states of itself", () => {
    const precip = field("MT_Precip.Primary").candidates![0];
    expect(describeCoverageMeta(precip)).toBe("Daily · mm/day · covers 2000–2015");
    expect(describeCoverageMeta(field("Network").candidates![0])).toBe("5 arc-min · 67,480 cells");
  });

  it("says a dataset the repository does not list is the snapshot's own file", () => {
    expect(describeCoverageMeta(null, "mm")).toBe("mm · the snapshot's own file");
    expect(describeCoverageMeta(null)).toBe("the snapshot's own file");
  });

  it("tells the descriptor that declares more years under the same name", () => {
    const [own, wide, other] = field("MT_Precip.Primary").candidates!;
    expect(declaresLonger(wide, own)).toBe(true);
    expect(declaresLonger(own, wide)).toBe(false);
    expect(declaresLonger(own, own)).toBe(false);
    // another product is not a longer descriptor of the snapshot's
    expect(declaresLonger({ ...other, temporal_coverage: { start: "1900-01-01", end: "2100-12-31" } }, own)).toBe(false);
    expect(declaresLonger(wide, null)).toBe(false);
  });
});
