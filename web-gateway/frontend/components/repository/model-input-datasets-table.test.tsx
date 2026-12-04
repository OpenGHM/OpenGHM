import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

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
  it("groups by subcategory in order of appearance, no-subcategory last, with counts", () => {
    render(
      <ModelInputDatasetsTable
        datasets={[
          row("a.init", { subcategory: "Wind" }),
          row("b.init"),
          row("c.init", { subcategory: "Precipitation" }),
          row("d.init", { subcategory: "Wind" }),
        ]}
      />,
    );
    const text = screen.getAllByRole("row").map((r) => r.textContent ?? "");
    const heads = text.filter((t) => /^(Wind|Precipitation|No subcategory)\d$/.test(t));
    expect(heads).toEqual(["Wind2", "Precipitation1", "No subcategory1"]);
    expect(screen.queryByRole("columnheader", { name: "Subcategory" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Source" })).toBeTruthy();
  });

  it("breaks the init path only after slashes", () => {
    const { container } = render(<ModelInputDatasetsTable datasets={[row("data_init/crops/a.init")]} />);
    expect(container.querySelectorAll("wbr")).toHaveLength(2);
    expect(screen.getByTitle("data_init/crops/a.init").textContent).toBe("data_init/crops/a.init");
  });

  it("links each row to its numbered source", () => {
    render(<ModelInputDatasetsTable datasets={[row("a.init"), row("b.init", { citation: "Roe 2019" })]} />);
    expect(screen.getAllByRole("link", { name: "Source 1" })[0].getAttribute("href")).toBe("#source-1");
    expect(screen.getByRole("link", { name: "Source 2" }).getAttribute("href")).toBe("#source-2");
  });

  it("lists two datasets that share a Code_Name, identified by their init path", () => {
    render(<ModelInputDatasetsTable datasets={[row("a.init"), row("b.init")]} />);
    expect(screen.getAllByText("same_code")).toHaveLength(2);
    expect(screen.getByText("a.init")).toBeTruthy();
    expect(screen.getByText("b.init")).toBeTruthy();
  });

  it("limits rows across groups until Show more", () => {
    const many = Array.from({ length: 10 }, (_, i) => row(`${i}.init`, { subcategory: i < 8 ? "A" : "B" })) as unknown as ModelInput["datasets"];
    render(<ModelInputDatasetsTable datasets={many} />);
    const header = () => screen.queryAllByRole("row").find((r) => r.textContent === "B2");
    expect(header()).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: /Show 2 more/ }));
    expect(header()).toBeTruthy();
  });

  it("counts a group's every dataset while collapsed, and fills the rows in grouped order", () => {
    // Interleaved subcategories: the collapsed rows are the first of A, then B, not the first in the array.
    const many = Array.from({ length: 12 }, (_, i) => row(`${i}.init`, { subcategory: i % 2 === 0 ? "A" : "B" })) as unknown as ModelInput["datasets"];
    render(<ModelInputDatasetsTable datasets={many} />);
    const heads = screen.getAllByRole("row").map((r) => r.textContent ?? "").filter((t) => /^[AB]\d+$/.test(t));
    expect(heads).toEqual(["A6", "B6"]);
    expect(screen.getByText("10.init")).toBeTruthy();
    expect(screen.queryByText("5.init")).toBeNull();
  });

  it("lists a jump chip per group in table order with counts", () => {
    render(
      <ModelInputDatasetsTable
        datasets={[row("a.init", { subcategory: "Wind" }), row("b.init"), row("c.init", { subcategory: "Precipitation" }), row("d.init", { subcategory: "Wind" })]}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "Jump to a subcategory" });
    const chips = Array.from(nav.querySelectorAll("a")).map((a) => a.textContent);
    expect(chips).toEqual(["Wind2", "Precipitation1", "No subcategory1"]);
    expect(nav.querySelector("a")!.getAttribute("href")).toBe("#subcategory-wind");
  });

  it("expands the table when a chip of a hidden group is clicked, and focuses its header", () => {
    const many = Array.from({ length: 10 }, (_, i) => row(`${i}.init`, { subcategory: i < 8 ? "A" : "B" })) as unknown as ModelInput["datasets"];
    render(<ModelInputDatasetsTable datasets={many} />);
    expect(document.getElementById("subcategory-b")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "B2" }));
    const head = document.getElementById("subcategory-b");
    expect(head).not.toBeNull();
    expect(document.activeElement).toBe(head);
  });

  it("has no jump nav when no dataset has a subcategory", () => {
    render(<ModelInputDatasetsTable datasets={[row("a.init"), row("b.init")]} />);
    expect(screen.queryByRole("navigation", { name: "Jump to a subcategory" })).toBeNull();
  });
});
