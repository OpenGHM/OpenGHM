import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DatasetPicker } from "@/components/workspace/dataset-picker";
import {
  CLIMATE_A,
  CLIMATE_B,
  PRECIP_A,
  PRECIP_A_WIDE,
  PRECIP_B,
  fakeDataTree,
  fakeChoiceTree,
  fakeChoice,
  fakeParamField,
} from "@/lib/workspace/fixtures";
import type { ParamField } from "@/lib/workspace/model-parameters";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn(), fetchDatasetCoverage: vi.fn() }));

import { fetchDatasetCoverage } from "@/lib/repository/actions";
import { forgetDatasetCoverage } from "@/lib/workspace/use-dataset-coverage";

beforeEach(() => forgetDatasetCoverage());
afterEach(() => {
  cleanup();
  vi.mocked(fetchDatasetCoverage).mockReset();
});

const fieldOf = (path: string, tree = fakeDataTree()): ParamField => {
  const found = tree.groups.flatMap((g) => (g.kind === "group" ? g.children : [])).find((n) => n.kind === "field" && n.path === path);
  if (found?.kind !== "field") throw new Error(path);
  return found;
};

function picker(props: Partial<React.ComponentProps<typeof DatasetPicker>> & { field?: ParamField | null } = {}) {
  const handlers = { onChoose: vi.fn(), onClose: vi.fn() };
  render(
    <DatasetPicker
      field={fieldOf("MT_Precip.Primary")}
      value={PRECIP_A}
      listed={[CLIMATE_A.id]}
      changed={false}
      copied={false}
      datasetId="snap-1"
      period={{ start: "2001-01-01", end: "2001-12-31" }}
      {...handlers}
      {...props}
    />
  );
  return handlers;
}

const radios = (scope: HTMLElement) => within(scope).getAllByRole("radio") as HTMLInputElement[];

describe("DatasetPicker: what each candidate says", () => {
  it("is a drawer with the section above its title, the key under it and the datasets by input, the inputs the run uses first", () => {
    picker({ eyebrow: "Climate" });
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Precipitation")).toBeTruthy();
    expect(within(sheet).getByText("Climate")).toBeTruthy();
    expect(within(sheet).getByText("MT_Precip.Primary")).toBeTruthy();
    const sections = within(sheet).getAllByRole("region");
    expect(sections.map((s) => s.getAttribute("aria-label"))).toEqual(["Climate A", "Climate B"]);
    expect(sections[0].textContent).not.toContain("used by this run");
    expect(sections[1].textContent).toContain("not used by this run yet");
  });

  it("gives each dataset a card: its name, badges, step, unit and declared period, a bar and its file", () => {
    picker();
    const group = screen.getByRole("region", { name: "Climate A" });
    const [first, second] = radios(group);
    const card = first.closest("label")!;
    expect(card.textContent).toContain("A precipitation");
    expect(card.textContent).toContain("Daily · mm/day · declares 2000–2015 · Climate A");
    expect(card.textContent).toContain(PRECIP_A.split("/").pop()!);
    expect(within(card).getByTestId("coverage-bar")).toBeTruthy();
    expect(within(card).getByText("In this snapshot")).toBeTruthy();
    // the other descriptor of the same product declares more years
    expect(within(second.closest("label")!).getByText("Longer declared period")).toBeTruthy();
    expect(second.closest("label")!.textContent).toContain("declares 1980–2018");
    expect(second.closest("label")!.textContent).toContain(PRECIP_A_WIDE.split("/").pop()!);
  });

  it("draws no map for a dataset: only a region has one", () => {
    const field = fieldOf("MT_Precip.Primary");
    const box = { north: 85, south: -60, east: 180, west: -180 };
    field.candidates = field.candidates!.map((c) => ({ ...c, spatial_coverage: box }));
    picker({ field });
    expect(within(screen.getByRole("dialog")).queryAllByTestId("coverage-land")).toHaveLength(0);
  });

  it("starts with what the field reads selected, and hides the subcategory", () => {
    picker();
    const sheet = screen.getByRole("dialog");
    const [first, second] = radios(screen.getByRole("region", { name: "Climate A" }));
    expect(first.checked).toBe(true);
    expect(second.checked).toBe(false);
    expect(sheet.textContent).not.toContain("Precipitation ·");
  });
});

