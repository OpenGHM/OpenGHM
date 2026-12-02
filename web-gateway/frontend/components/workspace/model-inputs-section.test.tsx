import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ModelInputsSection } from "@/components/workspace/model-inputs-section";
import {
  CLIMATE_A,
  CLIMATE_B,
  CROPS_C,
  MASKS_M,
  NETWORKS_N,
  PRECIP_B,
  SOIL_S,
  TEMP_B,
  fakeDataTree,
} from "@/lib/workspace/fixtures";
import type { CustomParams } from "@/lib/workspace/model-parameters";

afterEach(cleanup);

const base = [CLIMATE_A.id, SOIL_S.id, NETWORKS_N.id, MASKS_M.id, CROPS_C.id];
const catalogue = [CLIMATE_A, CLIMATE_B, SOIL_S, NETWORKS_N, MASKS_M, CROPS_C];

function section(listed: string[] = base, custom: CustomParams | null = null, error?: string) {
  const onChange = vi.fn();
  render(
    <ModelInputsSection
      tree={fakeDataTree()}
      custom={custom}
      forks={null}
      base={base}
      listed={listed}
      inputCatalogue={catalogue}
      error={error}
      onChange={onChange}
    />
  );
  return { onChange };
}

const lines = () => screen.getByRole("button", { name: /^Model inputs \(/ });

describe("the model inputs a run reads (Review)", () => {
  it("is one closed disclosure with the count, holding the list and the swaps", () => {
    section();
    expect(lines().textContent).toBe("Model inputs (5)");
    expect(lines().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/Climate A \(Climate\)/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Use Climate B for Climate" })).toBeNull();
    fireEvent.click(lines());
    expect(screen.getByText("Climate A (Climate)")).toBeTruthy();
    expect(screen.getByText("Soil S (Soil)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use Climate B for Climate" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /for Soil/ })).toBeNull();
    fireEvent.click(lines());
    expect(screen.queryByText("Soil S (Soil)")).toBeNull();
  });

  it("swaps an input: the parameters and the list go up together", () => {
    const { onChange } = section();
    fireEvent.click(lines());
    fireEvent.click(screen.getByRole("button", { name: "Use Climate B for Climate" }));
    expect(onChange).toHaveBeenCalledWith({
      custom: { "MT_Precip.Primary": PRECIP_B, "MT_airT.Primary": TEMP_B },
      forks: null,
      modelInputIds: [CLIMATE_B.id, SOIL_S.id, NETWORKS_N.id, MASKS_M.id, CROPS_C.id],
    });
  });

  it("marks what a chosen dataset added, and says the run builds its own spool without opening it", () => {
    section([...base, CLIMATE_B.id], { "MT_Precip.Primary": PRECIP_B });
    expect(screen.getByText(/builds its own spool and takes longer/)).toBeTruthy();
    expect(lines().textContent).toBe("Model inputs (6)");
    fireEvent.click(lines());
    expect(screen.getByText("Climate B (Climate)").parentElement!.textContent).toContain("added by this draft");
  });

  it("says nothing about a spool for the snapshot's own list", () => {
    section();
    expect(screen.queryByText(/builds its own spool/)).toBeNull();
  });

  it("offers the way back once an input is replaced, and marks what it replaces", () => {
    section([CLIMATE_B.id, SOIL_S.id, NETWORKS_N.id, MASKS_M.id, CROPS_C.id], { "MT_Precip.Primary": PRECIP_B, "MT_airT.Primary": TEMP_B });
    fireEvent.click(lines());
    expect(screen.getByText("Climate B (Climate)").parentElement!.textContent).toContain("replaces Climate A");
    expect(screen.getByRole("button", { name: "Back to Climate A" })).toBeTruthy();
  });

  it("opens, with the message, for a model input the server refused", () => {
    section(base, null, "No such model input.");
    expect(screen.getByText("No such model input.")).toBeTruthy();
    expect(lines().getAttribute("aria-expanded")).toBe("true");
  });

  it("marks the disclosure for an Edit link to focus", () => {
    section();
    expect(document.querySelector('[data-draft-field="modelInput"]')!.contains(lines())).toBe(true);
  });
});
