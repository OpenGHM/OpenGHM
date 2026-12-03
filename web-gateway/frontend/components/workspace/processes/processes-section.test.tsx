import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { ProcessesSection } from "@/components/workspace/processes/processes-section";
import type { JobParameters } from "@/lib/jobs/types";
import {
  fakeIrrigationTree,
  fakeModelParameters,
  fakeOnModuleDatasetTree,
  fakeParamField,
  fakeSwitchOnTree,
  EVAP_ALT,
} from "@/lib/workspace/fixtures";
import { allModules, type ModelParameters } from "@/lib/workspace/model-parameters";
import { useOpenedProcesses } from "@/lib/workspace/use-opened-processes";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(cleanup);

const PARAMETERS: JobParameters = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge"],
  custom_params: null,
};

/** The section with the state a page would keep for it, and the changes it writes seen as they are made. */
function section(
  tree: ModelParameters | null,
  parameters: Partial<JobParameters> = {},
  props: Partial<React.ComponentProps<typeof ProcessesSection>> = {}
) {
  const changes: JobParameters[] = [];
  const onChooseOutputs = vi.fn();
  const state: ModelParametersState = tree ? { status: "ready", tree } : { status: "loading" };
  function Harness() {
    const [current, setCurrent] = useState<JobParameters>({
      ...PARAMETERS,
      ...parameters,
    });
    const [opened, setOpened] = useOpenedProcesses();
    return (
      <ProcessesSection
        state={state}
        datasetId="snap-1"
        parameters={current}
        opened={opened}
        setOpened={setOpened}
        onParametersChange={(next) => {
          changes.push(next);
          setCurrent(next);
        }}
        onChooseOutputs={onChooseOutputs}
        {...props}
      />
    );
  }
  render(<Harness />);
  return { changes, onChooseOutputs, last: () => changes[changes.length - 1] };
}

const withDerived = (tree: ModelParameters): ModelParameters => ({
  ...tree,
  derived_modules: [
    {
      key: "water_age",
      name: "Water age",
      doc: null,
      on_if: { output_match: "^streamAge$" },
    },
    {
      key: "runoff_source_tracking",
      name: "Runoff source tracking",
      doc: null,
      on_if: { output_suffix: ["_rr", "_bf"] },
    },
  ],
});
const rows = () => within(screen.getByRole("list", { name: "Processes that are on" })).queryAllByRole("listitem");
const rowOf = (name: string) => rows().find((li) => li.textContent?.includes(name))!;