describe("DatasetPicker: the run period", () => {
  it("says in the warning colour that a dataset does not cover the run, and draws the period leaving its coverage", () => {
    picker({ period: { start: "2010-01-01", end: "2018-12-31" } });
    const sheet = screen.getByRole("dialog");
    // Climate A's 2000-2015 descriptor and Climate B's fall short; the 1980-2018 one covers it and says nothing
    const short = within(sheet).getAllByText("Ends 2015-12-31, before your run ends");
    expect(short).toHaveLength(2);
    expect(short[0].className).toContain("text-warning");
    expect(within(sheet).getAllByText(/before your run ends/)).toHaveLength(2);
    expect(within(sheet).getAllByTestId("coverage-period").some((p) => p.getAttribute("data-covered") === "false")).toBe(true);
  });

  it("lists the datasets that cover the run period before those that do not, within a group", () => {
    picker({ period: { start: "2010-01-01", end: "2018-12-31" } });
    const group = within(screen.getByRole("dialog")).getByRole("region", { name: "Climate A" });
    const buttons = radios(group);
    expect(buttons[0].closest("label")!.textContent).toContain("1980–2018");
    expect(buttons[1].closest("label")!.textContent).toContain("2000–2015");
  });

  it("keeps the order, and says nothing, without a period", () => {
    picker({ period: null });
    const group = within(screen.getByRole("dialog")).getByRole("region", { name: "Climate A" });
    const buttons = radios(group);
    expect(buttons[0].closest("label")!.textContent).toContain("2000–2015");
    expect(screen.queryByText(/before your run|after your run/)).toBeNull();
  });
});

