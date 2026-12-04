import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

import {
  modelInputsSummary,
  SnapshotModelInputs,
  type LinkedModelInputView,
} from "@/components/repository/snapshot-model-inputs";
import type { ModelInput } from "@/lib/repository/types";

afterEach(cleanup);

const input = (name: string, category: string, period?: { start: string; end: string }, n = 3) =>
  ({
    category,
    about: { name },
    coverage: { temporalCoverage: period },
    datasets: Array.from({ length: n }, (_, i) => ({ init: `${i}.init` })),
  }) as unknown as ModelInput;

const inputs: LinkedModelInputView[] = [
  { id: "id-climate", found: input("Ancillary: Climate", "Climate", { start: "1980-01-01", end: "2019-12-31" }, 5) },
  { id: "id-soil", found: input("Ancillary: Soil", "Soil") },
  { id: "abcdefghijklmnop", found: null },
];

describe("SnapshotModelInputs", () => {
  it("titles the section with the count and anchors it", () => {
    const { container } = render(<SnapshotModelInputs inputs={inputs} />);
    expect(screen.getByRole("heading", { name: "Model inputs (3)" })).toBeTruthy();
    expect(container.querySelector("#model-inputs")?.className).toContain("scroll-mt-24");
  });

  it("shows category, datasets and period, or Climatological, with an Open link", () => {
    render(<SnapshotModelInputs inputs={inputs} />);
    const rows = screen.getAllByRole("listitem");
    expect(within(rows[0]).getByText("Climate")).toBeTruthy();
    expect(within(rows[0]).getByText("5 datasets · 1980–2019")).toBeTruthy();
    expect(within(rows[1]).getByText("3 datasets · Climatological")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open model input Ancillary: Climate" });
    expect(link.getAttribute("href")).toBe("/repository/model-inputs/id-climate");
  });

  it("shows only the id prefix for an input the catalogue does not hold", () => {
    render(<SnapshotModelInputs inputs={inputs} />);
    const row = screen.getAllByRole("listitem")[2];
    expect(within(row).getByText("abcdefghijkl…")).toBeTruthy();
    expect(within(row).queryByRole("link")).toBeNull();
    expect(row.textContent).not.toContain("datasets");
  });
});

describe("modelInputsSummary", () => {
  it("counts and lists categories in order, unknown for a missing input", () => {
    expect(modelInputsSummary(inputs)).toBe("3 · Climate, Soil, unknown");
  });
});