describe("the Processes section: the rows", () => {
  it("is headed Processes, and lists the processes that are on, wherever the tree has them", () => {
    section(fakeModelParameters());
    expect(screen.getByRole("heading", { level: 2, name: "Processes" }).id).toBe("draft-section-processes-heading");
    expect(rows().map((li) => li.getAttribute("data-setting-row"))).toEqual(["process:Glaciers"]);
    expect(
      within(rowOf("Runoff from Glaciated Areas")).getByRole("button", {
        name: "Edit Runoff from Glaciated Areas",
      })
    ).toBeTruthy();
  });

  it("says what a process reads, and what it simulates, in its row", () => {
    section(fakeOnModuleDatasetTree());
    expect(rows().map((li) => li.getAttribute("data-setting-row"))).toEqual([
      "process:openWaterEvap",
      "process:Impervious",
      "process:Reservoirs",
    ]);
    expect(within(rowOf("Evaporation from Open Water")).getByText("MERRA-2 open-water evaporation")).toBeTruthy();
    expect(within(rowOf("Impervious Surface Runoff")).getByText("0.25")).toBeTruthy();
  });

  it("has an empty state, and says how many more can be added", () => {
    section(fakeSwitchOnTree());
    expect(screen.getByText("None on yet. Those the published data supports can be added.")).toBeTruthy();
    expect(screen.getByText("3 more can be added with the published data")).toBeTruthy();
    cleanup();
    section(fakeIrrigationTree(), {}, {});
    expect(screen.getByText("1 more can be added with the published data")).toBeTruthy();
  });

  it("shows a processes that an output turns on, with a greyed trash, the reason, and a way to the outputs", () => {
    const { onChooseOutputs } = section(withDerived(fakeModelParameters()), {
      variables: ["discharge", "streamAge"],
    });
    const row = rowOf("Water age");
    expect(within(row).getByText("On because streamAge is an output")).toBeTruthy();
    expect(within(row).getByText("Remove it in Outputs to switch this off.")).toBeTruthy();
    expect(
      (
        within(row).getByRole("button", {
          name: "Switch off Water age",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    fireEvent.click(within(row).getByRole("button", { name: "Go to Outputs" }));
    expect(onChooseOutputs).toHaveBeenCalled();
  });

  it("greys the trash of a process an output variable keeps on, naming the output, and not before", () => {
    const tree = fakeModelParameters();
    allModules(tree.groups)[0].unlocks_outputs = ["glMelt", "glArea"];
    section(tree, { variables: ["discharge", "glMelt"] });
    const trash = within(rowOf("Runoff from Glaciated Areas")).getByRole("button", {
      name: "Switch off Runoff from Glaciated Areas",
    });
    expect((trash as HTMLButtonElement).disabled).toBe(true);
    expect(
      within(rowOf("Runoff from Glaciated Areas")).getByText(/On because glMelt is an output\. Remove it in Outputs/)
    ).toBeTruthy();
    cleanup();
    section(tree, { variables: ["discharge"] });
    expect(
      (
        screen.getByRole("button", {
          name: "Switch off Runoff from Glaciated Areas",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false);
  });

  it("shows what the section cannot read, in a line", () => {
    section(null);
    expect(screen.getByText("Loading the processes…")).toBeTruthy();
    cleanup();
    render(
      <ProcessesSection
        state={{ status: "unavailable" }}
        datasetId="snap-1"
        parameters={PARAMETERS}
        opened={new Set()}
        setOpened={() => {}}
        onParametersChange={() => {}}
        onChooseOutputs={() => {}}
      />
    );
    expect(screen.getByRole("status").textContent).toContain("can't be shown right now");
  });
});

describe("the Processes section: switching off", () => {
  it("writes the process's own key empty, leaves a struck-through row with Undo, and Undo takes the key out", () => {
    const { last } = section(fakeModelParameters());
    fireEvent.click(
      screen.getByRole("button", {
        name: "Switch off Runoff from Glaciated Areas",
      })
    );
    expect(last().custom_params).toEqual({ Glaciers: "" });
    const row = rowOf("Runoff from Glaciated Areas");
    expect(row.querySelector(".line-through")).toBeTruthy();
    expect(within(row).getByText("Off")).toBeTruthy();
    expect(
      within(row).queryByRole("button", {
        name: "Edit Runoff from Glaciated Areas",
      })
    ).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Undo" }));
    expect(last().custom_params).toBeNull();
    expect(
      within(rowOf("Runoff from Glaciated Areas")).getByRole("button", {
        name: "Switch off Runoff from Glaciated Areas",
      })
    ).toBeTruthy();
  });

  it("drops what was set of the process with it, and the copies of its datasets", () => {
    const { last } = section(fakeModelParameters(), {
      custom_params: { "Glaciers.glMelt": "/x.init" },
      forks: [
        {
          path: "Glaciers.glMelt",
          original: "/x.init",
          set: { Var_Scale: "2" },
        },
      ],
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: "Switch off Runoff from Glaciated Areas",
      })
    );
    expect(last().custom_params).toEqual({ Glaciers: "" });
    expect(last().forks).toBeNull();
  });

  it("is off while a submit is under way", () => {
    section(fakeModelParameters(), {}, { disabled: true });
    expect(screen.getByRole("button", { name: "Switch off Runoff from Glaciated Areas" }).matches(":disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Add a process" }).matches(":disabled")).toBe(true);
  });
});

describe("the Processes section: editing a process", () => {
  const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit Evaporation from Open Water" }));

  it("opens the settings of the process in a drawer, stages them, and writes them on Apply", () => {
    const { last, changes } = section(fakeOnModuleDatasetTree());
    edit();
    const dialog = screen.getByRole("dialog", {
      name: "Evaporation from Open Water",
    });
    expect(within(dialog).getByText("Processes")).toBeTruthy();
    expect(
      (
        within(dialog).getByRole("button", {
          name: "Apply",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Dataset"), {
      target: { value: EVAP_ALT },
    });
    expect(changes).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    expect(last().custom_params).toEqual({ openWaterEvap: EVAP_ALT });
    // a change is marked, with the snapshot's value on a Reset
    expect(within(rowOf("Evaporation from Open Water")).getByText("Changed")).toBeTruthy();
    fireEvent.click(
      within(rowOf("Evaporation from Open Water")).getByRole("button", {
        name: "Reset Evaporation from Open Water",
      })
    );
    expect(last().custom_params).toBeNull();
  });

  it("discards what was staged on Cancel, and gives focus back to the row's button", async () => {
    const { changes } = section(fakeOnModuleDatasetTree());
    const button = screen.getByRole("button", {
      name: "Edit Evaporation from Open Water",
    });
    edit();
    fireEvent.change(screen.getByLabelText("Dataset"), {
      target: { value: EVAP_ALT },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(changes).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("has no Edit for a process that has nothing to set", () => {
    section(fakeOnModuleDatasetTree());
    expect(screen.queryByRole("button", { name: "Edit Reservoirs" })).toBeNull();
    expect(screen.getByRole("button", { name: "Switch off Reservoirs" })).toBeTruthy();
  });

  it("shows what the server said about a key of the process, in its row", () => {
    section(fakeOnModuleDatasetTree(), {}, { errors: { openWaterEvap: "No such dataset." } });
    expect(within(rowOf("Evaporation from Open Water")).getByText("No such dataset.")).toBeTruthy();
  });
});

describe("the Processes section: Add a process", () => {
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Add a process" }));
  const drawer = () => screen.getByRole("dialog", { name: "Add a process" });

  it("lists every process of the version with a count in each filter, grouped by state", () => {
    section(withDerived(fakeSwitchOnTree()), {
      variables: ["discharge", "streamAge"],
    });
    open();
    expect(within(drawer()).getByText(/All 6 processes of WBM 23\.9\.0/)).toBeTruthy();
    const chip = (name: RegExp) => within(drawer()).getByRole("button", { name });
    expect(chip(/^All/).textContent).toContain("6");
    expect(chip(/^On/).textContent).toContain("1");
    expect(chip(/^Can be added/).textContent).toContain("3");
    expect(chip(/^Turned on by an output/).textContent).toContain("1");
    expect(chip(/^Not available yet/).textContent).toContain("1");
    expect(
      within(drawer())
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent)
    ).toEqual(["On1", "Can be added3", "Turned on by an output1", "Not available yet1"]);
  });

  it("says what a process needs, why one cannot be added, and what turns the others on", () => {
    section(withDerived(fakeSwitchOnTree()));
    open();
    expect(within(drawer()).getByText("Needs glacier melt discharge and glacier area fraction")).toBeTruthy();
    expect(within(drawer()).getByText("An output named streamAge")).toBeTruthy();
    expect(within(drawer()).getByText("An output ending _rr and _bf")).toBeTruthy();
    // the reason the backend gives for a process it cannot add
    const irrigation = within(drawer()).getByText("Irrigated crops").closest("li") as HTMLElement;
    expect(irrigation.textContent).not.toContain("Needs");
    expect(within(irrigation).queryByRole("button")).toBeNull();
  });

  it("filters by state, and by a search that looks in names, init keys and what a process needs", () => {
    section(withDerived(fakeSwitchOnTree()));
    open();
    fireEvent.click(within(drawer()).getByRole("button", { name: /^Can be added/ }));
    expect(
      within(drawer())
        .getAllByRole("listitem")
        .map((li) => li.getAttribute("data-process"))
    ).toEqual(["Glaciers", "Impervious", "DIN"]);
    expect(
      within(drawer())
        .getByRole("button", { name: /^Can be added/ })
        .getAttribute("aria-pressed")
    ).toBe("true");
    fireEvent.click(within(drawer()).getByRole("button", { name: /^All/ }));
    fireEvent.change(within(drawer()).getByRole("searchbox", { name: "Search processes" }), { target: { value: "impervious" } });
    expect(
      within(drawer())
        .getAllByRole("listitem")
        .map((li) => li.getAttribute("data-process"))
    ).toEqual(["Impervious"]);
    fireEvent.change(within(drawer()).getByRole("searchbox", { name: "Search processes" }), { target: { value: "zzz" } });
    expect(within(drawer()).getByRole("status").textContent).toBe("No process matches “zzz”.");
    fireEvent.click(within(drawer()).getByRole("button", { name: "Clear search" }));
    expect(within(drawer()).getAllByRole("listitem").length).toBe(6);
  });

  it("marks a process that is on, and one an output turns on offers the outputs", () => {
    const { onChooseOutputs } = section(withDerived(fakeModelParameters()), {
      variables: ["discharge"],
    });
    open();
    const glaciers = within(drawer())
      .getAllByRole("listitem")
      .find((li) => li.getAttribute("data-process") === "Glaciers")!;
    expect(within(glaciers).getByText("On")).toBeTruthy();
    fireEvent.click(within(drawer()).getAllByRole("button", { name: "Choose outputs" })[0]);
    // the drawer closes, and the page goes to the outputs
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onChooseOutputs).toHaveBeenCalledTimes(1);
  });

  it("opens the card of a process in place, fills in what only one dataset fits, and writes nothing until Add", () => {
    const { changes } = section(fakeSwitchOnTree());
    open();
    fireEvent.click(
      within(drawer()).getByRole("button", {
        name: "Add Runoff from Glaciated Areas",
      })
    );
    const card = within(drawer()).getByRole("group", {
      name: "Runoff from Glaciated Areas",
    });
    expect(within(card).getAllByText("The only one published")).toHaveLength(2);
    expect(changes).toEqual([]);
    fireEvent.click(
      within(card).getByRole("button", {
        name: "Add runoff from glaciated areas",
      })
    );
    // it closes, the process is a row with its datasets, and the change is written once
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(changes).toHaveLength(1);
    expect(changes[0].custom_params).toEqual({
      "Glaciers.glMelt": "/wbm/data_init/glaciers/discharge_m.init",
      "Glaciers.glArea": "/wbm/data_init/glaciers/area_1km.init",
    });
    expect(changes[0]).not.toHaveProperty("forks");
    expect(rowOf("Runoff from Glaciated Areas")).toBeTruthy();
    expect(screen.getByText("2 more can be added with the published data")).toBeTruthy();
  });

  it("closes a card with Cancel, and has one card open at a time", () => {
    section(fakeSwitchOnTree());
    open();
    fireEvent.click(
      within(drawer()).getByRole("button", {
        name: "Add Runoff from Glaciated Areas",
      })
    );
    fireEvent.click(within(drawer()).getByRole("button", { name: "Add Nitrogen tracking" }));
    expect(
      within(drawer()).queryByRole("group", {
        name: "Runoff from Glaciated Areas",
      })
    ).toBeNull();
    expect(within(drawer()).getByRole("group", { name: "Nitrogen tracking" })).toBeTruthy();
    fireEvent.click(within(drawer()).getByRole("button", { name: "Cancel" }));
    expect(within(drawer()).queryByRole("group", { name: "Nitrogen tracking" })).toBeNull();
    expect(within(drawer()).getByRole("button", { name: "Add Nitrogen tracking" })).toBeTruthy();
  });

  it("waits for a constant where a process requires one, starts the other settings at WBM's defaults, and then adds it", () => {
    const { last } = section(fakeSwitchOnTree());
    open();
    fireEvent.click(within(drawer()).getByRole("button", { name: "Add Nitrogen tracking" }));
    const card = within(drawer()).getByRole("group", {
      name: "Nitrogen tracking",
    });
    const add = within(card).getByRole("button", {
      name: "Add nitrogen tracking",
    }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expect(within(card).getByRole("status").textContent).toBe("Choose developed land fraction to add it.");
    fireEvent.change(within(card).getByLabelText("Developed land fraction"), {
      target: { value: "0.3" },
    });
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    expect(last().custom_params).toEqual({
      "DIN.scale": "2",
      "DIN.luSub": "0.3",
    });
  });

  it("fills in the dataset of a process that is one, where only one fits, and says so", () => {
    const { last } = section(fakeSwitchOnTree());
    open();
    fireEvent.click(
      within(drawer()).getByRole("button", {
        name: "Add Impervious surface runoff",
      })
    );
    const card = within(drawer()).getByRole("group", {
      name: "Impervious surface runoff",
    });
    expect(within(card).getByText("The only one published")).toBeTruthy();
    expect(within(card).getByText("Impervious surface runoff data")).toBeTruthy();
    fireEvent.click(
      within(card).getByRole("button", {
        name: "Add impervious surface runoff",
      })
    );
    expect(Object.keys(last().custom_params ?? {})).toEqual(["Impervious"]);
  });

  it("gives focus back to the Add a process button when it closes", async () => {
    section(fakeSwitchOnTree());
    const button = screen.getByRole("button", { name: "Add a process" });
    open();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(within(drawer()).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});

describe("the Processes section: the natural-flow baseline", () => {
  it("is offered while a human water-use process is on, and switches it off in one step with Undo", () => {
    const tree = fakeIrrigationTree();
    const { last } = section(tree, {
      custom_params: { "Irrigation.CropAreaFrac": "0.5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Switch off human water use" }));
    expect(last().custom_params).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(last().custom_params).toEqual({ "Irrigation.CropAreaFrac": "0.5" });
  });

  it("is not offered when no human water-use process is on", () => {
    section(fakeModelParameters());
    expect(screen.queryByRole("button", { name: "Switch off human water use" })).toBeNull();
  });
});

/** The fixtures' tree with the river routing group of the real tree: the method (an enum) and one other key. */
const withRouting = (tree: ModelParameters = fakeModelParameters()): ModelParameters => ({
  ...tree,
  groups: [
    ...tree.groups,
    {
      kind: "group",
      key: "rivers_groundwater",
      label: "Rivers, lakes and groundwater",
      doc: null,
      tier: "basic",
      children: [
        {
          kind: "group",
          key: "routing",
          label: "River routing",
          doc: null,
          tier: "basic",
          children: [
            fakeParamField("Routing.method", {
              key: "method",
              label: "Routing method",
              type: "enum",
              current: "LRR",
              default: "LRR",
              options: ["LRR", "Muskingum", "Flush"].map((value) => ({
                value,
                label: value,
              })),
            }),
            fakeParamField("Routing.velocity_method", {
              key: "velocity_method",
              label: "Stream velocity method",
              current: "Constant",
            }),
          ],
        },
      ],
    },
  ],
});

describe("the Processes section: the river routing method", () => {
  it("is a row above the list of processes, with the method in force", () => {
    section(withRouting());
    const card = screen.getByRole("list", { name: "River routing" });
    const row = within(card).getByRole("listitem");
    expect(row.getAttribute("data-setting-row")).toBe("Routing.method");
    expect(row.textContent).toContain("Routing method");
    expect(row.textContent).toContain("LRR");
    const processes = screen.getByRole("list", {
      name: "Processes that are on",
    });
    expect(card.compareDocumentPosition(processes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // it is not one of the processes
    expect(rows().some((li) => li.getAttribute("data-setting-row") === "Routing.method")).toBe(false);
  });

  it("writes the method chosen in the drawer, shows what the snapshot had, and Reset takes it back", async () => {
    const { last } = section(withRouting());
    fireEvent.click(screen.getByRole("button", { name: /Change/ }));
    fireEvent.click(await screen.findByRole("radio", { name: /Muskingum/ }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(last().custom_params).toEqual({ "Routing.method": "Muskingum" });
    const row = screen.getByRole("list", { name: "River routing" });
    await waitFor(() => expect(row.textContent).toContain("Muskingum"));
    expect(row.textContent).toContain("LRR");
    fireEvent.click(within(row).getByRole("button", { name: /Reset/ }));
    expect(last().custom_params ?? {}).toEqual({});
  });

  it("is not drawn when the tree has no routing method", () => {
    section(fakeModelParameters());
    expect(screen.queryByRole("list", { name: "River routing" })).toBeNull();
  });
});
