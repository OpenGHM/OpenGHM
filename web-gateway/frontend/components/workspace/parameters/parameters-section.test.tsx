import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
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
    fakeParamField("Glaciers.melt_factor", { key: "melt_factor", label: "Melt factor", editable: true, current: "2", calibration: [1, 5], calibration_source: "Grogan et al. 2022, Table 1" })
  );
  const method: ParamField = fakeParamField("Routing.velocity_method", {
    key: "velocity_method", label: "Velocity method", type: "enum", current: "Constant",
    options: [{ value: "Constant", label: "Constant" }, { value: "AASH", label: "AASH" }],
  });
  const gated: ParamField = fakeParamField("Routing.aas_b", {
    key: "aas_b", label: "At-a-site width exponent", current: "0.1", default: 0.1, calibration: [0, 0.25],
    calibration_source: "Grogan et al. 2022, Table 1", show_if: "velocity_method == AASH",
  });
  const sinuosity: ParamField = fakeParamField("Routing.SinuosityFlag", {
    key: "sinuosity_flag", label: "Channel sinuosity", type: "bool01", tier: "advanced", current: "0",
  });
  const gwOnly: ParamField = fakeParamField("Routing.GwOnly", {
    key: "gw_only", label: "Groundwater only", show_if: "velocity_method == AASH", current: "1",
  });
  base.groups.push({
    kind: "group",
    key: "rivers_groundwater",
    label: "Rivers, lakes and groundwater",
    doc: null,
    tier: "basic",
    children: [
      { kind: "group", key: "routing", label: "River routing", doc: null, tier: "basic", children: [method, gated, sinuosity, gwOnly] },
    ],
  });
  return base;
}

