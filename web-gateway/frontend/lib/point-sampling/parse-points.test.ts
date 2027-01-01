import { describe, expect, it } from "vitest";
import { idProblem, latProblem, lonProblem, parsePoints, toNumber } from "@/lib/point-sampling/parse-points";

describe("toNumber", () => {
  it("accepts plain decimals and exponents", () => {
    expect(toNumber(" -105.5 ")).toBe(-105.5);
    expect(toNumber("1e2")).toBe(100);
    expect(toNumber(".5")).toBe(0.5);
    expect(toNumber("+3")).toBe(3);
  });
  it("refuses what is not a plain number", () => {
    for (const bad of ["", " ", "abc", "1,5", "0x10", "Infinity", "NaN", "1e999", "--1"]) expect(toNumber(bad)).toBeNull();
  });
});

describe("parsePoints", () => {
  it("reads comma, semicolon, tab and blank separated lines", () => {
    const { points, problems } = parsePoints("a,1,2\nb;3;4\nc\t5\t6\nd 7 8");
    expect(problems).toEqual([]);
    expect(points).toEqual([
      { id: "a", lon: 1, lat: 2 },
      { id: "b", lon: 3, lat: 4 },
      { id: "c", lon: 5, lat: 6 },
      { id: "d", lon: 7, lat: 8 },
    ]);
  });

  it("skips a header line and blank lines, and reads CRLF", () => {
    const { points, problems } = parsePoints("id,lon,lat\r\n\r\nsite-1,-105.5,40.25\r\n");
    expect(problems).toEqual([]);
    expect(points).toEqual([{ id: "site-1", lon: -105.5, lat: 40.25 }]);
  });

  it("skips a tab-separated header with other names", () => {
    expect(parsePoints("Site_ID\tLongitude\tLatitude\nx\t1\t2").points).toEqual([{ id: "x", lon: 1, lat: 2 }]);
  });

  it("does not take a bad first row for a header when its numbers are numbers", () => {
    const { points, problems } = parsePoints("bad id,1,2");
    expect(points).toEqual([]);
    expect(problems[0].line).toBe(1);
    expect(problems[0].message).toMatch(/Line 1/);
  });

  it("reports each bad line with its number", () => {
    const { points, problems } = parsePoints("a,1,2\nb,200,2\nc,1\nd,x,2\ne,1,95\nf,3,4");
    expect(points.map((p) => p.id)).toEqual(["a", "f"]);
    expect(problems.map((p) => p.line)).toEqual([2, 3, 4, 5]);
    expect(problems[0].message).toContain("Longitude must be between -180 and 180");
    expect(problems[1].message).toContain("found 2 values");
    expect(problems[2].message).toContain("Longitude must be a number");
    expect(problems[3].message).toContain("Latitude must be between -90 and 90");
  });

  it("refuses an id outside the pattern, naming it", () => {
    const { problems } = parsePoints("a:b,1,2\nok,1,2\nx/y,1,2");
    expect(problems.map((p) => p.line)).toEqual([1, 3]);
    expect(problems[0].message).toContain('"a:b"');
  });

  it("refuses an id longer than 40 characters", () => {
    const { problems } = parsePoints(`${"a".repeat(41)},1,2`);
    expect(problems[0].message).toContain("longer than 40");
  });

  it("refuses a repeated id ignoring case and names it and the first line", () => {
    const { points, problems } = parsePoints("Alpha,1,2\nbeta,3,4\nALPHA,5,6");
    expect(points).toHaveLength(2);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toEqual({ line: 3, message: 'Line 3: the ID "ALPHA" is already used on line 1.' });
  });

  it("says so when there is nothing", () => {
    expect(parsePoints("").problems[0].line).toBeNull();
    expect(parsePoints("  \n\n").problems).toHaveLength(1);
    expect(parsePoints("id,lon,lat").problems).toHaveLength(1);
  });

  it("allows 200 points and refuses 201 as one problem of the paste", () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `p${i},1,2`).join("\n");
    expect(parsePoints(lines(200)).problems).toEqual([]);
    const over = parsePoints(lines(201));
    expect(over.problems).toHaveLength(1);
    expect(over.problems[0].line).toBeNull();
    expect(over.problems[0].message).toContain("201");
    expect(over.problems[0].message).toContain("200");
  });

  it("counts the points already in the table against the limit", () => {
    const over = parsePoints("a,1,2\nb,1,2", { max: 3, existing: ["x", "y"] });
    expect(over.problems).toHaveLength(1);
    expect(over.problems[0].message).toContain("4 points");
  });

  it("refuses an id that is already in the table, ignoring case", () => {
    const { points, problems } = parsePoints("A,1,2\nb,3,4", { existing: ["a"] });
    expect(points.map((p) => p.id)).toEqual(["b"]);
    expect(problems).toEqual([{ line: 1, message: 'Line 1: the ID "A" is already in the table.' }]);
  });

  it("accepts the range limits", () => {
    expect(parsePoints("a,-180,-90\nb,180,90").problems).toEqual([]);
  });
});

describe("idProblem", () => {
  it("refuses the name of the result's date column, whatever its case", () => {
    expect(idProblem("Date")).toMatch(/date column/);
    expect(idProblem("DATE")).toMatch(/date column/);
    expect(idProblem("date-1")).toBeNull();
  });
});

describe("lonProblem and latProblem", () => {
  it("name the field", () => {
    expect(lonProblem("181")).toMatch(/Longitude/);
    expect(latProblem("-91")).toMatch(/Latitude/);
    expect(lonProblem("10")).toBeNull();
    expect(latProblem("")).toMatch(/number/);
  });
});
