import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CoverageBar, CoverageNote, CoverageView } from "@/components/workspace/coverage-bar";

afterEach(cleanup);

const COVERAGE = { start: "2000-01-01", end: "2009-12-31" };

describe("CoverageBar", () => {
  it("draws the coverage and the period over it, for the eye only", () => {
    render(<CoverageBar coverage={COVERAGE} period={{ start: "2000-01-01", end: "2004-12-31" }} />);
    expect(screen.getByTestId("coverage-bar").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByTestId("coverage-span").style.width).toBe("100%");
    const period = screen.getByTestId("coverage-period");
    expect(period.getAttribute("data-covered")).toBe("true");
    expect(period.className).toContain("border-primary");
  });

  it("draws a period that leaves the coverage in the warning colour", () => {
    render(<CoverageBar coverage={COVERAGE} period={{ start: "2005-01-01", end: "2014-12-31" }} />);
    expect(screen.getByTestId("coverage-period").className).toContain("border-warning");
    expect(screen.getByTestId("coverage-span").style.left).toBe("0%");
  });

  it("draws the coverage alone when there is no period, and nothing for a dataset without dates", () => {
    const { unmount } = render(<CoverageBar coverage={COVERAGE} period={null} />);
    expect(screen.getByTestId("coverage-span")).toBeTruthy();
    expect(screen.queryByTestId("coverage-period")).toBeNull();
    unmount();
    const none = render(<CoverageBar coverage={null} period={{ start: "2000-01-01", end: "2001-12-31" }} />);
    expect(none.container.innerHTML).toBe("");
  });
});

describe("CoverageNote and CoverageView", () => {
  it("says only what falls short", () => {
    const { container, unmount } = render(<CoverageNote coverage={COVERAGE} period={{ start: "2000-01-01", end: "2004-12-31" }} />);
    expect(container.innerHTML).toBe("");
    unmount();
    render(<CoverageNote coverage={COVERAGE} period={{ start: "1995-01-01", end: "2004-12-31" }} />);
    expect(screen.getByText("Starts 2000-01-01, after your run starts").className).toContain("text-warning");
  });

  it("has the bar and the note together, and nothing for a climatology", () => {
    const { unmount } = render(<CoverageView coverage={COVERAGE} period={{ start: "2005-01-01", end: "2014-12-31" }} />);
    expect(screen.getByTestId("coverage-bar")).toBeTruthy();
    expect(screen.getByText("Ends 2009-12-31, before your run ends")).toBeTruthy();
    unmount();
    const clim = render(<CoverageView coverage={null} period={{ start: "2005-01-01", end: "2014-12-31" }} />);
    expect(clim.container.innerHTML).toBe("");
  });
});