function section(parameters: Partial<JobParameters> = {}, props: Partial<React.ComponentProps<typeof ParametersSection>> = {}) {
  const changes: JobParameters[] = [];
  function Harness() {
    const [current, setCurrent] = useState<JobParameters>({ ...PARAMETERS, ...parameters });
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
    expect(screen.getByRole("heading", { level: 2, name: "Model parameters" }).id).toBe("draft-section-parameters-heading");
    expect(rows().map((li) => li.getAttribute("data-setting-row"))).toEqual(["parameter:wbmParam.alpha", "parameter:Glaciers.melt_factor"]);
    const alpha = rowOf("Soil moisture");
    expect(within(alpha).getByText("wbmParam.alpha")).toBeTruthy();
    expect(alpha.textContent).toContain("usually 1–20");
    expect(within(alpha).getByRole("button", { name: "Edit Soil moisture drying coefficient" })).toBeTruthy();
  });

  it("says how many of the coefficients apply, and what the ones that do not need", () => {
    section();
    expect(screen.getByText("Calibration coefficients that apply to this setup").parentElement?.textContent).toContain("2 of 3");
    expect(screen.getByText(/Usual ranges are from Grogan et al\. 2022, Table 1\. Of its 3 coefficients, 2 apply here\./)).toBeTruthy();
    const waiting = document.querySelector('[data-param-path="Routing.aas_b"]') as HTMLElement;
    expect(waiting.textContent).toBe("At-a-site width exponent: Used when velocity method is AASH");
    expect(within(screen.getByRole("list", { name: "Calibration coefficients" })).queryByText("At-a-site width exponent")).toBeNull();
  });

  it("makes a coefficient a row once what it needs is on", () => {
    section({ custom_params: { "Routing.velocity_method": "AASH" } });
    expect(rows().map((li) => li.getAttribute("data-setting-row"))).toContain("parameter:Routing.aas_b");
  });

  it("leaves out a coefficient of a process that is off, and brings it back with the process", () => {
    section({ custom_params: { Glaciers: "" } });
    expect(rows().map((li) => li.getAttribute("data-setting-row"))).toEqual(["parameter:wbmParam.alpha"]);
    expect(document.querySelector('[data-param-path="Glaciers.melt_factor"]')?.textContent).toContain("Needs Runoff from Glaciated Areas");
  });

  it("stages a value in the drawer of its Edit, writes it on Apply, and marks it as changed from the snapshot", () => {
    const { last, changes } = section();
    fireEvent.click(screen.getByRole("button", { name: "Edit Soil moisture drying coefficient" }));
    const dialog = screen.getByRole("dialog", { name: "Soil moisture drying coefficient" });
    expect(within(dialog).getByText("Model parameters")).toBeTruthy();
    expect((within(dialog).getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole("spinbutton"), { target: { value: "7" } });
    expect(changes).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
    expect(last().custom_params).toEqual({ "wbmParam.alpha": "7" });
    expect(last()).not.toHaveProperty("forks");
    expect(within(rowOf("Soil moisture")).getByText("was 5")).toBeTruthy();
    expect(within(rowOf("Soil moisture")).getByText("7")).toBeTruthy();
  });

  it("discards what was staged on Cancel, and gives focus back to the row's button", async () => {
    const { changes } = section();
    const button = screen.getByRole("button", { name: "Edit Soil moisture drying coefficient" });
    fireEvent.click(button);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(changes).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("shows what the server said about a coefficient, in its row, and is off while a submit is under way", () => {
    section({}, { errors: { "wbmParam.alpha": "Enter a number." }, disabled: true });
    expect(within(rowOf("Soil moisture")).getByText("Enter a number.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit Soil moisture drying coefficient" }).matches(":disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /^All parameters/ }).matches(":disabled")).toBe(true);
  });

  it("says nothing was suggested that the tree does not carry: no range, no note", () => {
    const plain = fakeModelParameters();
    const alpha = (plain.groups.find((g) => g.key === "land") as { children: { children?: ParamField[] }[] }).children[0].children?.[0];
    if (alpha) {
      alpha.calibration = null;
      alpha.calibration_source = null;
    }
    render(
      <ParametersSection state={{ status: "ready", tree: plain }} datasetId="s" parameters={PARAMETERS} opened={new Set()} onParametersChange={() => {}} />
    );
    expect(screen.queryByText(/Usual ranges/)).toBeNull();
  });

  it("shows what it cannot read, in a line", () => {
    render(
      <ParametersSection state={{ status: "loading" }} datasetId="s" parameters={PARAMETERS} opened={new Set()} onParametersChange={() => {}} />
    );
    expect(screen.getByText("Loading the parameters…")).toBeTruthy();
    cleanup();
    render(
      <ParametersSection state={{ status: "error", message: "No tree." }} datasetId="s" parameters={PARAMETERS} opened={new Set()} onParametersChange={() => {}} />
    );
    expect(screen.getByRole("status").textContent).toBe("No tree.");
  });
});

describe("the Model parameters section: All parameters", () => {
  const open = () => fireEvent.click(screen.getByRole("button", { name: /^All parameters/ }));
  const drawer = () => screen.getByRole("dialog", { name: "All parameters" });

  it("says how many init keys it lists, and opens with every other parameter of the process groups", () => {
    section();
    expect(screen.getByRole("button", { name: /^All parameters/ }).textContent).toBe("All parameters · 3 init keys");
    open();
    expect(within(drawer()).getByText(/Every init key the gateway knows for WBM 22\.1\.1/)).toBeTruthy();
    expect(within(drawer()).getByLabelText("Velocity method")).toBeTruthy();
    expect(within(drawer()).getByRole("status").textContent).toContain("3 of 3 init keys shown");
    // the keys of a process and the coefficients are not here
    expect(within(drawer()).queryByLabelText("Melt factor")).toBeNull();
    expect(within(drawer()).queryByLabelText("Soil moisture drying coefficient")).toBeNull();
  });

  it("dims a key that does not apply, with what it needs, and Hide what does not apply takes it away", () => {
    section();
    open();
    const dimmed = drawer().querySelector('[data-param-path="Routing.GwOnly"]') as HTMLElement;
    expect(dimmed.hasAttribute("data-inapplicable")).toBe(true);
    expect(dimmed.textContent).toContain("Used when velocity method is AASH");
    expect(within(dimmed).queryByRole("spinbutton")).toBeNull();
    fireEvent.click(within(drawer()).getByRole("switch", { name: "Hide what does not apply" }));
    expect(drawer().querySelector('[data-param-path="Routing.GwOnly"]')).toBeNull();
  });

  it("searches by name or init key, and narrows to what changed and to what is not advanced", () => {
    section({ custom_params: { "Routing.SinuosityFlag": "1" } });
    open();
    fireEvent.change(within(drawer()).getByRole("searchbox", { name: "Search parameters" }), { target: { value: "routing.velocity" } });
    expect(within(drawer()).getByLabelText("Velocity method")).toBeTruthy();
    expect(within(drawer()).queryByText("Channel sinuosity")).toBeNull();
    fireEvent.click(within(drawer()).getByRole("button", { name: "Clear search" }));
    fireEvent.click(within(drawer()).getByRole("switch", { name: "Changed only" }));
    expect(Array.from(drawer().querySelectorAll("[data-param-path]")).map((e) => e.getAttribute("data-param-path"))).toEqual([
      "Routing.SinuosityFlag",
    ]);
    fireEvent.click(within(drawer()).getByRole("switch", { name: "Changed only" }));
    fireEvent.click(within(drawer()).getByRole("switch", { name: "Show advanced" }));
    // an advanced key that holds a change stays
    expect(within(drawer()).getByText("Channel sinuosity")).toBeTruthy();
  });

  it("hides the advanced keys without Show advanced, unless they hold a change", () => {
    section();
    open();
    expect(within(drawer()).getByText("Channel sinuosity")).toBeTruthy();
    fireEvent.click(within(drawer()).getByRole("switch", { name: "Show advanced" }));
    expect(within(drawer()).queryByText("Channel sinuosity")).toBeNull();
  });

  it("stages a change, writes it on Apply, and leaves the forks alone", () => {
    const { last, changes } = section();
    open();
    fireEvent.change(within(drawer()).getByLabelText("Velocity method"), { target: { value: "AASH" } });
    expect(changes).toEqual([]);
    fireEvent.click(within(drawer()).getByRole("button", { name: "Apply" }));
    expect(last().custom_params).toEqual({ "Routing.velocity_method": "AASH" });
    expect(last()).not.toHaveProperty("forks");
    // the coefficient that needed it is a row now
    expect(rows().map((li) => li.getAttribute("data-setting-row"))).toContain("parameter:Routing.aas_b");
    expect(screen.getByRole("button", { name: /^All parameters/ }).textContent).toBe("All parameters · 3 init keys");
  });

  it("changes nothing on Cancel, and gives focus back to its button", async () => {
    const { changes } = section();
    const button = screen.getByRole("button", { name: /^All parameters/ });
    open();
    fireEvent.change(within(drawer()).getByLabelText("Velocity method"), { target: { value: "AASH" } });
    fireEvent.click(within(drawer()).getByRole("button", { name: "Cancel" }));
    expect(changes).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});
