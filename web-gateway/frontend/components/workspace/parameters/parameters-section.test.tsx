import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { requestDrawerKey } from "@/components/workspace/parameters/all-parameters-drawer";
import { ParametersSection } from "@/components/workspace/parameters/parameters-section";
import type { JobParameters } from "@/lib/jobs/types";
import { fakeModelParameters, fakeParamField } from "@/lib/workspace/fixtures";
import { allModules, type ModelParameters, type ParamField } from "@/lib/workspace/model-parameters";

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

/** The fixtures' tree with a coefficient inside the glaciers (a process), a river group with a method, a coefficient that
 *  needs the AASH method, a plain parameter and an advanced one. */
function tree(): ModelParameters {
  const base = fakeModelParameters();
  allModules(base.groups)[0].children.push(
    fakeParamField("Glaciers.melt_factor", {
      key: "melt_factor",
      label: "Melt factor",
      editable: true,
      current: "2",
      calibration: [1, 5],
      calibration_source: "Grogan et al. 2022, Table 1",
    }),
  );
  const method: ParamField = fakeParamField("Routing.velocity_method", {
    key: "velocity_method",
    label: "Velocity method",
    type: "enum",
    current: "Constant",
    options: [
      { value: "Constant", label: "Constant" },
      { value: "AASH", label: "AASH" },
    ],
  });
  const gated: ParamField = fakeParamField("Routing.aas_b", {
    key: "aas_b",
    label: "At-a-site width exponent",
    current: "0.1",
    default: 0.1,
    calibration: [0, 0.25],
    calibration_source: "Grogan et al. 2022, Table 1",
    show_if: "velocity_method == AASH",
  });
  const sinuosity: ParamField = fakeParamField("Routing.SinuosityFlag", {
    key: "sinuosity_flag",
    label: "Channel sinuosity",
    type: "bool01",
    tier: "advanced",
    current: "0",
  });
  const gwOnly: ParamField = fakeParamField("Routing.GwOnly", {
    key: "gw_only",
    label: "Groundwater only",
    show_if: "velocity_method == AASH",
    current: "1",
  });
  const fixed: ParamField = fakeParamField("Routing.FixedWidth", {
    key: "fixed_width",
    label: "Fixed channel width",
    editable: false,
    current: "12",
  });
  const unset: ParamField = fakeParamField("Routing.MaxIter", {
    key: "max_iter",
    label: "Iteration limit",
    current: null,
    default: 10,
  });
  base.groups.push({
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
        children: [method, gated, sinuosity, gwOnly, fixed, unset],
      },
    ],
  });
  return base;
}

function section(
  parameters: Partial<JobParameters> = {},
  props: Partial<React.ComponentProps<typeof ParametersSection>> = {},
) {
  const changes: JobParameters[] = [];
  function Harness() {
    const [current, setCurrent] = useState<JobParameters>({
      ...PARAMETERS,
      ...parameters,
    });
    return (
      <ParametersSection
        state={{ status: "ready", tree: tree() }}
        datasetId="snap-1"
        parameters={current}
        opened={new Set()}
        onParametersChange={(next) => {
          changes.push(next);
          setCurrent(next);
        }}
        {...props}
      />
    );
  }
  render(<Harness />);
  return { changes, last: () => changes[changes.length - 1] };
}
const rows = () => within(screen.getByRole("list", { name: "Calibration coefficients" })).queryAllByRole("listitem");
const rowOf = (title: string) => rows().find((li) => li.textContent?.includes(title))!;

