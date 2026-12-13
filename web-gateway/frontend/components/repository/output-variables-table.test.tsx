import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { OutputVariablesTable } from "@/components/repository/output-variables-table";

afterEach(cleanup);

const VARIABLES = Array.from({ length: 8 }, (_, i) => ({
  name: `var_${i}`,
  fullName: `Variable ${i}`,
  unit: "mm/day",
}));

describe("OutputVariablesTable", () => {
  it("shows the first five rows and expands to all of them", () => {
    render(<OutputVariablesTable variables={VARIABLES} />);

    expect(screen.getAllByRole("row")).toHaveLength(1 + 5);
    const more = screen.getByRole("button", { name: "Show 3 more" });
    expect(more.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(more);
    expect(screen.getAllByRole("row")).toHaveLength(1 + 8);
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("has no button for a short list", () => {
    render(<OutputVariablesTable variables={VARIABLES.slice(0, 5)} />);

    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("corner cases: no variables, many variables, long names", () => {
  it("renders an empty list as a header only, and 54 long-named variables behind one button", () => {
    const { unmount } = render(<OutputVariablesTable variables={[]} />);
    expect(screen.getAllByRole("row")).toHaveLength(1);
    expect(screen.queryByRole("button")).toBeNull();
    unmount();

    const many = Array.from({ length: 54 }, (_, i) => ({
      name: `IrrFlow_mm_${"x".repeat(80)}_${i}`,
      fullName: `Irrigation flow ${"very long ".repeat(30)}${i}`,
      unit: "m3/sec",
    }));
    render(<OutputVariablesTable variables={many} />);
    expect(screen.getAllByRole("row")).toHaveLength(1 + 5);
    fireEvent.click(screen.getByRole("button", { name: "Show 49 more" }));
    expect(screen.getAllByRole("row")).toHaveLength(1 + 54);
    // the long full name wraps instead of widening the table
    expect(screen.getByText(many[0].fullName).className).toContain("whitespace-normal");
  });
});
