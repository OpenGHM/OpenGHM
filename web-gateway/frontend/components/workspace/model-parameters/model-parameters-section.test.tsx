import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ModelParametersSection, UnplacedParameters } from "@/components/workspace/model-parameters/model-parameters-section";
import { ShowAdvancedProvider } from "@/components/workspace/settings-advanced";
import { RevealProvider, type RevealRequest } from "@/components/workspace/settings-reveal";
import { allModules, type CustomParams, type ModelParameters, type ParamGroup } from "@/lib/workspace/model-parameters";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import { choose as pick, chosen, group as choiceGroup, radios, values } from "@/lib/workspace/radio-test-helpers";
import {
  CROPS_C,
  CROP_CSV,
  CROP_CSV_OTHER,
  FORK_PRECIP_INIT,
  FORK_REPAIRED_INIT,
  EVAP_ALT,
  EVAP_OWN,
  fakeFileChoice,
  fakeForkTree,
  fakeModelParameters,
  fakeOnModuleDatasetTree,
  fakeParamField,
  fakeSwitchOnTree,
} from "@/lib/workspace/fixtures";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

afterEach(cleanup);

const READY: ModelParametersState = { status: "ready", tree: fakeModelParameters() };

/** The section as the run step holds it: `custom_params` is state, and every
 *  change is also reported to `onChange`, so a test can read both. */
function section({
  state = READY,
  initial = null,
  errors,
  error,
  onRetry,
  step = stepOf(state),
  part,
  advanced = false,
  reveal = null,
}: {
  /** The page's "Show advanced" (`useShowAdvanced`). */
  advanced?: boolean;
  /** The page's latest request to bring one key into view (`useRevealRequest`). */
  reveal?: RevealRequest | null;
  step?: string;
  /** Which of the two sections of a step this draws (Where and When are `region_period`). */
  part?: "where" | "when";
  state?: ModelParametersState;
  initial?: CustomParams | null;
  errors?: Record<string, string>;
  error?: string | null;
  onRetry?: () => void;
} = {}) {
  const onChange = vi.fn();
  function Harness() {
    const [custom, setCustom] = useState<CustomParams | null>(initial);
    return (
      <ModelParametersSection
        state={state}
        step={step}
        part={part}
        custom={custom}
        errors={errors}
        error={error}
        onRetry={onRetry}
        onChange={(next) => {
          onChange(next);
          setCustom(next);
        }}
      />
    );
  }
  const wrapped = (r: RevealRequest | null) => (
    <ShowAdvancedProvider value={{ showAdvanced: advanced, setShowAdvanced: () => {} }}>
      <RevealProvider value={r}>
        <Harness />
      </RevealProvider>
    </ShowAdvancedProvider>
  );
  const view = render(wrapped(reveal));
  return { onChange, ...view, request: (r: RevealRequest | null) => view.rerender(wrapped(r)) };
}

/** What Review lists of the draft that no step has a row for (`UnplacedParameters`), with `custom_params` as state. */
function unplaced({
  state = READY,
  initial = null,
  errors,
}: { state?: ModelParametersState; initial?: CustomParams | null; errors?: Record<string, string> } = {}) {
  const onChange = vi.fn();
  function Harness() {
    const [custom, setCustom] = useState<CustomParams | null>(initial);
    return (
      <UnplacedParameters
        state={state}
        custom={custom}
        errors={errors}
        onChange={(next) => {
          onChange(next);
          setCustom(next);
        }}
      />
    );
  }
  return { onChange, ...render(<Harness />) };
}

/** The step a tree is drawn in when a test does not say: the tree's own `land` step when it has one (the
 *  default fixture), else its first group, which is what the other fixtures put their processes in. */
function stepOf(state: ModelParametersState): string {
  if (state.status !== "ready") return "land";
  const keys = state.tree.groups.map((g) => (g.kind === "group" ? g.key : ""));
  return keys.includes("land") ? "land" : keys[0];
}

const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)![0];

/** How many changes "Reset all" says it would remove (it asks first, and Keep changes leaves everything): 0 when the
 *  section draws no Reset all, which it does only while it has a change. */