describe("the Model parameters section: the coefficients", () => {
  it("is headed Model parameters, and lists the coefficients that apply, each with its value, its key and its usual range", () => {
    section();
    expect(screen.getByRole("heading", { level: 2, name: "Model parameters" }).id).toBe(
      "draft-section-parameters-heading",
    );
    expect(rows().map((li) => li.getAttribute("data-setting-row"))).toEqual([
      "parameter:wbmParam.alpha",
      "parameter:Glaciers.melt_factor",
    ]);
    const alpha = rowOf("Soil moisture");
    expect(within(alpha).getByText("wbmParam.alpha")).toBeTruthy();
    expect(within(alpha).getByRole("img").getAttribute("aria-label")).toBe("5 on the suggested range 1 to 20");
    expect(
      within(alpha).getByRole("button", {
        name: "Edit Soil moisture drying coefficient",
      }),
    ).toBeTruthy();
  });

  it("says in words when a coefficient lies outside its suggested range, which the slider cannot show", () => {
    section({ custom_params: { "wbmParam.alpha": "1000" } });
    expect(within(rowOf("Soil moisture")).getByText("Outside the suggested range, 1 to 20.")).toBeTruthy();
    expect(within(rowOf("Glaciers")).queryByText(/Outside the suggested range/)).toBeNull();
  });

  it("says how many of the coefficients apply, and what the ones that do not need", () => {
    section();
    expect(screen.getByText("Calibration coefficients that apply to this setup").parentElement?.textContent).toContain(
      "2 of 3",
    );
    expect(screen.queryByText(/Grogan/)).toBeNull();
    const waiting = document.querySelector('[data-param-path="Routing.aas_b"]') as HTMLElement;
    expect(waiting.textContent).toBe("At-a-site width exponent: Used when velocity method is AASH");
    expect(
      within(screen.getByRole("list", { name: "Calibration coefficients" })).queryByText("At-a-site width exponent"),
    ).toBeNull();
  });

  it("makes a coefficient a row once what it needs is on", () => {
    section({ custom_params: { "Routing.velocity_method": "AASH" } });
    expect(rows().map((li) => li.getAttribute("data-setting-row"))).toContain("parameter:Routing.aas_b");
  });

  it("leaves out a coefficient of a process that is off, and brings it back with the process", () => {
    section({ custom_params: { Glaciers: "" } });
    expect(rows().map((li) => li.getAttribute("data-setting-row"))).toEqual(["parameter:wbmParam.alpha"]);
    expect(document.querySelector('[data-param-path="Glaciers.melt_factor"]')?.textContent).toContain(
      "Needs Runoff from Glaciated Areas",
    );
  });

  it("stages a value in the drawer of its Edit, writes it on Apply, and marks it as changed from the snapshot", () => {
    const { last, changes } = section();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Edit Soil moisture drying coefficient",
      }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Soil moisture drying coefficient",
    });
    expect(within(dialog).getByText("Model parameters")).toBeTruthy();
    expect(
      (
        within(dialog).getByRole("button", {
          name: /^(Apply|Use this (dataset|file|region))$/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.change(within(dialog).getByRole("spinbutton"), {
      target: { value: "7" },
    });
    expect(changes).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
    expect(last().custom_params).toEqual({ "wbmParam.alpha": "7" });
    expect(last()).not.toHaveProperty("forks");
    expect(within(rowOf("Soil moisture")).getByText("was 5")).toBeTruthy();
    expect(within(rowOf("Soil moisture")).getByText("7")).toBeTruthy();
  });

  it("shows WBM's default and the snapshot's value as was for a key the draft removes from the init", () => {
    section({ custom_params: { "wbmParam.alpha": "" } });
    const alpha = rowOf("Soil moisture");
    expect(within(alpha).getByText("was 5")).toBeTruthy();
    // the card reads WBM's default (5 here), not an empty value
    expect(within(alpha).getByText("5")).toBeTruthy();
  });

  it("discards what was staged on Cancel, and gives focus back to the row's button", async () => {
    const { changes } = section();
    const button = screen.getByRole("button", {
      name: "Edit Soil moisture drying coefficient",
    });
    fireEvent.click(button);
    fireEvent.change(screen.getByRole("spinbutton"), {
      target: { value: "7" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(changes).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("shows what the server said about a coefficient, in its row, and is off while a submit is under way", () => {
    section({}, { errors: { "wbmParam.alpha": "Enter a number." }, disabled: true });
    expect(within(rowOf("Soil moisture")).getByText("Enter a number.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit Soil moisture drying coefficient" }).matches(":disabled")).toBe(
      true,
    );
    expect(screen.getByRole("button", { name: /^More parameters/ }).matches(":disabled")).toBe(true);
  });

  it("says nothing was suggested that the tree does not carry: no range, no note", () => {
    const plain = fakeModelParameters();
    const alpha = (
      plain.groups.find((g) => g.key === "land") as {
        children: { children?: ParamField[] }[];
      }
    ).children[0].children?.[0];
    if (alpha) {
      alpha.calibration = null;
      alpha.calibration_source = null;
    }
    render(
      <ParametersSection
        state={{ status: "ready", tree: plain }}
        datasetId="s"
        parameters={PARAMETERS}
        opened={new Set()}
        onParametersChange={() => {}}
      />,
    );
    expect(screen.queryByText(/Usual ranges|Grogan/)).toBeNull();
  });

  it("shows what it cannot read, in a line", () => {
    render(
      <ParametersSection
        state={{ status: "loading" }}
        datasetId="s"
        parameters={PARAMETERS}
        opened={new Set()}
        onParametersChange={() => {}}
      />,
    );
    expect(screen.getByText("Loading the parameters…")).toBeTruthy();
    cleanup();
    render(
      <ParametersSection
        state={{ status: "error", message: "No tree." }}
        datasetId="s"
        parameters={PARAMETERS}
        opened={new Set()}
        onParametersChange={() => {}}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("No tree.");
  });
});

describe("the Model parameters section: the default chip", () => {
  it("marks a coefficient the init does not set as WBM's default, and not one it sets", () => {
    const unset = tree();
    const alpha = allModules(unset.groups)
      .flatMap((m) => m.children)
      .find((c) => c.kind === "field" && c.path === "Glaciers.melt_factor") as ParamField;
    alpha.current = null;
    alpha.default = 3;
    section({}, { state: { status: "ready", tree: unset } });
    expect(within(rowOf("Melt factor")).getByLabelText("WBM default").textContent).toBe("default");
    expect(within(rowOf("Soil moisture")).queryByLabelText("WBM default")).toBeNull();
  });

  it("does not call a value a code-basis draft sets WBM's default", () => {
    const unset = tree();
    const alpha = allModules(unset.groups)
      .flatMap((m) => m.children)
      .find((c) => c.kind === "field" && c.path === "Glaciers.melt_factor") as ParamField;
    alpha.current = null;
    section({ custom_params: { "Glaciers.melt_factor": "4" } }, { datasetId: "code:wbm:26.10.0", state: { status: "ready", tree: unset } });
    expect(within(rowOf("Melt factor")).getByText("4")).toBeTruthy();
    expect(within(rowOf("Melt factor")).queryByLabelText("WBM default")).toBeNull();
  });
});

describe("the Model parameters section: More parameters", () => {
  const open = () => fireEvent.click(screen.getByRole("button", { name: /^More parameters/ }));
  const drawer = () => screen.getByRole("dialog", { name: "More parameters" });
  const rowIn = (path: string) => drawer().querySelector(`[data-param-path="${path}"]`) as HTMLElement;
  const applyButton = () => within(drawer()).getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ });

  it("has no count on its button, and lists every key at once with its control, without a search", () => {
    section();
    expect(screen.getByRole("button", { name: /^More parameters/ }).textContent).toBe("More parameters");
    open();
    expect(within(drawer()).getByText(/^5 settings that have no row of their own\. Each runs with WBM's default/)).toBeTruthy();
    expect(within(drawer()).queryByRole("searchbox")).toBeNull();
    expect(within(drawer()).queryByText("Running with WBM's default")).toBeNull();
    expect(within(drawer()).queryByText("Values for this run")).toBeNull();
    expect(within(drawer()).getByRole("heading", { name: "River routing" })).toBeTruthy();
    expect(within(drawer()).getByLabelText("Velocity method")).toBeTruthy();
    expect((within(drawer()).getByLabelText("Channel sinuosity") as HTMLInputElement).getAttribute("role")).toBe("switch");
    // a key the init does not set shows WBM's default in its control
    expect((within(rowIn("Routing.MaxIter")).getByRole("spinbutton") as HTMLInputElement).value).toBe("10");
    // the keys of a process and the coefficients are not here
    expect(within(drawer()).queryByLabelText("Melt factor")).toBeNull();
    expect(within(drawer()).queryByLabelText("Soil moisture drying coefficient")).toBeNull();
    expect(drawer().textContent).toContain("Changing a value writes it into the init. Reset puts WBM's default back.");
  });

  it("shows a key that does not apply with its reason and no control, and a read-only one as Read-only", () => {
    section();
    open();
    const dimmed = rowIn("Routing.GwOnly");
    expect(dimmed.hasAttribute("data-inapplicable")).toBe(true);
    expect(dimmed.textContent).toContain("Used when velocity method is AASH");
    expect(within(dimmed).queryByRole("spinbutton")).toBeNull();
    expect(within(dimmed).queryByRole("switch")).toBeNull();
    const locked = rowIn("Routing.FixedWidth");
    expect(within(locked).getByText("Read-only")).toBeTruthy();
    expect(within(locked).queryByRole("spinbutton")).toBeNull();
  });

  it("stages a change, shows Reset for it only, and writes it on Apply", () => {
    const { last, changes } = section();
    open();
    expect(within(drawer()).queryByRole("button", { name: /^Reset/ })).toBeNull();
    expect(applyButton().hasAttribute("disabled")).toBe(true);
    fireEvent.change(within(rowIn("Routing.MaxIter")).getByRole("spinbutton"), { target: { value: "20" } });
    expect(changes).toEqual([]);
    expect(within(drawer()).getAllByRole("button", { name: /^Reset/ }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Reset Iteration limit",
    ]);
    fireEvent.click(applyButton());
    expect(last().custom_params).toEqual({ "Routing.MaxIter": "20" });
    expect(last()).not.toHaveProperty("forks");
  });

  it("removes the key when Reset is clicked, so Apply has nothing to write", () => {
    const { changes } = section();
    open();
    fireEvent.click(within(drawer()).getByLabelText("Channel sinuosity"));
    fireEvent.click(within(rowIn("Routing.SinuosityFlag")).getByRole("button", { name: "Reset Channel sinuosity" }));
    expect(within(drawer()).queryByRole("button", { name: /^Reset/ })).toBeNull();
    expect(applyButton().hasAttribute("disabled")).toBe(true);
    expect(changes).toEqual([]);
  });

  it("shows Reset for a key the draft already changed, and takes it back on Apply", () => {
    const { last } = section({ custom_params: { "Routing.MaxIter": "20" } });
    open();
    fireEvent.click(within(drawer()).getByRole("button", { name: "Reset Iteration limit" }));
    fireEvent.click(applyButton());
    expect(last().custom_params).toBeNull();
  });

  it("scrolls to and focuses the key the page's search asked for", async () => {
    requestDrawerKey("Routing.MaxIter");
    section();
    open();
    await waitFor(() => expect(document.activeElement).toBe(within(rowIn("Routing.MaxIter")).getByRole("spinbutton")));
  });

  it("shows what the server said about a key, in its row", () => {
    section({}, { errors: { "Routing.MaxIter": "Enter a whole number." } });
    open();
    expect(within(rowIn("Routing.MaxIter")).getByText("Enter a whole number.")).toBeTruthy();
  });

  it("stages a choice, writes it on Apply, and leaves the forks alone", () => {
    const { last, changes } = section();
    open();
    fireEvent.change(within(drawer()).getByLabelText("Velocity method"), { target: { value: "AASH" } });
    expect(changes).toEqual([]);
    fireEvent.click(applyButton());
    expect(last().custom_params).toEqual({ "Routing.velocity_method": "AASH" });
    expect(last()).not.toHaveProperty("forks");
    // the coefficient that needed it is a row now
    expect(rows().map((li) => li.getAttribute("data-setting-row"))).toContain("parameter:Routing.aas_b");
  });

  it("changes nothing on Cancel, and gives focus back to its button", async () => {
    const { changes } = section();
    const button = screen.getByRole("button", { name: /^More parameters/ });
    open();
    fireEvent.change(within(drawer()).getByLabelText("Velocity method"), { target: { value: "AASH" } });
    fireEvent.click(within(drawer()).getByRole("button", { name: "Cancel" }));
    expect(changes).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});

describe("the Model parameters section: More parameters set for this run", () => {
  /** The tree with no key of the drawer set by the init. */
  const bare = (): ModelParameters => {
    const t = tree();
    const routing = (t.groups.find((g) => g.key === "rivers_groundwater") as { children: { children: ParamField[] }[] })
      .children[0].children;
    for (const f of routing) f.current = null;
    return t;
  };
  const summary = () => screen.queryByRole("list", { name: "More parameters set for this run" });

  it("shows nothing when no key is set", () => {
    section({}, { state: { status: "ready", tree: bare() } });
    expect(summary()).toBeNull();
    expect(screen.queryByText(/More parameters set for this run/)).toBeNull();
    expect(screen.getByRole("button", { name: /^More parameters/ })).toBeTruthy();
  });

  it("lists a key the draft changed with its value and a changed chip, and a removed one as WBM's default", () => {
    section({ custom_params: { "Routing.MaxIter": "20", "Routing.SinuosityFlag": "" } }, { state: { status: "ready", tree: bare() } });
    expect(screen.getByText(/More parameters set for this run/).textContent).toContain("· 2");
    const item = summary()!.querySelector('[data-summary-path="Routing.MaxIter"]') as HTMLElement;
    expect(item.textContent).toContain("Iteration limit");
    expect(item.textContent).toContain("20");
    expect(within(item).getByText("changed")).toBeTruthy();
    const removed = summary()!.querySelector('[data-summary-path="Routing.SinuosityFlag"]') as HTMLElement;
    expect(removed.textContent).toContain("Channel sinuosity");
  });

  it("lists a key the init sets, unchanged, without the chip, and a set key that does not apply muted with its reason", () => {
    const t = bare();
    const routing = (t.groups.find((g) => g.key === "rivers_groundwater") as { children: { children: ParamField[] }[] })
      .children[0].children;
    routing.find((f) => f.path === "Routing.MaxIter")!.current = "8";
    routing.find((f) => f.path === "Routing.GwOnly")!.current = "1";
    section({}, { state: { status: "ready", tree: t } });
    const iter = summary()!.querySelector('[data-summary-path="Routing.MaxIter"]') as HTMLElement;
    expect(iter.textContent).toContain("8");
    expect(within(iter).queryByText("changed")).toBeNull();
    expect(summary()!.querySelector('[data-summary-path="Routing.GwOnly"]')!.textContent).toContain(
      "Used when velocity method is AASH",
    );
  });

  it("opens the drawer on the key's control when its item is clicked", async () => {
    section({ custom_params: { "Routing.MaxIter": "20" } }, { state: { status: "ready", tree: bare() } });
    fireEvent.click(within(summary()!).getByRole("button", { name: "Edit Iteration limit" }));
    const drawer = screen.getByRole("dialog", { name: "More parameters" });
    const row = drawer.querySelector('[data-param-path="Routing.MaxIter"]') as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(within(row).getByRole("spinbutton")));
  });

  it("shows Off/On beside a switch, flipping with the value", () => {
    section({}, { state: { status: "ready", tree: bare() } });
    fireEvent.click(screen.getByRole("button", { name: /^More parameters/ }));
    const drawer = screen.getByRole("dialog", { name: "More parameters" });
    const row = drawer.querySelector('[data-param-path="Routing.SinuosityFlag"]') as HTMLElement;
    expect(within(row).getByText("Off")).toBeTruthy();
    fireEvent.click(within(row).getByRole("switch"));
    expect(within(row).getByText("On")).toBeTruthy();
    expect(within(row).queryByText("Off")).toBeNull();
  });
});
