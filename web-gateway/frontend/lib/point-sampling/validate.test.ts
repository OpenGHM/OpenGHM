import { describe, expect, it } from "vitest";
import { emptyRow, endOfStep, errorCount, isIsoDate, startOfStep, validateForm, type PointSamplingForm } from "@/lib/point-sampling/validate";

const bounds = { first: "2001-01-01", last: "2001-12-31" };
const form = (over: Partial<PointSamplingForm> = {}): PointSamplingForm => ({
  variable: "runoff_d",
  start: "2001-01-01",
  end: "2001-12-31",
  snapKm: "0",
  rows: [{ key: "a", id: "p1", lon: "-105.5", lat: "40" }],
  ...over,
});

describe("isIsoDate and steps", () => {
  it("accepts real dates only", () => {
    expect(isIsoDate("2001-02-28")).toBe(true);
    expect(isIsoDate("2001-02-29")).toBe(false);
    expect(isIsoDate("2000-02-29")).toBe(true);
    expect(isIsoDate("2001-1-1")).toBe(false);
    expect(isIsoDate("")).toBe(false);
  });
  it("turns an inventory step into the first and last day it covers", () => {
    expect(startOfStep("2001")).toBe("2001-01-01");
    expect(endOfStep("2001")).toBe("2001-12-31");
    expect(endOfStep("2001-02")).toBe("2001-02-28");
    expect(endOfStep("2000-02")).toBe("2000-02-29");
    expect(endOfStep("2001-03-05")).toBe("2001-03-05");
  });
});

describe("validateForm", () => {
  it("builds the request from a good form", () => {
    const { request, errors } = validateForm(form(), bounds);
    expect(errorCount(errors)).toBe(0);
    expect(request).toEqual({
      variable: "runoff_d",
      start_date: "2001-01-01",
      end_date: "2001-12-31",
      snap_km: 0,
      points: [{ id: "p1", lon: -105.5, lat: 40 }],
    });
  });

  it("takes an empty snap distance as 0 and a number as it is", () => {
    expect(validateForm(form({ snapKm: "" }), bounds).request?.snap_km).toBe(0);
    expect(validateForm(form({ snapKm: "12.5" }), bounds).request?.snap_km).toBe(12.5);
  });

  it("refuses a snap distance outside 0 to 100 or not a number", () => {
    for (const bad of ["-1", "100.1", "abc"]) expect(validateForm(form({ snapKm: bad }), bounds).errors.snap).toBeTruthy();
    expect(validateForm(form({ snapKm: "100" }), bounds).errors.snap).toBeUndefined();
  });

  it("refuses a variable that is empty or has the wrong shape", () => {
    expect(validateForm(form({ variable: "" }), bounds).errors.variable).toMatch(/Choose/);
    expect(validateForm(form({ variable: "runoff" }), bounds).errors.variable).toMatch(/runoff_d/);
    expect(validateForm(form({ variable: "1x_d" }), bounds).errors.variable).toBeTruthy();
  });

  it("refuses dates that are not dates, out of order, or outside the run's output", () => {
    expect(validateForm(form({ start: "" }), bounds).errors.start).toBeTruthy();
    expect(validateForm(form({ end: "2001-13-01" }), bounds).errors.end).toBeTruthy();
    expect(validateForm(form({ start: "2001-06-01", end: "2001-05-01" }), bounds).errors.end).toMatch(/before/);
    expect(validateForm(form({ start: "2000-12-31" }), bounds).errors.start).toMatch(/starts on 2001-01-01/);
    expect(validateForm(form({ end: "2002-01-01" }), bounds).errors.end).toMatch(/ends on 2001-12-31/);
    expect(validateForm(form({ start: "2001-06-01", end: "2001-06-01" }), bounds).request).not.toBeNull();
  });

  it("does not check the bounds when they are not known", () => {
    expect(validateForm(form({ start: "1990-01-01" }), null).request).not.toBeNull();
  });

  it("needs a point and ignores blank rows", () => {
    expect(validateForm(form({ rows: [emptyRow("a")] }), bounds).errors.points).toMatch(/at least one/);
    const { request } = validateForm(form({ rows: [emptyRow("z"), { key: "a", id: "p1", lon: "1", lat: "2" }, emptyRow("y")] }), bounds);
    expect(request?.points).toHaveLength(1);
  });

  it("names the field of a bad row", () => {
    const { errors, request } = validateForm(
      form({ rows: [{ key: "a", id: "bad id", lon: "181", lat: "x" }] }),
      bounds
    );
    expect(request).toBeNull();
    expect(errors.rows.a.id).toContain("bad id");
    expect(errors.rows.a.lon).toMatch(/-180 and 180/);
    expect(errors.rows.a.lat).toMatch(/number/);
    expect(errorCount(errors)).toBe(3);
  });

  it("refuses a repeated id ignoring case on the second row, naming it", () => {
    const { errors } = validateForm(
      form({ rows: [{ key: "a", id: "Gauge", lon: "1", lat: "2" }, { key: "b", id: "gauge", lon: "3", lat: "4" }] }),
      bounds
    );
    expect(errors.rows.a).toBeUndefined();
    expect(errors.rows.b.id).toContain('"gauge"');
  });

  it("refuses a row with only some fields filled", () => {
    const { errors } = validateForm(form({ rows: [{ key: "a", id: "p", lon: "", lat: "" }] }), bounds);
    expect(errors.rows.a.lon).toBeTruthy();
    expect(errors.rows.a.lat).toBeTruthy();
  });

  it("allows 200 points and refuses 201", () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, id: `p${i}`, lon: "1", lat: "2" }));
    expect(validateForm(form({ rows: rows(200) }), bounds).request?.points).toHaveLength(200);
    const over = validateForm(form({ rows: rows(201) }), bounds);
    expect(over.request).toBeNull();
    expect(over.errors.points).toContain("201");
  });
});
