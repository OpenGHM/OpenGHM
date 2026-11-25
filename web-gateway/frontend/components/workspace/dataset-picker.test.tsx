import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DatasetPicker } from "@/components/workspace/dataset-picker";
import {
  CLIMATE_A,
  PRECIP_A,
  PRECIP_A_WIDE,
  PRECIP_B,
  fakeDataTree,
  fakeChoiceTree,
} from "@/lib/workspace/fixtures";
import type { ParamField } from "@/lib/workspace/model-parameters";

afterEach(cleanup);

const fieldOf = (path: string, tree = fakeDataTree()): ParamField => {
  const found = tree.groups.flatMap((g) => (g.kind === "group" ? g.children : [])).find((n) => n.kind === "field" && n.path === path);
  if (found?.kind !== "field") throw new Error(path);
  return found;
};

function picker(props: Partial<React.ComponentProps<typeof DatasetPicker>> & { field?: ParamField | null } = {}) {
  const handlers = { onChoose: vi.fn(), onReset: vi.fn(), onClose: vi.fn() };
  render(
    <DatasetPicker
      field={fieldOf("MT_Precip.Primary")}
      value={PRECIP_A}
      listed={[CLIMATE_A.id]}
      changed={false}
      copied={false}
      period={{ start: "2001-01-01", end: "2001-12-31" }}
      {...handlers}
      {...props}
    />
  );
  return handlers;
}

describe("DatasetPicker: what each candidate says", () => {
  it("lists the datasets by input, the inputs the run uses first, each with its name, step, unit and coverage bar", () => {
    picker();
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Choose a dataset for Precipitation")).toBeTruthy();
    const sections = within(sheet).getAllByRole("region");
    expect(sections.map((s) => s.getAttribute("aria-label"))).toEqual(["Climate A", "Climate B"]);
    expect(sections[0].textContent).toContain("used by this run");
    expect(sections[1].textContent).toContain("not used by this run yet");
    const [first] = within(sections[0]).getAllByRole("button");
    expect(first.textContent).toContain("A precipitation");
    expect(first.textContent).toContain("Daily · mm/day · 2000–2015");
    expect(within(first).getByTestId("coverage-bar")).toBeTruthy();
    expect(first.getAttribute("aria-pressed")).toBe("true");
    expect(within(first).getByText("In use")).toBeTruthy();
  });

  it("hides the code and the subcategory, and the path of a name that is the only one of its kind", () => {
    picker();
    const sheet = screen.getByRole("dialog");
    expect(sheet.textContent).not.toContain("Climate A: a_precip");
    expect(sheet.textContent).not.toContain("Precipitation ·");
    expect(within(sheet).queryByText(PRECIP_B)).toBeNull();
  });

  it("shows the path of the datasets that share a name, which is how they are told apart", () => {
    picker();
    const sheet = screen.getByRole("dialog");
    // two descriptors of Climate A's precipitation have one name and differ in their years and their path
    expect(within(sheet).getByText(PRECIP_A)).toBeTruthy();
    expect(within(sheet).getByText(PRECIP_A_WIDE)).toBeTruthy();
    const buttons = within(within(sheet).getByRole("region", { name: "Climate A" })).getAllByRole("button");
    expect(buttons[0].textContent).toContain("2000–2015");
    expect(buttons[1].textContent).toContain("1980–2018");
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
    const buttons = within(group).getAllByRole("button");
    expect(buttons[0].textContent).toContain("1980–2018");
    expect(buttons[1].textContent).toContain("2000–2015");
  });

  it("keeps the order, and says nothing, without a period", () => {
    picker({ period: null });
    const group = within(screen.getByRole("dialog")).getByRole("region", { name: "Climate A" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons[0].textContent).toContain("2000–2015");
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
    const unusable = screen.getByText("It has no data files.").closest("button")!;
    expect(unusable.disabled).toBe(true);
    expect(screen.getByText("A copy fixes its Code_Name.")).toBeTruthy();
  });

  it("chooses a dataset, resets to the snapshot's, and closes", () => {
    const handlers = picker({ changed: true });
    fireEvent.click(within(screen.getByRole("region", { name: "Climate B" })).getByRole("button"));
    expect(handlers.onChoose).toHaveBeenCalledWith(PRECIP_B);
    fireEvent.click(screen.getByRole("button", { name: "Use the snapshot's dataset" }));
    expect(handlers.onReset).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(handlers.onClose).toHaveBeenCalled();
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
    expect(within(sheet).getByText("Choose a region")).toBeTruthy();
    expect(within(sheet).getByText("Wyoming 5 arc-minute")).toBeTruthy();
    expect(within(sheet).getByText("Global 5 arc-minute")).toBeTruthy();
    expect(sheet.textContent).not.toContain("flow direction");
    expect(within(sheet).getByText("5 arc-min · 67,480 cells")).toBeTruthy();
    expect(within(sheet).getByText("5 arc-min")).toBeTruthy(); // the Global network states no cells
    expect(within(sheet).queryByTestId("coverage-bar")).toBeNull();
    expect(within(sheet).queryByText(/^Daily/)).toBeNull();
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
    expect(within(sheet).getByText("/wbm/data/network/Wyoming_05min_flwdir.asc")).toBeTruthy();
    expect(within(sheet).getByText("/wbm/data/network/Wyoming_patched.asc")).toBeTruthy();
  });

  it("is titled Choose aggregation polygons for the mask", () => {
    picker({ field: fieldOf("Runoff_mask.maskFile"), value: "", listed: [] });
    expect(within(screen.getByRole("dialog")).getByText("Choose aggregation polygons")).toBeTruthy();
  });
});
