import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { ModelInputDatasetsTable } from "@/components/repository/model-input-datasets-table";
import type { ModelInput } from "@/lib/repository/types";

afterEach(cleanup);

const row = (init: string, extra: Partial<ModelInput["datasets"][number]> = {}) => ({
  code: "same_code",
  init,
  category: "Climate",
  citation: "Doe 2020",
  ...extra,
});

describe("ModelInputDatasetsTable", () => {
  it("shows a Subcategory column, with a dash for a dataset that has none", () => {
    render(
      <ModelInputDatasetsTable
        datasets={[row("a.init", { subcategory: "Precipitation" }), row("b.init")]}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Subcategory" })).toBeTruthy();
    expect(screen.getByText("Precipitation")).toBeTruthy();
  });

  it("lists two datasets that share a Code_Name, identified by their init path", () => {
    render(<ModelInputDatasetsTable datasets={[row("a.init"), row("b.init")]} />);
    expect(screen.getAllByText("same_code")).toHaveLength(2);
    expect(screen.getByText("a.init")).toBeTruthy();
    expect(screen.getByText("b.init")).toBeTruthy();
  });
});
