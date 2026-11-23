import type { ComputeEstimate } from "@/lib/jobs/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { DatasetsCard } from "@/components/workspace/datasets-card";
import {
  AWC_S,
  AWC_S_FINE,
  CLIMATE_A,
  CLIMATE_B,
  PRECIP_A,
  PRECIP_A_WIDE,
  PRECIP_B,
  SOIL_S,
  TEMP_B,
  MASKS_M,
  MASK_OTHER,
  NETWORKS_N,
  NET_MERRIMACK,
  TABLE_OTHER,
  fakeChoiceTree,
  fakeFileTree,
  fakeModelParameters,
} from "@/lib/workspace/fixtures";
import type { CustomParams } from "@/lib/workspace/model-parameters";

afterEach(cleanup);

const base = [CLIMATE_A.id, SOIL_S.id];
const catalogue = [CLIMATE_A, CLIMATE_B, SOIL_S];

function mount(
  props: Partial<React.ComponentProps<typeof DatasetsCard>> & { custom?: CustomParams | null } = {}
) {
  const onChange = vi.fn();
  render(
    <DatasetsCard
      tree={fakeChoiceTree()}
      base={base}
      listed={base}
      catalogue={catalogue}
      custom={null}
      forks={null}
      onChange={onChange}
      {...props}
    />
  );
  return onChange;
}

const row = (path: string) => document.querySelector<HTMLElement>(`[data-dataset-path="${path}"]`)!;