describe("DatasetPicker: what it keeps", () => {
  it("says that a dataset of an input the run does not use adds that input", () => {
    picker();
    const [linked, unlinked] = screen.getAllByRole("region");
    expect(linked.textContent).not.toContain("adds");
    expect(unlinked.textContent).toContain("adds Climate B (Climate) to this run's model inputs");
  });

  it("greys a dataset WBM cannot read, with the reason, and says what a copy repairs", () => {
    const tree = fakeChoiceTree();
    const field = fieldOf("MT_Precip.Primary", tree);
    field.candidates![2] = { ...field.candidates![2], disabled: "It has no data files." };
    field.candidates![1] = { ...field.candidates![1], repair: "A copy fixes its Code_Name." };
    picker({ field });
    const unusable = screen.getByText("It has no data files.").closest("label")!.querySelector("input")!;
    expect(unusable.disabled).toBe(true);
    expect(screen.getByText("A copy fixes its Code_Name.")).toBeTruthy();
  });

  it("stages a choice: Apply is off until one is selected, and sends the choice, no copy edited, no reset", () => {
    const handlers = picker();
    const apply = screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(radios(screen.getByRole("region", { name: "Climate B" }))[0]);
    expect(handlers.onChoose).not.toHaveBeenCalled();
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    expect(handlers.onChoose).toHaveBeenCalledWith(PRECIP_B, { edited: false }, false);
  });

  it("discards what is staged with Cancel, and with Escape", () => {
    const handlers = picker();
    fireEvent.click(radios(screen.getByRole("region", { name: "Climate B" }))[0]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(handlers.onClose).toHaveBeenCalledTimes(2);
    expect(handlers.onChoose).not.toHaveBeenCalled();
  });

  it("offers the way back to the snapshot's dataset when the draft changed the field, staged like a choice", () => {
    const handlers = picker({ changed: true, value: PRECIP_B });
    expect(screen.getByText(/Snapshot's own:/).textContent).toContain("A precipitation");
    fireEvent.click(screen.getByRole("button", { name: "Use the snapshot's dataset" }));
    expect(handlers.onChoose).not.toHaveBeenCalled();
    expect(radios(screen.getByRole("region", { name: "Climate A" }))[0].checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
    expect(handlers.onChoose).toHaveBeenCalledWith(PRECIP_A, { edited: false }, true);
  });

  it("says a copy goes when another dataset is chosen", () => {
    picker({ copied: true });
    expect(screen.getByText(/Choosing another dataset drops the copy/)).toBeTruthy();
  });

  it("stays closed without a field", () => {
    picker({ field: null });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("DatasetPicker: a region", () => {
  it("is titled Choose a region, names the regions without flow direction and shows no coverage", () => {
    picker({ field: fieldOf("Network"), value: "/wbm/data/network/Wyoming_05min_flwdir.asc", listed: [] });
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Region")).toBeTruthy();
    expect(within(sheet).getByText("Wyoming 5 arc-minute")).toBeTruthy();
    expect(within(sheet).getByText("Global 5 arc-minute")).toBeTruthy();
    expect(sheet.textContent).not.toContain("flow direction");
    expect(sheet.textContent).toContain("5 arc-min · 67,480 cells");
    expect(sheet.textContent).toMatch(/5 arc-min · [^·]*Networks N/); // the Global network states no cells
    expect(within(sheet).queryByTestId("coverage-bar")).toBeNull();
    expect(within(sheet).queryByText(/^Daily/)).toBeNull();
  });

  it("draws the box of a region's own network and nothing for a region whose entry states none", () => {
    const field = fieldOf("Network");
    const wyoming = { north: 52.9167, south: 28.9167, east: -77.8333, west: -123.75 };
    field.candidates = field.candidates!.map((c, i) => ({ ...c, spatial_coverage: i === 0 ? wyoming : null }));
    picker({ field, value: field.candidates[0].value, listed: [] });
    const sheet = screen.getByRole("dialog");
    const maps = within(sheet).getAllByTestId("coverage-land");
    expect(maps).toHaveLength(1);
    const card = maps[0].closest("li")!;
    expect(card.textContent).toContain(field.candidates[0].name.replace(/ flow direction$/, "").replace(/ 5 arc-minute$/, ""));
    expect(maps[0].closest("svg")!.getAttribute("aria-label")).toContain("north 52.9167°");
    expect(maps[0].closest("[aria-hidden='true']")).not.toBeNull();
  });

  it("tells two regions with one name apart by their path", () => {
    const tree = fakeDataTree();
    const field = fieldOf("Network", tree);
    field.candidates = [
      field.candidates![0],
      { ...field.candidates![1], name: "Wyoming 5 arc-minute flow direction", value: "/wbm/data/network/Wyoming_patched.asc" },
    ];
    picker({ field, value: field.candidates[0].value, listed: [] });
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Wyoming_05min_flwdir.asc")).toBeTruthy();
    expect(within(sheet).getByText("Wyoming_patched.asc")).toBeTruthy();
  });

  it("is titled Choose aggregation polygons for the mask", () => {
    picker({ field: fieldOf("Runoff_mask.maskFile"), value: "", listed: [] });
    expect(within(screen.getByRole("dialog")).getByText("Aggregation polygons")).toBeTruthy();
  });
});

describe("DatasetPicker: a copy of the dataset for the run (Edit dataset)", () => {
  const forkable = (): ParamField => ({ ...fieldOf("MT_Precip.Primary"), forkable: true });
  const COPY = { path: "MT_Precip.Primary", original: PRECIP_A, set: { Var_Scale: "2" } };

  it("offers it for a data .init, and not for a field that cannot be copied", () => {
    picker({ field: forkable() });
    expect(screen.getByRole("button", { name: "Edit dataset a_precip.init" })).toBeTruthy();
    cleanup();
    picker();
    expect(screen.queryByText("For init writers")).toBeNull();
  });

  it("stages the copy like a choice: Apply sends it with the choice, and Cancel sends nothing", () => {
    const handlers = picker({ field: forkable() });
    expect((screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Edit dataset a_precip.init" }));
    fireEvent.change(screen.getByLabelText("Var_Scale"), { target: { value: "2" } });
    expect(handlers.onChoose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
    expect(handlers.onChoose).toHaveBeenCalledWith(PRECIP_A, { edited: true, fork: COPY }, false);
  });

  it("keeps Apply off while a value of the copy is one the backend would refuse, and on again once it is fixed", () => {
    const handlers = picker({ field: forkable() });
    const apply = () => screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }) as HTMLButtonElement;
    fireEvent.click(screen.getByRole("button", { name: "Edit dataset a_precip.init" }));
    fireEvent.change(screen.getByLabelText("Var_Scale"), { target: { value: "abc" } });
    expect(apply().disabled).toBe(true);
    fireEvent.click(apply());
    expect(handlers.onChoose).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Var_Scale"), { target: { value: "2" } });
    expect(apply().disabled).toBe(false);
  });

  it("shows the draft's own copy, and sends its removal when the person takes it out", () => {
    const handlers = picker({ field: forkable(), fork: COPY, changed: true });
    expect((screen.getByLabelText("Var_Scale") as HTMLInputElement).value).toBe("2");
    fireEvent.change(screen.getByLabelText("Var_Scale"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
    expect(handlers.onChoose).toHaveBeenCalledWith(PRECIP_A, { edited: true, fork: null }, false);
  });

  it("does not show the copy of one dataset beside another that is selected", () => {
    picker({ field: forkable(), fork: COPY, changed: true });
    fireEvent.click(radios(screen.getByRole("region", { name: "Climate B" }))[0]);
    expect(screen.queryByLabelText("Var_Scale") as HTMLInputElement | null).toBeNull();
    expect(screen.getByRole("button", { name: "Edit dataset b_precip.init" })).toBeTruthy();
  });
});

describe("DatasetPicker: a field that takes a constant", () => {
  const depth = (current: string): ParamField =>
    fakeParamField("rootingDepth", {
      label: "Rooting depth",
      type: "dataset",
      edit_as: "number",
      unit: "mm",
      current,
      candidates: [fakeChoice("/wbm/data/soil/root_depth.init", { id: "s".repeat(64), name: "Soil S", category: "Soil" }, "Root depth", { name: "Root depth", unit: "mm", temporal_coverage: null, time_series: "yearly_clim", current: true })],
    });

  it("lists a constant beside the datasets, and selects it with what is typed", () => {
    const handlers = picker({ field: depth("/wbm/data/soil/root_depth.init"), value: "/wbm/data/soil/root_depth.init", listed: [] });
    const constant = screen.getByRole("radio", { name: "A constant" }) as HTMLInputElement;
    expect(constant.checked).toBe(false);
    fireEvent.change(screen.getByLabelText("Rooting depth, a constant"), { target: { value: "1500" } });
    expect(constant.checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
    expect(handlers.onChoose).toHaveBeenCalledWith("1500", { edited: false }, false);
  });

  it("starts with the constant a draft holds, and waits for a number before Apply", () => {
    picker({ field: depth("/wbm/data/soil/root_depth.init"), value: "900", changed: true, listed: [] });
    expect((screen.getByRole("radio", { name: "A constant" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Rooting depth, a constant") as HTMLInputElement).value).toBe("900");
    fireEvent.change(screen.getByLabelText("Rooting depth, a constant"), { target: { value: "" } });
    expect((screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("refuses a constant outside the field's bounds, with the message under the box", () => {
    picker({ field: { ...depth("/wbm/data/soil/root_depth.init"), min: 0, max: 100000 }, value: "/wbm/data/soil/root_depth.init", listed: [] });
    fireEvent.change(screen.getByLabelText("Rooting depth, a constant"), { target: { value: "1000000000" } });
    expect(screen.getByText(/^Must be between 0 and /)).toBeTruthy();
    expect((screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("offers no constant for a field that takes only a dataset", () => {
    picker();
    expect(screen.queryByRole("radio", { name: "A constant" })).toBeNull();
  });
});

describe("DatasetPicker: two options of one name", () => {
  it("tells them apart in the title line by the years they cover, and leaves a name that is alone as it is", () => {
    const field = fieldOf("MT_Precip.Primary");
    field.candidates = field.candidates!.map((c) =>
      c.value === PRECIP_A || c.value === PRECIP_A_WIDE ? { ...c, name: "MERRA2 Total Surface Precipitation, bias corrected, Daily" } : c
    );
    picker({ field });
    const group = screen.getByRole("region", { name: "Climate A" });
    const [first, second] = radios(group);
    expect(within(first.closest("label")!).getByText("2000–2015")).toBeTruthy();
    expect(within(second.closest("label")!).getByText("1980–2018")).toBeTruthy();
    // a card whose name nobody else has gets no tag
    const other = radios(screen.getByRole("region", { name: "Climate B" }))[0].closest("label")!;
    expect(other.querySelector(".font-mono.rounded-full")).toBeNull();
  });
});


describe("DatasetPicker: a dataset that does not cover the draft's river network", () => {
  const NETWORK = { model_input_id: "c".repeat(64), value: "/wbm/data/network/05min_flwdir.tif" };
  const said = (states: Record<string, "covers" | "partial" | "smaller" | "unknown">) =>
    vi.mocked(fetchDatasetCoverage).mockImplementation(async (_network, datasets) => ({
      ok: true,
      data: {
        network_known: true,
        datasets: datasets.map((d) => ({ ...d, state: states[d.value] ?? "unknown", share: null })),
      },
    }));
  const cardOf = (value: string) => (document.querySelector(`input[value="${value}"]`) as HTMLElement).closest("label")!;

  it("marks a dataset that covers a smaller area, and one that covers part of it, with a chip and no other", async () => {
    said({ [PRECIP_A]: "covers", [PRECIP_B]: "smaller" });
    picker({ network: NETWORK });
    await waitFor(() => expect(within(cardOf(PRECIP_B)).getByText("Covers a smaller area than this network")).toBeTruthy());
    expect(within(cardOf(PRECIP_B)).getByText("Covers a smaller area than this network").closest("[data-coverage]")?.getAttribute("data-coverage")).toBe("smaller");
    // one that covers it, and one the gateway cannot judge, carry no mark
    expect(cardOf(PRECIP_A).textContent).not.toContain("network");
    expect(cardOf(PRECIP_A_WIDE).textContent).not.toContain("network");
    // the chip is not a left border or a stripe
    expect(cardOf(PRECIP_B).className).not.toMatch(/border-l|border-s/);
    cleanup();
    forgetDatasetCoverage();
    said({ [PRECIP_B]: "partial" });
    picker({ network: NETWORK });
    await waitFor(() => expect(within(cardOf(PRECIP_B)).getByText("Covers only part of this network")).toBeTruthy());
  });

  it("asks the backend once for the datasets the chooser lists, with the network and each dataset's model input", async () => {
    said({});
    picker({ network: NETWORK });
    await waitFor(() => expect(fetchDatasetCoverage).toHaveBeenCalledTimes(1));
    const [network, datasets] = vi.mocked(fetchDatasetCoverage).mock.calls[0];
    expect(network).toEqual(NETWORK);
    expect(datasets).toContainEqual({ model_input_id: CLIMATE_A.id, value: PRECIP_A });
    expect(datasets).toContainEqual({ model_input_id: CLIMATE_B.id, value: PRECIP_B });
    // opened again for the same network, nothing new is asked
    cleanup();
    picker({ network: NETWORK });
    await Promise.resolve();
    expect(fetchDatasetCoverage).toHaveBeenCalledTimes(1);
  });

  it("marks no coverage, and asks nothing, without a network or for the network itself; a field meant to cover part of it is asked only for the grid", async () => {
    said({ [PRECIP_B]: "smaller" });
    picker();
    cleanup();
    picker({ field: { ...fieldOf("MT_Precip.Primary"), path: "Network" }, network: NETWORK });
    await Promise.resolve();
    expect(fetchDatasetCoverage).not.toHaveBeenCalled();
    cleanup();
    picker({ field: { ...fieldOf("MT_Precip.Primary"), covers_part: true }, network: NETWORK });
    await waitFor(() => expect(fetchDatasetCoverage).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(screen.queryByText(/than this network/)).toBeNull();
  });

  it("marks nothing when the backend cannot say", async () => {
    vi.mocked(fetchDatasetCoverage).mockResolvedValue({ ok: false, reason: "error", code: "boom", message: "no" } as never);
    picker({ network: NETWORK });
    await waitFor(() => expect(fetchDatasetCoverage).toHaveBeenCalled());
    expect(screen.queryByText(/than this network|part of this network/)).toBeNull();
  });
});


describe("DatasetPicker: the grid of each dataset", () => {
  const NETWORK = { model_input_id: "c".repeat(64), value: "/wbm/data/network/05min_flwdir.tif" };
  const cardOf = (value: string) => (document.querySelector(`input[value="${value}"]`) as HTMLElement).closest("label")!;
  const cells = (by: Record<string, { x: number; y: number } | null>) =>
    vi.mocked(fetchDatasetCoverage).mockImplementation(async (_network, datasets) => ({
      ok: true,
      data: { network_known: true, datasets: datasets.map((d) => ({ ...d, state: "unknown" as const, share: null, cell: by[d.value] ?? null })) },
    }));

  it("shows the grid of a dataset as a chip, and none for one whose grid could not be read", async () => {
    cells({ [PRECIP_A]: { x: 0.0833333, y: 0.0833333 }, [PRECIP_A_WIDE]: { x: 1 / 120, y: 1 / 120 }, [PRECIP_B]: null });
    picker({ network: NETWORK });
    await waitFor(() => expect(within(cardOf(PRECIP_A)).getByText("5 arc-min")).toBeTruthy());
    expect(within(cardOf(PRECIP_A_WIDE)).getByText("30 arc-sec")).toBeTruthy();
    expect(cardOf(PRECIP_B).querySelector("[data-grid]")).toBeNull();
  });

  it("marks a dataset of another grid than the dataset a field of the same group reads, and hides none", async () => {
    cells({ [PRECIP_A]: { x: 0.1, y: 0.1 }, [PRECIP_A_WIDE]: { x: 0.1, y: 0.1 }, [PRECIP_B]: { x: 1 / 120, y: 1 / 120 }, "/wbm/data_init/other/melt.init": { x: 0.1, y: 0.1 } });
    const peers = [{ label: "Glacier melt discharge", ref: { model_input_id: CLIMATE_A.id, value: "/wbm/data_init/other/melt.init" } }];
    picker({ network: NETWORK, peers });
    await waitFor(() => expect(within(cardOf(PRECIP_B)).getByText("Different grid from the glacier melt discharge (6 arc-min)")).toBeTruthy());
    expect(cardOf(PRECIP_A).textContent).not.toContain("Different grid");
    expect(radios(screen.getByRole("dialog")).every((r) => !r.disabled)).toBe(true);
    expect(cardOf(PRECIP_B).className).not.toMatch(/border-l|border-s/);
  });

  it("says nothing about another grid when a grid is unread or the field has no peers", async () => {
    cells({ [PRECIP_A]: { x: 0.1, y: 0.1 }, [PRECIP_B]: null });
    picker({ network: NETWORK, peers: [{ label: "Glacier melt", ref: { model_input_id: CLIMATE_A.id, value: "/m.init" } }] });
    await waitFor(() => expect(within(cardOf(PRECIP_A)).getByText("6 arc-min")).toBeTruthy());
    expect(screen.queryByText(/Different grid/)).toBeNull();
  });
});