function changes(): number {
  const buttons = screen.queryAllByRole("button", { name: "Reset all" });
  if (buttons.length === 0) return 0;
  fireEvent.click(buttons[0]);
  const dialog = screen.getByRole("alertdialog", { name: "Reset all parameters of this step?" });
  const n = Number(/(\d+) (?:change|value)/.exec(dialog.textContent ?? "")![1]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep changes" }));
  return n;
}

describe("a step of the wizard: its cards", () => {
  it("draws the step's group as one card for each of its groups, with a heading, and nothing of another step", () => {
    section();
    expect(screen.getByRole("heading", { level: 3, name: "Soil moisture and runoff" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Glaciers" })).toBeTruthy();
    expect(screen.getByLabelText("Soil moisture drying coefficient")).toBeTruthy();
    // no disclosure of a card, no "Edit model parameters" button
    expect(screen.queryByRole("button", { name: "Edit model parameters" })).toBeNull();
    // the other steps' fields are theirs
    expect(screen.queryByLabelText("Spin-up loops")).toBeNull();
    expect(screen.queryByLabelText("Run description")).toBeNull();
  });

  it("draws another step of the same tree: its group's cards and fields", () => {
    section({ step: "region_period" });
    expect(screen.getByRole("heading", { level: 3, name: "Spin-up" })).toBeTruthy();
    expect(screen.getByLabelText("Spin-up loops")).toBeTruthy();
    expect(screen.queryByLabelText("Soil moisture drying coefficient")).toBeNull();
    cleanup();
    section({ step: "review" });
    expect(screen.getByLabelText("Run description")).toBeTruthy();
  });

  it("draws nothing for a step the tree has no group for", () => {
    const { container } = section({ step: "water_use" });
    expect(container.textContent).toBe("");
  });

  it("counts the parameters the draft changes for Reset all, for this step's keys only", () => {
    section({ initial: { "wbmParam.alpha": "7", Glaciers: "", "Spinup.Loops": "3" } });
    // the spin-up key is the region step's
    expect(changes()).toBe(2);
  });
});

describe("Reset all: what it says of processes", () => {
  const askText = () => {
    fireEvent.click(screen.getAllByRole("button", { name: "Reset all" })[0]);
    return screen.getByRole("alertdialog", { name: "Reset all parameters of this step?" }).textContent ?? "";
  };

  it("mentions processes only for a step that has some", () => {
    section({ initial: { "wbmParam.alpha": "7", Glaciers: "" } });
    expect(askText()).toContain("Processes of this step return");
    cleanup();
    section({ step: "region_period", initial: { "Spinup.Loops": "3" } });
    expect(askText()).not.toMatch(/process/i);
  });
});

describe("a step of the wizard: groups and tiers", () => {
  it("shows a step's basic fields at once, in cards that cannot be closed", () => {
    section();
    expect(screen.getByLabelText("Soil moisture drying coefficient")).toBeTruthy();
    expect(screen.getByLabelText("Infiltration method")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Soil moisture and runoff" })).toBeNull();
  });

  it("hides the advanced fields until the page's Show advanced is on", () => {
    // HBV's factor applies only with the HBV infiltration method (its `show_if`), so the draft uses it
    section({ initial: { "wbmParam.Infiltration": "HBV" } });
    expect(screen.getByLabelText("Soil moisture drying coefficient")).toBeTruthy();
    expect(screen.queryByLabelText("Runoff storage limit")).toBeNull();
    expect(screen.queryByLabelText("HBV direct infiltration recharge factor")).toBeNull();
    // no disclosure of its own, and no switch of its own: the page has the one
    expect(screen.queryByRole("button", { name: "Advanced" })).toBeNull();
    expect(screen.queryByRole("switch", { name: /^Show advanced/ })).toBeNull();
    cleanup();
    section({ initial: { "wbmParam.Infiltration": "HBV" }, advanced: true });
    expect(screen.getByLabelText("Runoff storage limit")).toBeTruthy();
    expect(screen.getByLabelText("HBV direct infiltration recharge factor")).toBeTruthy();
  });

  it("treats everything below an advanced group as advanced, at any depth, with no Advanced disclosure", () => {
    const soil: ParamGroup = {
      kind: "group",
      key: "soil_runoff",
      label: "Soil runoff",
      doc: "How the soil gives water up.",
      tier: "advanced",
      children: [fakeParamField("wbmParam.alpha", { key: "alpha", label: "Soil moisture drying coefficient", tier: "basic", current: "5" })],
    };
    const tree: ModelParameters = {
      code_version: "22.1.1",
      groups: [{ kind: "group", key: "land", label: "Land surface and soil", doc: null, tier: "basic", children: [soil] }],
    };
    section({ state: { status: "ready", tree } });
    // nothing basic is left: no card
    expect(screen.queryByRole("heading", { name: "Soil runoff" })).toBeNull();
    cleanup();
    section({ state: { status: "ready", tree }, advanced: true });
    expect(screen.queryByRole("button", { name: "Advanced" })).toBeNull();
    // the group is a card with a heading, not a disclosure
    expect(screen.getByRole("heading", { name: "Soil runoff" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Soil runoff" })).toBeNull();
    expect(screen.getByText("How the soil gives water up.")).toBeTruthy();
    expect(screen.getByLabelText("Soil moisture drying coefficient")).toBeTruthy();
    // the field row is told it is advanced
    expect(screen.getByText("Advanced")).toBeTruthy();
  });

  it("draws a group inside a card as a heading with its help, over its fields, and a deeper one smaller", () => {
    const tree: ModelParameters = {
      code_version: "23.9.0",
      groups: [
        {
          kind: "group",
          key: "climate",
          label: "Climate",
          doc: null,
          tier: "basic",
          children: [
            {
              kind: "group",
              key: "forcing",
              label: "Precipitation and temperature",
              doc: "The forcing.",
              tier: "basic",
              children: [
                fakeParamField("A.one", { key: "one", label: "Plain one" }),
                {
                  kind: "group",
                  key: "extra",
                  label: "Additional climate drivers",
                  doc: "Drivers beyond precipitation.",
                  tier: "basic",
                  children: [
                    {
                      kind: "group",
                      key: "wind",
                      label: "Wind speed U",
                      doc: null,
                      tier: "basic",
                      children: [fakeParamField("Wind.scale", { key: "scale", label: "Wind scale" })],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    section({ state: { status: "ready", tree } });
    const card = screen.getByRole("heading", { level: 3, name: "Precipitation and temperature" });
    expect(card).toBeTruthy();
    expect(screen.getByText("The forcing.")).toBeTruthy();
    const extra = screen.getByRole("heading", { name: "Additional climate drivers" });
    const wind = screen.getByRole("heading", { name: "Wind speed U" });
    expect(extra.className).toContain("text-[14px]");
    expect(wind.className).toContain("uppercase");
    expect(wind.className).toContain("text-[13px]");
    expect(wind.closest("section")!.className).toContain("pl-3");
    expect(screen.getByText("Drivers beyond precipitation.")).toBeTruthy();
    expect(screen.getByLabelText("Wind scale")).toBeTruthy();
  });

  it("puts what a step passes as a lead above the group's fields, even when the group shows none", () => {
    const tree: ModelParameters = {
      code_version: "23.9.0",
      groups: [
        {
          kind: "group",
          key: "region_period",
          label: "Region and period",
          doc: null,
          tier: "basic",
          children: [
            {
              kind: "group",
              key: "period",
              label: "Run period",
              doc: null,
              tier: "basic",
              children: [fakeParamField("MT_Code_Name.Calendar", { key: "calendar", label: "Calendar", tier: "advanced" })],
            },
          ],
        },
      ],
    };
    render(
      <ModelParametersSection
        state={{ status: "ready", tree }}
        step="region_period"
        custom={null}
        leads={{ period: <p>The dates go here</p> }}
        onChange={() => {}}
      />
    );
    expect(screen.getByRole("heading", { name: "Run period" })).toBeTruthy();
    expect(screen.getByText("The dates go here")).toBeTruthy();
    expect(screen.queryByLabelText("Calendar")).toBeNull();
  });

  it("shows a read-only field's value without a control", () => {
    section();
    expect(screen.queryByLabelText("Runoff storage release coefficient")).toBeNull();
    expect(screen.getByText("Runoff storage release coefficient")).toBeTruthy();
  });

  it("shows an advanced field that holds a change even while Show advanced is off", () => {
    section({ initial: { "wbmParam.maxRffStorage": "500" } });
    expect((screen.getByLabelText("Runoff storage limit") as HTMLInputElement).value).toBe("500");
    // the other advanced field does not apply (Infiltration is not HBV): not laid out, not counted
    expect(screen.queryByLabelText("HBV direct infiltration recharge factor")).toBeNull();
  });

  it("keeps the fields of a changed value shown when the change is reset", () => {
    section({ initial: { "wbmParam.alpha": "7" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset Soil moisture drying coefficient" }));
    expect(screen.getByLabelText("Soil moisture drying coefficient")).toBeTruthy();
  });
});

describe("a step of the wizard: Reset all", () => {
  it("in Where leaves the spin-up, which When shows, alone, and counts only its own", () => {
    const tree = fakeModelParameters();
    (tree.groups[0] as { children: unknown[] }).children.push(fakeParamField("Region.Extra", { key: "extra", label: "Extra", type: "int", current: "1" }));
    const { onChange } = section({
      state: { status: "ready", tree },
      step: "region_period",
      part: "where",
      initial: { "Spinup.Loops": "2", "Region.Extra": "3" },
    });
    expect(changes()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Reset all" }));
    expect(last(onChange)).toEqual({ "Spinup.Loops": "2" });
  });

  it("has no toolbar: no search box, no filters, no Show advanced switch, and no Reset all while nothing changed", () => {
    section();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^(All|Editable|Changed)/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: /^Show advanced/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset all" })).toBeNull();
    // nothing to show above the cards: no empty bar
    expect(document.querySelector(".justify-end")).toBeNull();
  });

  it("resets the step's changes after a confirmation: the changes and the copies, and not the other steps' keys", () => {
    const calls: [CustomParams | null, DatasetFork[] | null | undefined][] = [];
    const fork = { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "2" } };
    function Harness() {
      const [custom, setCustom] = useState<CustomParams | null>({ "MT_Precip.Scale": "1.5", Glaciers: "" });
      const [held, setForks] = useState<DatasetFork[] | null>([fork]);
      return (
        <ModelParametersSection
          state={{ status: "ready", tree: fakeForkTree() }}
          step="climate"
          datasetId="snap-1"
          custom={custom}
          forks={held}
          onChange={(next, nextForks) => {
            calls.push([next, nextForks]);
            setCustom(next);
            if (nextForks !== undefined) setForks(nextForks);
          }}
        />
      );
    }
    render(<Harness />);
    // Glaciers is the land step's key: this step counts the scale and the copy
    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));
    const dialog = screen.getByRole("alertdialog", { name: "Reset all parameters of this step?" });
    expect(within(dialog).getByText(/2 changes will be removed/)).toBeTruthy();
    // Keep changes leaves everything as it is
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep changes" }));
    expect(calls).toHaveLength(0);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Reset all" }));
    expect(calls.at(-1)).toEqual([{ Glaciers: "" }, null]);
    expect(screen.queryByRole("button", { name: "Reset all" })).toBeNull();
  });

  it("forgets the modules it had open when everything is reset", () => {
    const tree = fakeSwitchOnTree();
    const { onChange } = section({ state: { status: "ready", tree }, initial: { "Glaciers.glMelt": "/wbm/data_init/glaciers/discharge_m.init" } });
    fireEvent.click(screen.getByRole("switch", { name: "Nitrogen tracking" }));
    expect(screen.getByLabelText("Loading scale")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Reset all" }));
    expect(last(onChange)).toBeNull();
    expect(screen.queryByLabelText("Loading scale")).toBeNull();
    expect(screen.queryByLabelText("Glacier melt discharge")).toBeNull();
  });
});

describe("a step of the wizard: changing and resetting", () => {
  const alpha = () => screen.getByLabelText("Soil moisture drying coefficient") as HTMLInputElement;
  const reach = () => {
  };

  it("writes custom_params[path] as the text typed, and counts it", () => {
    const { onChange } = section();
    reach();
    fireEvent.change(alpha(), { target: { value: "7.5" } });
    expect(last(onChange)).toEqual({ "wbmParam.alpha": "7.5" });
    expect(alpha().value).toBe("7.5");
    expect(changes()).toBe(1);
    expect(within(document.querySelector('[data-param-path="wbmParam.alpha"]') as HTMLElement).getByText("Changed")).toBeTruthy();
  });

  it("keeps the other changes, and a change to an enum, a flag, a string and a date writes its text", () => {
    const { onChange } = section({ initial: { "wbmParam.alpha": "7" } });
    fireEvent.change(screen.getByLabelText("Infiltration method"), { target: { value: "HBV" } });
    fireEvent.click(screen.getByRole("switch", { name: "Endorheic directions" }));
    expect(last(onChange)).toEqual({
      "wbmParam.alpha": "7",
      "wbmParam.Infiltration": "HBV",
      "wbmParam.endorheicDir": "1",
    });
    // a string, a date and an integer, each in the step that holds it
    cleanup();
    const review = section({ step: "review" });
    fireEvent.change(screen.getByLabelText("Run description"), { target: { value: "New" } });
    expect(last(review.onChange)).toEqual({ Comment: "New" });
    cleanup();
    const region = section({ step: "region_period", initial: { "Spinup.Loops": "2" } });
    fireEvent.change(screen.getByLabelText("Spin-up start, year"), { target: { value: "2002" } });
    expect(last(region.onChange)).toMatchObject({ "Spinup.Start": "2002-01-01", "Spinup.Loops": "2" });
  });

  it("does not keep a value that is the snapshot's own", () => {
    const { onChange } = section({ initial: { "wbmParam.alpha": "7" } });
    expect(alpha().value).toBe("7");
    fireEvent.change(alpha(), { target: { value: "5" } });
    expect(last(onChange)).toBeNull();
    expect(changes()).toBe(0);
  });

  it("resets a field: the key goes, and the snapshot's value is back", () => {
    const { onChange } = section({ initial: { "wbmParam.alpha": "7", "wbmParam.Infiltration": "HBV" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset Soil moisture drying coefficient" }));
    expect(last(onChange)).toEqual({ "wbmParam.Infiltration": "HBV" });
    expect(alpha().value).toBe("5");
    expect(screen.queryByRole("button", { name: "Reset Soil moisture drying coefficient" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reset Infiltration method" }));
    expect(last(onChange)).toBeNull();
  });
});

describe("a step of the wizard: modules", () => {
  const card = () => document.querySelector('[data-param-path="Glaciers"]') as HTMLElement;
  const toggle = () => within(card()).getByRole("switch", { name: "Runoff from Glaciated Areas" }) as HTMLInputElement;
  const reach = () => {
  };

  it("is a row that says the module is on, with its key and a switch that is on", () => {
    section();
    reach();
    expect(within(card()).getByRole("heading", { name: "Runoff from Glaciated Areas" })).toBeTruthy();
    expect(within(card()).getByText("On")).toBeTruthy();
    // the init key is for Show advanced
    expect(within(card()).queryByText("Glaciers")).toBeNull();
    cleanup();
    section({ advanced: true });
    expect(within(card()).getByText("Glaciers")).toBeTruthy();
    expect(toggle().checked).toBe(true);
    expect(toggle().disabled).toBe(false);
    // no buttons: the switch does what Switch on, Switch off and Reset did
    expect(within(card()).queryByRole("button", { name: /Switch|Reset/ })).toBeNull();
    expect(within(card()).queryByText("Changed")).toBeNull();
  });

  it("switches off with an empty value on the module's own key, says so, and switches back on", () => {
    const { onChange } = section({ initial: { "Glaciers.glRatio": "2" } });
    reach();
    fireEvent.click(toggle());
    // What its parameters were set to goes with it.
    expect(last(onChange)).toEqual({ Glaciers: "" });
    expect(toggle().checked).toBe(false);
    expect(within(card()).getByText("Switched off")).toBeTruthy();
    expect(within(card()).getByText("Changed")).toBeTruthy();
    expect(changes()).toBe(1);
    // switching it on again is the Reset: the snapshot's module is back
    fireEvent.click(toggle());
    expect(last(onChange)).toBeNull();
    expect(toggle().checked).toBe(true);
    expect(within(card()).getByText("On")).toBeTruthy();
  });

  it("shows the module's own settings in place, while it is on", () => {
    section();
    reach();
    // closed until asked for, unless the draft changes something in it
    expect(within(card()).queryByLabelText("Glacier melt ratio")).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "Show settings of Runoff from Glaciated Areas" }));
    expect(within(card()).getByLabelText("Glacier melt ratio")).toBeTruthy();
    fireEvent.change(within(card()).getByLabelText("Glacier melt ratio"), { target: { value: "2" } });
    expect(card().getAttribute("data-changed")).toBe("true");
    fireEvent.click(toggle());
    expect(within(card()).queryByText("Glacier melt ratio")).toBeNull();
  });

  it("disables the switch when the tree does not allow switching the module off, and for a module that cannot be on", () => {
    const tree = fakeModelParameters();
    const mod = allModules(tree.groups)[0];
    mod.switch_off = false;
    section({ state: { status: "ready", tree } });
    reach();
    expect(toggle().checked).toBe(true);
    expect(toggle().disabled).toBe(true);
    expect(within(card()).getByText("On")).toBeTruthy();
    fireEvent.click(toggle());
    cleanup();

    // off in the snapshot and not switchable: it is in the gathered list, not a row
    mod.switch_off = true;
    mod.state = "off";
    mod.switch_on = false;
    mod.switch_on_reason = "It needs a file.";
    section({ state: { status: "ready", tree } });
    reach();
    expect(screen.queryByRole("switch", { name: "Runoff from Glaciated Areas" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "1 process isn't available for this snapshot" }));
    expect(screen.getByText("It needs a file.")).toBeTruthy();
  });

  it("says what the process simulates in a sentence, and the rest of its help behind More and Less", () => {
    const tree = fakeModelParameters();
    const mod = allModules(tree.groups)[0];
    mod.doc = "WBM reads rasterized glacier area and glacier runoff. It has no glacier module of its own.";
    section({ state: { status: "ready", tree } });
    reach();
    expect(within(card()).getByText("WBM reads rasterized glacier area and glacier runoff.")).toBeTruthy();
    expect(within(card()).queryByText(/no glacier module of its own/)).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "More" }));
    expect(within(card()).getByText(/no glacier module of its own/)).toBeTruthy();
    fireEvent.click(within(card()).getByRole("button", { name: "Less" }));
    expect(within(card()).queryByText(/no glacier module of its own/)).toBeNull();
  });

  it("gives a short help text no More button", () => {
    section();
    reach();
    expect(within(card()).getByText("WBM reads rasterized glacier area and glacier runoff.").className).not.toContain("line-clamp-2");
    expect(within(card()).queryByRole("button", { name: "More" })).toBeNull();
  });
});

describe("a step of the wizard: module cards are collapsed", () => {
  const card = () => document.querySelector('[data-param-path="Glaciers"]') as HTMLElement;
  const header = () =>
    within(card()).getByRole("button", { name: /settings of Runoff from Glaciated Areas$/ });
  const reach = () => {
  };

  it("is collapsed by default, with a one-line summary, and opens on the toggle", () => {
    section();
    reach();
    expect(header().getAttribute("aria-expanded")).toBe("false");
    expect(header().textContent).toMatch(/^\d+ settings?/);
    expect(within(card()).queryByLabelText("Glacier melt ratio")).toBeNull();
    fireEvent.click(header());
    expect(header().getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(header().getAttribute("aria-controls")!)).toBeTruthy();
    expect(within(card()).getByLabelText("Glacier melt ratio")).toBeTruthy();
    fireEvent.click(header());
    expect(within(card()).queryByLabelText("Glacier melt ratio")).toBeNull();
  });

  it("starts open when the draft changes one of its keys, and says how many", () => {
    section({ initial: { "Glaciers.glRatio": "2" } });
    reach();
    expect(header().getAttribute("aria-expanded")).toBe("true");
    expect(header().textContent).toContain("1 changed");
    expect(within(card()).getByLabelText("Glacier melt ratio")).toBeTruthy();
  });

  it("is open when the backend has a message about one of its keys", () => {
    section({ errors: { "Glaciers.glRatio": "Out of range" } });
    expect(header().getAttribute("aria-expanded")).toBe("true");
    expect(within(card()).getByLabelText("Glacier melt ratio")).toBeTruthy();
    expect(within(card()).getByText("Out of range")).toBeTruthy();
  });

  it("opens a module the person has just switched on", () => {
    section({ state: { status: "ready", tree: fakeSwitchOnTree() } });
    const glaciers = () => document.querySelector('[data-param-path="Glaciers"]') as HTMLElement;
    fireEvent.click(within(glaciers()).getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    const toggle = within(glaciers()).getByRole("button", { name: "Hide settings of Runoff from Glaciated Areas" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(glaciers()).getByText("Glacier melt discharge")).toBeTruthy();
  });
});

describe("a step of the wizard: modules with no category", () => {
  /** The switch-on tree with two modules the category list has no label for: one off (hidden) and one the snapshot has on. */
  function treeWithUnlabelled() {
    const tree = fakeSwitchOnTree();
    const group = tree.groups[0];
    if (group.kind !== "group") throw new Error("the fixture starts with a group");
    const makeModule = (path: string, name: string, state: "on" | "off", hidden: boolean) => ({
      kind: "module" as const, key: path.toLowerCase(), name, doc: null, tier: "basic" as const, path, state,
      switch_off: state === "on", switch_on: false,
      switch_on_reason: "It reads data the repository's dataset categories have no label for yet.",
      switch_on_hidden: hidden, candidates: null, children: [],
    });
    group.children.push(makeModule("MT_LAI", "Canopy interception", "off", true), makeModule("Springs", "Springs of the snapshot", "on", false));
    return tree;
  }

  it("does not show a module that has no category while it is off", () => {
    section({ state: { status: "ready", tree: treeWithUnlabelled() } });
    expect(document.querySelector('[data-param-path="MT_LAI"]')).toBeNull();
    expect(screen.queryByText("Canopy interception")).toBeNull();
    // a module the repository only lacks data for stays, with its reason
    expect(document.querySelector('[data-param-path="Glaciers"]')).not.toBeNull();
  });

  it("shows one that the snapshot has on", () => {
    section({ state: { status: "ready", tree: treeWithUnlabelled() } });
    expect(document.querySelector('[data-param-path="Springs"]')).not.toBeNull();
    expect(screen.getByText("Springs of the snapshot")).toBeTruthy();
  });
});

describe("a step of the wizard: what the backend refused", () => {
  it("stays open, shows each message at its field, and opens the group and disclosures that hold it", () => {
    section({
      initial: { "wbmParam.maxRffStorage": "-5", "wbmParam.alpha": "abc" },
      errors: { "wbmParam.maxRffStorage": "Must be at least 0.", "wbmParam.alpha": "Enter a number." },
      error: "Some model parameters are not valid.",
    });
    // No click was needed.
    expect(screen.queryByRole("button", { name: "Edit model parameters" })).toBeNull();
    expect(screen.getByText("Some model parameters are not valid.")).toBeTruthy();
    const alpha = screen.getByLabelText("Soil moisture drying coefficient");
    expect(alpha.getAttribute("aria-invalid")).toBe("true");
    expect(alpha.getAttribute("aria-describedby")).toContain(screen.getByText("Enter a number.").id);
    expect(screen.getByLabelText("Runoff storage limit").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Must be at least 0.")).toBeTruthy();
  });

  it("shows the message of a module's key at the module", () => {
    section({ initial: { Glaciers: "" }, errors: { Glaciers: "This module cannot be switched off." } });
    expect(screen.getByText("This module cannot be switched off.")).toBeTruthy();
  });

  it("keeps a module that cannot be switched on out of the gathered list when the backend has a message for it", () => {
    section({ state: { status: "ready", tree: fakeSwitchOnTree() }, errors: { Irrigation: "This module cannot be switched on." } });
    expect(screen.getByRole("heading", { name: "Irrigated crops" })).toBeTruthy();
    expect(screen.getByText("This module cannot be switched on.")).toBeTruthy();
    // a row of its own that says why it has no switch, and not a line of the gathered list
    expect(screen.queryByRole("switch", { name: "Irrigated crops" })).toBeNull();
    expect(screen.queryByRole("button", { name: /aren't available|isn't available/ })).toBeNull();
  });

  it("shows an advanced field with a message even while Show advanced is off", () => {
    section({
      initial: { "wbmParam.maxRffStorage": "-5" },
      errors: { "wbmParam.maxRffStorage": "Must be at least 0." },
    });
    expect(screen.getByLabelText("Runoff storage limit")).toBeTruthy();
    expect(screen.getByText("Must be at least 0.")).toBeTruthy();
  });

  it("lists a message for a key the tree has no field for, with the key and a way to remove it", () => {
    const { onChange } = unplaced({
      initial: { "Made.up": "1" },
      errors: { "Made.up": "Unknown parameter." },
    });
    expect(screen.getByText("Unknown parameter.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove Made.up" }));
    expect(last(onChange)).toBeNull();
  });
});

describe("a step of the wizard: before and without the tree", () => {
  it("says it is loading, and shows a status when opened", () => {
    section({ state: { status: "loading" } });
    expect(screen.getByText("Loading the parameters…")).toBeTruthy();
    expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("says the parameters are not available for a snapshot whose init could not be read", () => {
    section({ state: { status: "unavailable" } });
    expect(screen.getByText(/init could not be read/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says what failed, and tries again", () => {
    const onRetry = vi.fn();
    section({ state: { status: "error", message: "The server hit a problem." }, onRetry });
    expect(screen.getByText("The server hit a problem.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("still lists what the draft changes, so it can be removed", () => {
    const { onChange } = unplaced({ state: { status: "unavailable" }, initial: { "wbmParam.alpha": "7", Glaciers: "" } });
    expect(screen.getByText("This draft changes")).toBeTruthy();
    expect(screen.getByText("wbmParam.alpha = 7")).toBeTruthy();
    expect(screen.getByText("Glaciers = (switched off)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove wbmParam.alpha" }));
    expect(last(onChange)).toEqual({ Glaciers: "" });
  });

  it("lists a change the tree has no field for, with the tree", () => {
    unplaced({ initial: { "Spinup.Save_Vars": "1" } });
    expect(screen.getByText("Spinup.Save_Vars = 1")).toBeTruthy();
    expect(screen.getByText(/no field for/)).toBeTruthy();
  });
});

describe("a step of the wizard: switching a module on", () => {
  const SWITCH_ON: ModelParametersState = { status: "ready", tree: fakeSwitchOnTree() };
  const MELT = "/wbm/data_init/glaciers/discharge_m.init";
  const AREA = "/wbm/data_init/glaciers/area_1km.init";
  const card = (path: string) => document.querySelector(`[data-param-path="${path}"]`) as HTMLElement;
  const reach = () => {
  };
  const choose = (label: string, value: string) => pick(document.body, label, value);

  it("gives a module the snapshot has off and the backend says can be on a switch that is off", () => {
    section({ state: SWITCH_ON });
    reach();
    expect(within(card("Glaciers")).getByText("Off")).toBeTruthy();
    const toggle = within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(false);
    // none of its fields is shown until it is on
    expect(within(card("Glaciers")).queryByText("Glacier melt discharge")).toBeNull();
  });

  it("gathers a module that cannot be switched on in one closed list, and says why for each when it is opened", () => {
    section({ state: SWITCH_ON });
    reach();
    // not a row of its own, and nothing of it is shown
    expect(screen.queryByRole("switch", { name: "Irrigated crops" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Irrigated crops" })).toBeNull();
    expect(card("Irrigation")).toBeNull();
    const list = screen.getByRole("button", { name: "1 process isn't available for this snapshot" });
    expect(list.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(list);
    expect(list.getAttribute("aria-expanded")).toBe("true");
    const irrigation = card("Irrigation");
    expect(within(irrigation).getByText("Irrigated crops")).toBeTruthy();
    expect(within(irrigation).getByText(/^It needs a file, which cannot be chosen here yet/)).toBeTruthy();
    expect(within(irrigation).queryByRole("button")).toBeNull();
    expect(within(irrigation).queryByRole("switch")).toBeNull();
    expect(within(irrigation).queryByText("Return coefficient")).toBeNull();
    fireEvent.click(list);
    expect(card("Irrigation")).toBeNull();
  });

  it("switches on: the module's required datasets are chosen from the model input's, each by name", () => {
    const { onChange } = section({ state: SWITCH_ON });
    reach();
    fireEvent.click(within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    // nothing is chosen yet, so there is nothing to keep: the module is open, not changed
    expect(last(onChange)).toBeNull();
    expect(within(card("Glaciers")).getByText("Switched on")).toBeTruthy();
    expect((within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }) as HTMLInputElement).checked).toBe(true);
    expect(chosen(document.body, "Glacier melt discharge")).toBe("");
    expect(screen.getAllByText("Required", { selector: "span" })).toHaveLength(2);
    // a required field has no "Not set", and is offered the dataset of its own unit and no other, as cards
    expect(radios(document.body, "Glacier melt discharge")).toHaveLength(1);
    expect(values(document.body, "Glacier melt discharge")).toEqual([MELT]);
    expect(screen.getByText("Glacier discharge, monthly")).toBeTruthy();
    choose("Glacier melt discharge", MELT);
    expect(last(onChange)).toEqual({ "Glaciers.glMelt": MELT });
    choose("Glacier area fraction", AREA);
    expect(last(onChange)).toEqual({ "Glaciers.glMelt": MELT, "Glaciers.glArea": AREA });
    expect(changes()).toBe(2);
    // the pill says what is still to be chosen: glVolume is optional, the others have a value now
    expect(screen.queryByText("Required", { selector: "span" })).toBeNull();
  });

  it("lists a dataset WBM cannot read, disabled, and says why under the field", () => {
    section({ state: SWITCH_ON });
    reach();
    fireEvent.click(within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    const area = choiceGroup(document.body, "Glacier area fraction");
    const renamed = radios(document.body, "Glacier area fraction").filter((r) => r.disabled);
    expect(renamed).toHaveLength(1);
    expect(renamed[0].closest("label")?.title).toContain("fao_irrEfficiency");
    const row = area.closest("[data-param-path]") as HTMLElement;
    fireEvent.click(within(row).getByText("1 dataset cannot be used here"));
    expect(within(row).getAllByText(/Its Code_Name \(fao_irrEfficiency\) differs/).length).toBeGreaterThan(0);
  });

  it("chooses the required file of a module being switched on from the files of its label, on the field's row", () => {
    const tree = fakeSwitchOnTree();
    const group = tree.groups[0];
    if (group.kind !== "group") throw new Error("the fixture starts with a group");
    const irrigation = group.children.find((n) => n.kind === "module" && n.path === "Irrigation");
    if (irrigation?.kind !== "module") throw new Error("the fixture has Irrigation");
    irrigation.switch_on = true;
    irrigation.switch_on_reason = null;
    irrigation.children = [
      fakeParamField("Irrigation.CropParFile", {
        key: "crop_par_file", label: "Crop parameter file", type: "file", required: true, current: null,
        candidates: [
          fakeFileChoice(CROP_CSV, CROPS_C, "Crop parameter file", "table", { name: "Crop parameters v1" }),
          fakeFileChoice(CROP_CSV_OTHER, CROPS_C, "Crop parameter file", "table", { name: "Crop parameters v2", disabled: "Its file is not there." }),
        ],
      }),
    ];
    const { onChange } = section({ state: { status: "ready", tree } });
    reach();
    fireEvent.click(within(card("Irrigation")).getByRole("switch", { name: "Irrigated crops" }));
    expect(screen.queryByRole("combobox", { name: "Crop parameter file" })).toBeNull();
    expect(chosen(document.body, "Crop parameter file")).toBe("");
    expect(values(document.body, "Crop parameter file")).toEqual([CROP_CSV, CROP_CSV_OTHER]);
    const [, v2] = radios(document.body, "Crop parameter file");
    expect(v2.disabled).toBe(true);
    expect(screen.getByText("Its file is not there.")).toBeTruthy();
    choose("Crop parameter file", CROP_CSV);
    expect(last(onChange)).toEqual({ "Irrigation.CropParFile": CROP_CSV });
    // Reset puts the field back to none
    fireEvent.click(screen.getByRole("button", { name: "Reset Crop parameter file" }));
    expect(last(onChange)).toBeNull();
  });

  it("offers a module's datasets from an input the draft does not link, says which input a choice adds, and writes the path", () => {
    const tree = fakeSwitchOnTree();
    const group = tree.groups[0];
    if (group.kind !== "group") throw new Error("the fixture starts with a group");
    const glaciers = group.children.find((n) => n.kind === "module" && n.path === "Glaciers");
    if (glaciers?.kind !== "module") throw new Error("the fixture has Glaciers");
    const input = { id: "g".repeat(64), name: "WBM Ancillary Data: Glaciers", category: "Glaciers" };
    for (const child of glaciers.children) {
      if (child.kind !== "field") continue;
      child.candidates = (child.candidates ?? []).map((c) => ({
        ...c, model_input: input, subcategory: "Glacier runoff", temporal_coverage: null, current: false, linked: false,
      }));
    }
    const { onChange } = section({ state: { status: "ready", tree } });
    reach();
    fireEvent.click(within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    expect(values(document.body, "Glacier melt discharge")).toEqual([MELT]);
    choose("Glacier melt discharge", MELT);
    expect(last(onChange)).toEqual({ "Glaciers.glMelt": MELT });
    expect(within(card("Glaciers")).getAllByText("adds WBM Ancillary Data: Glaciers (Glaciers) to this run's model inputs").length).toBeGreaterThan(0);
  });

  it("adds the file's name to datasets that share a name, and only to those", () => {
    const tree = fakeSwitchOnTree();
    const group = tree.groups[0];
    if (group.kind !== "group") throw new Error("the fixture starts with a group");
    const glaciers = group.children.find((n) => n.kind === "module" && n.path === "Glaciers");
    if (glaciers?.kind !== "module") throw new Error("the fixture has Glaciers");
    const area = glaciers.children.find((n) => n.kind === "field" && n.path === "Glaciers.glArea");
    if (area?.kind !== "field" || !area.candidates?.length) throw new Error("the fixture has glArea candidates");
    const first = area.candidates[0];
    area.candidates = [
      { ...first, value: "/wbm/data_init/glaciers/area_1km.init", name: "Glacier area, 1 km" },
      { ...first, value: "/wbm/data_init/glaciers/area_6min.init", name: "Glacier area, 1 km" },
      { ...first, value: "/wbm/data_init/glaciers/area_other.init", name: "Another area" },
    ];
    section({ state: { status: "ready", tree } });
    reach();
    fireEvent.click(within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    // a card names the file it reads, so datasets of one name can be told apart
    const cards = within(choiceGroup(document.body, "Glacier area fraction")).getAllByRole("listitem");
    expect(cards.filter((li) => li.textContent?.includes("area_1km.init"))).toHaveLength(1);
    expect(cards.filter((li) => li.textContent?.includes("area_6min.init"))).toHaveLength(1);
    expect(cards.filter((li) => li.textContent?.includes("Another area"))).toHaveLength(1);
  });

  it("lets an optional dataset stay unset", () => {
    const { onChange } = section({ state: SWITCH_ON });
    reach();
    fireEvent.click(within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    const notSet = within(choiceGroup(document.body, "Glacier water volume")).getByRole("radio", { name: "Not set" }) as HTMLInputElement;
    expect(notSet.disabled).toBe(false);
    expect(notSet.checked).toBe(true);
    choose("Glacier water volume", "/wbm/data_init/glaciers/volume_y.init");
    expect(last(onChange)).toEqual({ "Glaciers.glVolume": "/wbm/data_init/glaciers/volume_y.init" });
    choose("Glacier water volume", "");
    expect(last(onChange)).toBeNull();
  });

  it("resets: the module is off again, and what was chosen is gone", () => {
    const { onChange } = section({ state: SWITCH_ON, initial: { "Glaciers.glMelt": MELT, "Glaciers.glArea": AREA } });
    reach();
    expect(within(card("Glaciers")).getByText("Switched on")).toBeTruthy();
    fireEvent.click(within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    expect(last(onChange)).toBeNull();
    expect(within(card("Glaciers")).getByText("Off")).toBeTruthy();
    expect(within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" })).toBeTruthy();
    expect(within(card("Glaciers")).queryByText("Glacier melt discharge")).toBeNull();
  });

  it("resets a module that was opened and has nothing chosen", () => {
    section({ state: SWITCH_ON });
    reach();
    fireEvent.click(within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    fireEvent.click(within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    expect(within(card("Glaciers")).getByText("Off")).toBeTruthy();
  });

  it("starts a required scalar at WBM's default when it switches on", () => {
    const { onChange } = section({ state: SWITCH_ON });
    reach();
    fireEvent.click(within(card("DIN")).getByRole("switch", { name: "Nitrogen tracking" }));
    expect(last(onChange)).toEqual({ "DIN.scale": "2" });
    expect((screen.getByLabelText("Loading scale") as HTMLInputElement).value).toBe("2");
    fireEvent.click(within(card("DIN")).getByRole("switch", { name: "Nitrogen tracking" }));
    expect(last(onChange)).toBeNull();
  });

  it("switches on a module that is itself a dataset by choosing one for its own key, or a constant", () => {
    const { onChange } = section({ state: SWITCH_ON });
    reach();
    fireEvent.click(within(card("Impervious")).getByRole("switch", { name: "Impervious surface runoff" }));
    expect(last(onChange)).toBeNull();
    const dataset = choiceGroup(card("Impervious"), "Dataset");
    expect(within(dataset).getAllByRole("radio").some((r) => (r as HTMLInputElement).disabled)).toBe(true);
    pick(card("Impervious"), "Dataset", AREA);
    expect(last(onChange)).toEqual({ Impervious: AREA });
    // a constant goes to the same key, and the select shows no dataset
    const constant = within(choiceGroup(card("Impervious"), "Dataset")).getByLabelText("Dataset, a constant") as HTMLInputElement;
    fireEvent.change(constant, { target: { value: "0.2" } });
    expect(last(onChange)).toEqual({ Impervious: "0.2" });
    expect(chosen(card("Impervious"), "Dataset")).toBe("");
    expect((within(card("Impervious")).getByRole("radio", { name: "A constant" }) as HTMLInputElement).checked).toBe(true);
    expect((within(card("Impervious")).getByLabelText("Dataset, a constant") as HTMLInputElement).value).toBe("0.2");
    fireEvent.click(within(card("Impervious")).getByRole("switch", { name: "Impervious surface runoff" }));
    expect(last(onChange)).toBeNull();
  });

  it("gives a field with no datasets in the model input a constant and nothing to choose from", () => {
    const { onChange } = section({ state: SWITCH_ON });
    reach();
    fireEvent.click(within(card("DIN")).getByRole("switch", { name: "Nitrogen tracking" }));
    const field = screen.getByLabelText("Developed land fraction") as HTMLInputElement;
    expect(field.tagName).toBe("INPUT");
    expect(field.placeholder).toBe("Constant");
    fireEvent.change(field, { target: { value: "0.3" } });
    expect(last(onChange)).toEqual({ "DIN.scale": "2", "DIN.luSub": "0.3" });
  });

  it("shows a module the draft switched on as on when it comes back, from what it sets", () => {
    section({ state: SWITCH_ON, initial: { "Glaciers.glMelt": MELT, "Glaciers.glArea": AREA } });
    reach();
    // the only discharge dataset is chosen: a summary, with no button to change it
    expect(screen.queryByRole("button", { name: /dataset for Glacier melt discharge$/ })).toBeNull();
    expect(chosen(document.body, "Glacier area fraction")).toBe(AREA);
  });

  it("shows the backend's message for the module at its card, and for a dataset at its field", () => {
    section({
      state: SWITCH_ON,
      initial: { "Glaciers.glMelt": MELT },
      errors: {
        Glaciers: "Runoff from Glaciated Areas is being switched on but does not set Glacier area fraction (Glaciers.glArea).",
        "Glaciers.glMelt": "This is not a dataset of the snapshot's model input.",
      },
    });
    expect(within(card("Glaciers")).getByText(/does not set Glacier area fraction/)).toBeTruthy();
    expect(within(card("Glaciers")).getByText("This is not a dataset of the snapshot's model input.")).toBeTruthy();
  });
});

describe("a step of the wizard: dataset forks", () => {
  const FORKS: ModelParametersState = { status: "ready", tree: fakeForkTree() };
  const AREA = "/wbm/data_init/glaciers/area_1km.init";
  const MELT = "/wbm/data_init/glaciers/discharge_m.init";
  const card = (path: string) => document.querySelector(`[data-param-path="${path}"]`) as HTMLElement;

  /** The section with `custom_params` and the forks as state; `calls` has every change as the run
   *  step gets it: the custom parameters, and the forks only when they changed too. */
  function forkSection({
    initial = null,
    forks = null,
    errors,
  }: { initial?: CustomParams | null; forks?: DatasetFork[] | null; errors?: Record<string, string> } = {}) {
    const calls: [CustomParams | null, DatasetFork[] | null | undefined][] = [];
    function Harness() {
      const [custom, setCustom] = useState<CustomParams | null>(initial);
      const [held, setForks] = useState<DatasetFork[] | null>(forks);
      return (
        <>
          {["climate", "land"].map((step) => (
            <ModelParametersSection
              key={step}
              state={FORKS}
              step={step}
              datasetId="snap-1"
              custom={custom}
              forks={held}
              errors={errors}
              onChange={(next, nextForks) => {
                calls.push(nextForks === undefined ? [next, undefined] : [next, nextForks]);
                setCustom(next);
                if (nextForks !== undefined) setForks(nextForks);
              }}
            />
          ))}
        </>
      );
    }
    const view = render(<Harness />);
    return { calls, ...view };
  }

  it("offers Edit dataset on a field that reads a data init and the tree says can be copied, and on no other", () => {
    forkSection();
    expect(within(card("MT_Precip.Primary")).getByRole("button", { name: "Edit dataset merra2_prectotcorr_d.init" })).toBeTruthy();
    expect(within(card("MT_Precip.Scale")).queryByRole("button", { name: /Edit dataset/ })).toBeNull();
  });

  it("copies the dataset with a value set: the forks change, the custom parameters do not", () => {
    const { calls } = forkSection();
    fireEvent.click(screen.getByRole("button", { name: /Edit dataset/ }));
    fireEvent.change(screen.getByLabelText("Var_Scale"), { target: { value: "95040" } });
    expect(calls.at(-1)).toEqual([
      null,
      [{ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "95040" } }],
    ]);
    // the field says it changed, the heading counts it, and the card has a Reset
    expect(card("MT_Precip.Primary").getAttribute("data-changed")).toBe("true");
    expect(changes()).toBe(1);
  });

  it("resets a copied field: the copy goes", () => {
    const fork = { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "2" } };
    const { calls } = forkSection({ forks: [fork] });
    fireEvent.click(within(card("MT_Precip.Primary")).getByRole("button", { name: "Reset Primary dataset" }));
    expect(calls.at(-1)).toEqual([null, null]);
    expect(card("MT_Precip.Primary").getAttribute("data-changed")).toBeNull();
    expect(changes()).toBe(0);
  });

  it("counts a field once when it has both a value and a copy, and says a group holds the change", () => {
    forkSection({
      initial: { "MT_Precip.Scale": "1.2" },
      forks: [{ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Units: "mm/day" } }],
    });
    // the climate step counts the scale and the copy; the land step has none
    expect(screen.getAllByRole("button", { name: "Reset all" })).toHaveLength(1);
    expect(changes()).toBe(2);
  });

  describe("a module being switched on", () => {
    const reach = () => {
      fireEvent.click(within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    };
    const choose = (label: string, value: string) => pick(document.body, label, value);

    it("chooses a dataset WBM reads without a copy, and a repaired one with a copy that sets nothing", () => {
      const { calls } = forkSection();
      reach();
      choose("Glacier area fraction", AREA);
      expect(calls.at(-1)).toEqual([{ "Glaciers.glArea": AREA }, undefined]);
      choose("Glacier area fraction", FORK_REPAIRED_INIT);
      expect(calls.at(-1)).toEqual([
        { "Glaciers.glArea": FORK_REPAIRED_INIT },
        [{ path: "Glaciers.glArea", original: FORK_REPAIRED_INIT, set: {} }],
      ]);
      // the repaired dataset is offered as a choice, not disabled, and the card says what the copy repairs
      const repaired = radios(document.body, "Glacier area fraction").find((r) => r.value === FORK_REPAIRED_INIT)!;
      expect(repaired.disabled).toBe(false);
      expect(screen.getByRole("group", { name: "Edit dataset irrEfficiency.init" }).textContent).toContain(
        "differs from its file name"
      );
      // choosing another dataset takes the copy away with the repaired one
      choose("Glacier area fraction", AREA);
      expect(calls.at(-1)).toEqual([{ "Glaciers.glArea": AREA }, null]);
    });

    it("resets the module: what was chosen and its copies are gone", () => {
      const { calls } = forkSection();
      reach();
      choose("Glacier melt discharge", MELT);
      choose("Glacier area fraction", FORK_REPAIRED_INIT);
      fireEvent.click(within(card("Glaciers")).getByRole("switch", { name: "Runoff from Glaciated Areas" }));
      expect(calls.at(-1)).toEqual([null, null]);
      expect(changes()).toBe(0);
    });
  });

  it("shows a message of the backend at the field of a copy, with the panel open", () => {
    forkSection({
      forks: [{ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "x" } }],
      errors: { "MT_Precip.Primary": "Var_Scale must be a number like 1.1 or 2e-3." },
    });
    expect(within(card("MT_Precip.Primary")).getByText("Var_Scale must be a number like 1.1 or 2e-3.", { selector: "p.text-destructive" })).toBeTruthy();
  });

  it("lists a copy the tree has no field for, and removes it", () => {
    const calls: [CustomParams | null, DatasetFork[] | null | undefined][] = [];
    render(
      <UnplacedParameters
        state={{ status: "unavailable" }}
        custom={null}
        forks={[{ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "2" } }]}
        onChange={(next, forks) => calls.push([next, forks])}
      />
    );
    expect(screen.getByText("MT_Precip.Primary: copy of merra2_prectotcorr_d.init, Var_Scale 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove MT_Precip.Primary" }));
    expect(calls.at(-1)).toEqual([null, null]);
  });
});

describe("a step of the wizard: a module the snapshot has on, given another dataset", () => {
  const ON: ModelParametersState = { status: "ready", tree: fakeOnModuleDatasetTree() };
  const card = (path: string) => document.querySelector(`[data-param-path="${path}"]`) as HTMLElement;
  const reach = () => {
  };
  const showSettings = (path: string, name: string) =>
    fireEvent.click(within(card(path)).getByRole("button", { name: `Show settings of ${name}` }));

  it("draws the dataset select under the module with the snapshot's dataset selected and the others listed", () => {
    section({ state: ON });
    reach();
    expect(within(card("openWaterEvap")).getByText("On")).toBeTruthy();
    showSettings("openWaterEvap", "Evaporation from Open Water");
    expect(screen.queryByRole("combobox", { name: "Dataset" })).toBeNull();
    expect(chosen(document.body, "Dataset")).toBe(EVAP_OWN);
    expect(values(document.body, "Dataset")).toEqual([EVAP_OWN, EVAP_ALT]);
    expect(screen.getByText("MERRA-2 open-water evaporation")).toBeTruthy();
    // the switch is as it was: on, and it switches the module off
    expect((within(card("openWaterEvap")).getByRole("switch") as HTMLInputElement).checked).toBe(true);
  });

  it("writes the new path on the module's key, counts one change, and says which input it adds", () => {
    const { onChange } = section({ state: ON });
    reach();
    showSettings("openWaterEvap", "Evaporation from Open Water");
    pick(document.body, "Dataset", EVAP_ALT);
    expect(last(onChange)).toEqual({ openWaterEvap: EVAP_ALT });
    expect(within(card("openWaterEvap")).getByText("1 setting · 1 changed")).toBeTruthy();
    expect(within(card("openWaterEvap")).getAllByText("Changed").length).toBeGreaterThan(0);
    expect(within(card("openWaterEvap")).getByText("adds Evaporation F (Climate) to this run's model inputs")).toBeTruthy();
    expect(within(card("openWaterEvap")).getByText("Snapshot: MERRA-2 open-water evaporation")).toBeTruthy();
    // still On, and the module is not marked as switched on
    expect(within(card("openWaterEvap")).getByText("On")).toBeTruthy();
  });

  it("goes back to the snapshot's dataset with Reset, and choosing the snapshot's own is no change", () => {
    const { onChange } = section({ state: ON, initial: { openWaterEvap: EVAP_ALT } });
    reach();
    fireEvent.click(screen.getByRole("button", { name: "Reset Dataset" }));
    expect(last(onChange)).toBeNull();
    pick(document.body, "Dataset", EVAP_ALT);
    pick(document.body, "Dataset", EVAP_OWN);
    expect(last(onChange)).toBeNull();
  });

  it("still switches the module off with an empty value, over a dataset the draft chose", () => {
    const { onChange } = section({ state: ON, initial: { openWaterEvap: EVAP_ALT } });
    reach();
    fireEvent.click(within(card("openWaterEvap")).getByRole("switch", { name: "Evaporation from Open Water" }));
    expect(last(onChange)).toEqual({ openWaterEvap: "" });
    expect(within(card("openWaterEvap")).getByText("Switched off")).toBeTruthy();
    expect(screen.queryByLabelText("Dataset")).toBeNull();
  });

  it("lists the snapshot's own dataset when the repository does not offer it, labelled as the snapshot's", () => {
    const tree = fakeOnModuleDatasetTree();
    const group = tree.groups[0];
    if (group.kind !== "group") throw new Error("the fixture starts with a group");
    const evap = group.children.find((n) => n.kind === "module" && n.path === "openWaterEvap");
    if (evap?.kind !== "module") throw new Error("the fixture has openWaterEvap");
    const own = "/wbm/data/evap/freeWaterEvap/merra_evwater_d.init";
    evap.current = own;
    evap.candidates = (evap.candidates ?? []).map((c) => ({ ...c, current: false }));
    section({ state: { status: "ready", tree } });
    reach();
    showSettings("openWaterEvap", "Evaporation from Open Water");
    // the snapshot's own is not a card: it is said as selected, with its file
    expect(chosen(document.body, "Dataset")).toBe("");
    expect(screen.getByText(/The snapshot's own:/).textContent).toContain("merra_evwater_d.init");
  });

  it("takes a constant for a module that takes one, and has no select for a module that holds a block", () => {
    const { onChange } = section({ state: ON });
    reach();
    showSettings("Impervious", "Impervious Surface Runoff");
    const box = within(choiceGroup(document.body, "Dataset")).getByLabelText("Dataset, a constant") as HTMLInputElement;
    expect(box.value).toBe("0.25");
    fireEvent.change(box, { target: { value: "0.4" } });
    expect(last(onChange)).toEqual({ Impervious: "0.4" });
    // Reservoirs: a switch and nothing else to open
    expect(within(card("Reservoirs")).queryByRole("button", { name: /Show settings/ })).toBeNull();
    expect(within(card("Reservoirs")).getByRole("switch")).toBeTruthy();
  });
});

describe("a step of the wizard: what does not apply, and the init keys", () => {
  it("does not lay out a field whose condition fails for the draft, and lays it out once it holds", () => {
    // HBV's factor applies only with the HBV infiltration method
    section();
    expect(screen.queryByLabelText("HBV direct infiltration recharge factor")).toBeNull();
    cleanup();
    section({ initial: { "wbmParam.Infiltration": "HBV" }, advanced: true });
    expect(screen.getByLabelText("HBV direct infiltration recharge factor")).toBeTruthy();
  });

  it("shows the init keys and the tree's expressions only with Show advanced on", () => {
    section({ initial: { "wbmParam.Infiltration": "HBV" } });
    expect(screen.queryByText("wbmParam.alpha")).toBeNull();
    expect(screen.queryByText(/^Applies when/)).toBeNull();
    cleanup();
    section({ initial: { "wbmParam.Infiltration": "HBV" }, advanced: true });
    expect(screen.getByText("wbmParam.alpha")).toBeTruthy();
    expect(screen.getByText("Applies when infiltration == HBV")).toBeTruthy();
  });
});
