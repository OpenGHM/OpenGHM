import { describe, expect, it } from "vitest";
import { MAX_PAGE, firstParam, parseDecimalParam, parsePageNumber, parseUintParam } from "./url-params";
import { SPATIAL_RES_PRESETS } from "./repository/data";
import { parseCatalogueFilters } from "./repository/url-filters";

describe("strict numeric URL params", () => {
  it("accepts only plain ASCII digits as an integer", () => {
    expect(parseUintParam("1999")).toBe(1999);
    for (const bad of ["1999.5", "1e21", "0x7e4", " ", "", "-3", "+3", "٣", "99999999999999999999999", null])
      expect(parseUintParam(bad)).toBeNull();
  });
  it("accepts a plain decimal", () => {
    expect(parseDecimalParam("0.25")).toBe(0.25);
    for (const bad of ["1e21", "0x1", " ", ".5", "Infinity"]) expect(parseDecimalParam(bad)).toBeNull();
  });
  it("keeps the repository resolution presets exactly as the filter writes them", () => {
    for (const { degrees } of SPATIAL_RES_PRESETS) {
      const written = String(degrees);
      expect(parseDecimalParam(written)).toBe(degrees);
    }
    expect(parseDecimalParam("0.08333333333333333")).toBe(5 / 60);
    expect(parseDecimalParam("0.008333333333333333")).toBe(30 / 3600);
    expect(parseDecimalParam("0." + "1".repeat(40))).toBeNull();
  });
  it("clamps and defaults the page", () => {
    expect(parsePageNumber("7")).toBe(7);
    expect(parsePageNumber("0")).toBe(1);
    expect(parsePageNumber("1e21")).toBe(1);
    expect(parsePageNumber("1e308")).toBe(1);
    expect(parsePageNumber("2.5")).toBe(1);
    expect(parsePageNumber("99999999999999999999999")).toBe(MAX_PAGE);
    expect(parsePageNumber("5000000")).toBe(MAX_PAGE);
    expect(parsePageNumber(undefined)).toBe(1);
  });
  it("drops invalid catalogue numbers so a bad shared link still lists results", () => {
    const f = parseCatalogueFilters(new URLSearchParams("year_start=1999.5&year_end=1e21&page=1e21"));
    expect([f.yearStart, f.yearEnd, f.page]).toEqual([null, null, 1]);
  });
});

describe("a repeated query key", () => {
  it("is read as its first value, not as an array a string method would crash on", () => {
    expect(firstParam(["a", "b"])).toBe("a");
    expect(firstParam("a")).toBe("a");
    expect(firstParam(undefined)).toBeUndefined();
    expect(firstParam([])).toBeUndefined();
  });
});