describe("DatasetsCard: the rows", () => {
  it("draws nothing for a tree with no marked field", () => {
    const { container } = render(
      <DatasetsCard tree={fakeModelParameters()} base={base} listed={base} catalogue={[]} custom={null} forks={null} onChange={vi.fn()} />
    );
    expect(container.innerHTML).toBe("");
  });

  it("lists each field under its category with the dataset, its input, coverage and unit", () => {
    mount();
    expect(screen.getByRole("heading", { name: "Datasets" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Climate" })).getAllByRole("listitem")).toHaveLength(2);
    expect(within(screen.getByRole("region", { name: "Soil" })).getAllByRole("listitem")).toHaveLength(1);
    const rain = row("MT_Precip.Primary");
    expect(within(rain).getByText("Precipitation")).toBeTruthy();
    expect(within(rain).getByText("A precipitation")).toBeTruthy();
    expect(rain.textContent).toContain("from Climate A");
    expect(rain.textContent).toContain("daily · mm/day");
    expect(rain.textContent).toContain("covers 2000-01-01 to 2015-12-31");
    expect(within(rain).getByRole("button", { name: "Change Precipitation" })).toBeTruthy();
    // the snapshot's own file is not one the repository lists
    expect(row("soilAWCapacity").textContent).toContain("the snapshot's own file");
  });

  it("marks a changed field and offers the way back", () => {
    const onChange = mount({ custom: { "MT_Precip.Primary": PRECIP_B }, listed: [...base, CLIMATE_B.id] });
    const rain = row("MT_Precip.Primary");
    expect(within(rain).getByText("Changed")).toBeTruthy();
    expect(rain.textContent).toContain("Snapshot: A precipitation");
    fireEvent.click(within(rain).getByRole("button", { name: "Reset Precipitation" }));
    expect(onChange).toHaveBeenCalledWith({ custom: null });
  });
});

describe("DatasetsCard: the picker", () => {
  it("lists the datasets by input, the inputs the run uses first, each with its details", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Change Precipitation" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Choose a dataset for Precipitation")).toBeTruthy();
    const sections = within(sheet).getAllByRole("region");
    expect(sections.map((s) => s.getAttribute("aria-label"))).toEqual(["Climate A", "Climate B"]);
    expect(sections[0].textContent).toContain("used by this run");
    expect(sections[1].textContent).toContain("not used by this run yet");
    // two descriptors that differ only in their dates are told apart by their dates and their init
    const a = within(sections[0]).getAllByRole("button");
    expect(a).toHaveLength(2);
    expect(a[0].textContent).toContain("covers 2000-01-01 to 2015-12-31");
    expect(a[1].textContent).toContain("covers 1980-01-01 to 2018-12-31");
    expect(within(a[0]).getByText(PRECIP_A)).toBeTruthy();
    expect(within(a[1]).getByText(PRECIP_A_WIDE)).toBeTruthy();
    expect(a[0].getAttribute("aria-pressed")).toBe("true");
    expect(within(a[0]).getByText("In use")).toBeTruthy();
    expect(a[0].textContent).toContain("a_precip");
    expect(a[0].textContent).toContain("Precipitation");
  });

  it("says that a dataset of an input the run does not use adds that input", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Change Precipitation" }));
    const [linked, unlinked] = screen.getAllByRole("region");
    expect(linked.textContent).not.toContain("adds");
    expect(unlinked.textContent).toContain("adds Climate B (Climate) to this run's model inputs");
  });

  it("chooses a dataset of a linked input as a change of custom_params", () => {
    const onChange = mount();
    fireEvent.click(screen.getByRole("button", { name: "Change Precipitation" }));
    fireEvent.click(within(screen.getAllByRole("region")[0]).getAllByRole("button")[1]);
    expect(onChange).toHaveBeenCalledWith({ custom: { "MT_Precip.Primary": PRECIP_A_WIDE } });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("chooses a dataset of an unlinked input the same way", () => {
    const onChange = mount();
    fireEvent.click(screen.getByRole("button", { name: "Change Mean daily air temperature" }));
    fireEvent.click(within(screen.getAllByRole("region")[1]).getByRole("button"));
    expect(onChange).toHaveBeenCalledWith({ custom: { "MT_airT.Primary": TEMP_B } });
  });

  it("choosing the snapshot's own dataset removes the key", () => {
    const onChange = mount({ custom: { "MT_Precip.Primary": PRECIP_A_WIDE } });
    fireEvent.click(screen.getByRole("button", { name: "Change Precipitation" }));
    fireEvent.click(within(screen.getAllByRole("region")[0]).getAllByRole("button")[0]);
    expect(onChange).toHaveBeenCalledWith({ custom: null });
  });

  it("goes back to the snapshot's dataset from a button when the field was changed", () => {
    const onChange = mount({ custom: { "soilAWCapacity": AWC_S } });
    fireEvent.click(screen.getByRole("button", { name: "Change Soil available water capacity" }));
    fireEvent.click(screen.getByRole("button", { name: "Use the snapshot's dataset" }));
    expect(onChange).toHaveBeenCalledWith({ custom: null });
  });

  it("lists both datasets of the soil field and a dataset the backend cannot read as greyed", () => {
    const tree = fakeChoiceTree();
    const field = tree.groups.flatMap((g) => (g.kind === "group" ? g.children : [])).find((n) => n.kind === "field" && n.path === "soilAWCapacity");
    if (field?.kind !== "field") throw new Error("field");
    field.candidates![1].disabled = "It has no data files.";
    mount({ tree });
    fireEvent.click(screen.getByRole("button", { name: "Change Soil available water capacity" }));
    const buttons = within(screen.getByRole("region", { name: "Soil S" })).getAllByRole("button");
    expect(buttons).toHaveLength(2);
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(false);
    expect((buttons[1] as HTMLButtonElement).disabled).toBe(true);
    expect(buttons[1].textContent).toContain("It has no data files.");
    expect(within(buttons[1]).getByText(AWC_S_FINE)).toBeTruthy();
  });

  it("says that a copy of the dataset goes when another is chosen", () => {
    mount({ forks: [{ path: "MT_Precip.Primary", original: PRECIP_A, set: { Var_Scale: "2" } }] });
    fireEvent.click(screen.getByRole("button", { name: "Change Precipitation" }));
    expect(screen.getByText(/Choosing another dataset drops the copy/)).toBeTruthy();
  });

  it("sends the copy's removal with the choice", () => {
    const onChange = mount({ forks: [{ path: "MT_Precip.Primary", original: PRECIP_A, set: { Var_Scale: "2" } }] });
    fireEvent.click(screen.getByRole("button", { name: "Change Precipitation" }));
    fireEvent.click(within(screen.getAllByRole("region")[0]).getAllByRole("button")[1]);
    expect(onChange).toHaveBeenCalledWith({ custom: { "MT_Precip.Primary": PRECIP_A_WIDE }, forks: null });
  });
});

describe("DatasetsCard: the model inputs", () => {
  it("lists the run's model inputs by name and category", () => {
    mount();
    expect(screen.getByText(/Model inputs of this run:/).closest("p")!.textContent).toContain("Climate A (Climate); Soil S (Soil)");
  });

  it("marks the input a chosen dataset added, and says the run builds its own spool", () => {
    mount({ custom: { "MT_Precip.Primary": PRECIP_B }, listed: [...base, CLIMATE_B.id] });
    expect(screen.getByText(/Model inputs of this run:/).closest("p")!.textContent).toContain("Climate B (Climate) · added by this draft");
    expect(screen.getByText(/builds its own spool and takes longer/)).toBeTruthy();
  });

  it("says nothing about a spool for the snapshot's own list", () => {
    mount();
    expect(screen.queryByText(/builds its own spool/)).toBeNull();
  });

  it("offers another input of a category, and nothing where there is no other", () => {
    mount();
    expect(screen.getByRole("button", { name: "Use Climate B for Climate" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /for Soil/ })).toBeNull();
  });

  it("swaps an input: the list and the fields that follow it go up together", () => {
    const onChange = mount();
    fireEvent.click(screen.getByRole("button", { name: "Use Climate B for Climate" }));
    expect(onChange).toHaveBeenCalledWith({
      custom: { "MT_Precip.Primary": PRECIP_B, "MT_airT.Primary": TEMP_B },
      forks: null,
      modelInputIds: [CLIMATE_B.id, SOIL_S.id],
    });
  });

  it("offers the way back once an input is replaced, and marks what it replaces", () => {
    mount({
      listed: [CLIMATE_B.id, SOIL_S.id],
      custom: { "MT_Precip.Primary": PRECIP_B, "MT_airT.Primary": TEMP_B },
    });
    expect(screen.getByText(/Model inputs of this run:/).closest("p")!.textContent).toContain("replaces Climate A");
    expect(screen.getByRole("button", { name: "Back to Climate A" })).toBeTruthy();
  });

  it("says which fields need a choice after a swap that could not move them", () => {
    mount({ listed: [CLIMATE_B.id, SOIL_S.id] });
    expect(row("MT_Precip.Primary").textContent).toContain("Climate A is no longer one of this run's model inputs");
    expect(screen.getByText(/no single dataset of the new model input matches/)).toBeTruthy();
  });
});

describe("DatasetsCard: notes", () => {
  it("says so, without blocking, when precipitation and air temperature come from different inputs", () => {
    mount({ custom: { "MT_Precip.Primary": PRECIP_B }, listed: [...base, CLIMATE_B.id] });
    expect(screen.getByText(/Precipitation comes from Climate B and air temperature from Climate A/)).toBeTruthy();
  });

  it("does not, when they come from one", () => {
    mount();
    expect(screen.queryByText(/air temperature from/)).toBeNull();
  });

  it("shows the server's message for a field", () => {
    mount({ errors: { "MT_Precip.Primary": "Not a dataset WBM can read." } });
    expect(within(row("MT_Precip.Primary")).getByText("Not a dataset WBM can read.")).toBeTruthy();
  });
});

describe("DatasetsCard: files", () => {
  const filesBase = [NETWORKS_N.id];
  const mountFiles = (custom: CustomParams | null = null) => mount({ tree: fakeFileTree(), base: filesBase, listed: filesBase, catalogue: [NETWORKS_N, MASKS_M], custom });

  it("lists the network first, by its file name and input, with no coverage and no fork", () => {
    mountFiles();
    const paths = [...document.querySelectorAll("[data-dataset-path]")].map((e) => e.getAttribute("data-dataset-path"));
    expect(paths).toEqual(["Network", "Runoff_mask.maskFile", "Runoff_mask.attFile"]);
    const net = row("Network");
    expect(within(net).getByText("Wyoming_05min_flwdir.asc")).toBeTruthy();
    expect(net.textContent).toContain("from Networks N");
    expect(net.textContent).not.toContain("climatology");
    expect(within(net).queryByRole("button", { name: /edit|copy/i })).toBeNull();
  });

  it("sets both mask paths when a mask is chosen", () => {
    const onChange = mountFiles();
    fireEvent.click(within(row("Runoff_mask.maskFile")).getByRole("button", { name: "Change Polygon ID raster" }));
    fireEvent.click(screen.getByText("Other mask").closest("button")!);
    expect(onChange).toHaveBeenCalledWith({
      custom: { "Runoff_mask.maskFile": MASK_OTHER, "Runoff_mask.attFile": TABLE_OTHER },
    });
  });

  it("shows the compute note only when the network was changed", () => {
    mountFiles({ "Runoff_mask.maskFile": MASK_OTHER, "Runoff_mask.attFile": TABLE_OTHER });
    expect(screen.queryByText(/not estimated yet/)).toBeNull();
    cleanup();
    mountFiles({ Network: NET_MERRIMACK });
    const note = within(row("Network")).getByText(/not estimated yet/);
    expect(note.textContent).toContain("keeps the snapshot's compute request");
    expect(within(row("Network")).getByText("Changed")).toBeTruthy();
  });

  it("says the compute is scaled to the network when the estimate is, and not that it is not estimated", () => {
    const estimate = { basis: "scaled_network" } as ComputeEstimate;
    mount({ tree: fakeFileTree(), base: filesBase, listed: filesBase, catalogue: [NETWORKS_N, MASKS_M], custom: { Network: NET_MERRIMACK }, estimate });
    expect(screen.queryByText(/not estimated yet/)).toBeNull();
    expect(within(row("Network")).getByText(/run time and cores are scaled to this river network/)).toBeTruthy();
    cleanup();
    mount({ tree: fakeFileTree(), base: filesBase, listed: filesBase, catalogue: [NETWORKS_N, MASKS_M], custom: { Network: NET_MERRIMACK }, estimate: { basis: "network_not_estimated" } as ComputeEstimate });
    expect(within(row("Network")).getByText(/not estimated yet/)).toBeTruthy();
  });
});
