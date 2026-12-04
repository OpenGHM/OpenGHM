import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { RunPeriodBar, periodBarLayout } from "@/components/workspace/run-period-bar";

afterEach(cleanup);

const COVERAGE = { start: "2000-01-01", end: "2009-12-31" };

describe("periodBarLayout", () => {
  it("puts a year of a ten-year coverage on a tenth of the axis", () => {
    const layout = periodBarLayout(COVERAGE, "2002-01-01", "2002-12-31")!;
    expect(layout.fill!.from).toBeCloseTo(0.2, 2);
    expect(layout.fill!.to).toBeCloseTo(0.3, 2);
  });

  it("fills the whole axis for the whole coverage, and labels every second year from 2000 to 2008, none past the coverage", () => {
    const layout = periodBarLayout(COVERAGE, "2000-01-01", "2009-12-31")!;
    expect(layout.fill).toEqual({ from: 0, to: 1 });
    expect(layout.ticks.map((t) => t.year)).toEqual([2000, 2002, 2004, 2006, 2008]);
    expect(layout.ticks[0].at).toBe(0);
    expect(layout.ticks[4].at).toBeCloseTo(0.8, 2);
  });

  it("labels only years whose January 1 is inside the coverage", () => {
    const years = (end: string) =>
      periodBarLayout({ start: "2000-01-01", end }, "2000-01-01", end)!.ticks.map((t) => t.year);
    expect(years("2001-12-31")).toEqual([2000, 2001]);
    expect(years("2002-01-01")).toEqual([2000, 2001, 2002]);
    expect(years("2001-06-30")).toEqual([2000, 2001]);
    expect(
      periodBarLayout({ start: "2000-03-01", end: "2001-12-31" }, "2000-03-01", "2001-12-31")!.ticks.map((t) => t.year)
    ).toEqual([2001]);
  });

  it("clips a period that runs outside the coverage", () => {
    const layout = periodBarLayout(COVERAGE, "1990-01-01", "2020-12-31")!;
    expect(layout.fill).toEqual({ from: 0, to: 1 });
  });

  it("draws no period for dates that do not make one", () => {
    expect(periodBarLayout(COVERAGE, "2005-01-01", "2004-12-31")!.fill).toBeNull();
    expect(periodBarLayout(COVERAGE, "", "2004-12-31")!.fill).toBeNull();
    expect(periodBarLayout(COVERAGE, "2001-02-30", "2004-12-31")!.fill).toBeNull();
    expect(periodBarLayout(COVERAGE, "2012-01-01", "2013-12-31")!.fill).toBeNull();
  });

  it("draws nothing when the coverage is not two dates in order", () => {
    expect(periodBarLayout({ start: "", end: "2009-12-31" }, "2000-01-01", "2000-12-31")).toBeNull();
    expect(
      periodBarLayout({ start: "2009-12-31", end: "2000-01-01" }, "2000-01-01", "2000-12-31")
    ).toBeNull();
  });

  it("keeps a long coverage to a few ticks", () => {
    const layout = periodBarLayout({ start: "1900-01-01", end: "2099-12-31" }, "2000-01-01", "2000-12-31")!;
    expect(layout.ticks.length).toBeLessThanOrEqual(6);
    expect(layout.ticks.length).toBeGreaterThan(1);
  });
});

describe("RunPeriodBar", () => {
  it("is hidden from assistive technology and draws the period and the years", () => {
    render(<RunPeriodBar coverage={COVERAGE} start="2000-01-01" end="2001-12-31" />);
    const bar = screen.getByTestId("run-period-bar");
    expect(bar.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByTestId("run-period-fill").getAttribute("style")).toMatch(/width: 20\.0\d%/);
    expect(bar.textContent).toBe("20002002200420062008");
  });

  it("renders nothing without a coverage", () => {
    const { container } = render(<RunPeriodBar coverage={null} start="2000-01-01" end="2001-12-31" />);
    expect(container.firstChild).toBeNull();
  });
});
