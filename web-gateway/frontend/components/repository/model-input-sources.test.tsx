import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ModelInputSources } from "@/components/repository/model-input-sources";

afterEach(cleanup);

const d = (code: string, citation: string) => ({ code, init: `${code}.init`, category: "Crops", citation });

describe("ModelInputSources", () => {
  it("lists distinct citations, numbered, with the datasets that use them", () => {
    const { container } = render(
      <ModelInputSources datasets={[d("a", "Doe 2020"), d("b", "Roe 2019"), d("c", "Doe 2020")]} />,
    );
    expect(screen.getByRole("heading", { name: "Sources (2)" })).toBeTruthy();
    expect(screen.getByText("Where the data in this input comes from")).toBeTruthy();
    expect(container.querySelector("#source-1")?.textContent).toContain("Doe 2020");
    expect(container.querySelector("#source-2")?.textContent).toContain("Roe 2019");
    expect(screen.getByText("Used by 2 datasets")).toBeTruthy();
    expect(screen.getByText("Used by 1 dataset")).toBeTruthy();
    expect(container.querySelector("#source-1")?.textContent).toContain("c");
  });

  it("renders nothing without datasets", () => {
    const { container } = render(<ModelInputSources datasets={[] as unknown as Parameters<typeof ModelInputSources>[0]["datasets"]} />);
    expect(container.textContent).toBe("");
  });
});
