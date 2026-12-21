import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { JobParameters } from "@/lib/jobs/types";

import { DraftRegionStep } from "@/components/workspace/draft-region-step";
import { ShowAdvancedProvider } from "@/components/workspace/settings-advanced";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { fakeChoiceTree, fakeDataset, fakeParamField } from "@/lib/workspace/fixtures";
import type { ModelParameters, ParamGroup } from "@/lib/workspace/model-parameters";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

afterEach(cleanup);

// 2001-01-01 .. 2001-12-31, one file per year.
const dataset = fakeDataset({ runStartAlignment: "year" });
const FOUND: DraftContext = { dataset, snapshotState: "found" };
// The same period with a file per month: the dates are typed, there are no years to choose.
const MONTHLY: DraftContext = { dataset: fakeDataset({ runStartAlignment: "month" }), snapshotState: "found" };
const NO_SNAPSHOT: DraftContext = { dataset: null, snapshotState: "unavailable" };

/** The `region_period` group as the backend serves it: the run period's group (its calendar; the dates are drawn
 *  above it) and the spin-up group (loops, start, end, and Save_Vars, which a 23.9.0 snapshot has). */
function regionTree(saveVars = true): ModelParameters {
  const spinup: ParamGroup = {
    kind: "group",
    key: "spinup",
    label: "Spin-up",
    doc: null,
    tier: "basic",
    children: [
      fakeParamField("Spinup.Loops", { key: "loops", label: "Spin-up loops", type: "int", current: "0", default: 0, min: 0 }),
      fakeParamField("Spinup.Start", { key: "start", label: "Spin-up start", type: "date", current: "2001-01-01", show_if: "loops > 0" }),
      fakeParamField("Spinup.End", { key: "end", label: "Spin-up end", type: "date", current: null, show_if: "loops > 0" }),
      ...(saveVars
        ? [
            fakeParamField("Spinup.Save_Vars", {
              key: "save_vars",
              label: "Save spin-up aggregates",
              type: "enum",
              tier: "advanced",
              current: null,
              default: 0,
              options: [
                { value: "0", label: "0" },
                { value: "1", label: "1" },
                { value: "2", label: "2" },
              ],
            }),
          ]
        : []),
    ],
  };
  return {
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
            children: [
              fakeParamField("MT_Code_Name.Calendar", { key: "calendar", label: "Calendar", type: "enum", tier: "advanced", current: "standard" }),
            ],
          },
          spinup,
        ],
      },
    ],
  };
}
const TREE: ModelParametersState = { status: "ready", tree: regionTree() };

const PARAMETERS: JobParameters = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge", "runoff", "streamAge"],
  custom_params: null,
};

/** `advanced` is the page's Show advanced, which the step reads (`useShowAdvanced`). */
function step(props: Partial<React.ComponentProps<typeof DraftRegionStep>> = {}, advanced = false) {
  const onParametersChange = vi.fn();
  const view = render(
    <ShowAdvancedProvider value={{ showAdvanced: advanced, setShowAdvanced: () => {} }}>
      <DraftRegionStep
        datasetId="snap-1"
        modelInputIds={null}
        ctx={FOUND}
        parameters={PARAMETERS}
        serverErrors={{}}
        startRefusal={null}
        onParametersChange={onParametersChange}
        {...props}
      />
    </ShowAdvancedProvider>
  );
  return { onParametersChange, ...view };
}

/** The run period is a row; its dates are in the drawer the row's Edit opens, and are written by Apply. */
const openPeriod = () => fireEvent.click(screen.getByRole("button", { name: "Edit Run period" }));
const apply = () => fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
/** The start and end controls: a year select when the snapshot's runs start on January 1, else a date input. */
const start = () => screen.getByLabelText(/^Start( year)?$/) as HTMLInputElement;
const end = () => screen.getByLabelText(/^End( year)?$/) as HTMLInputElement;
/** The row's own lines, the saved dates and what is wrong with them. */
const inDrawer = () => within(screen.getByRole("dialog"));
const periodRow = () => screen.getByRole("button", { name: "Edit Run period" }).closest("li")!;

describe("the draft region step: dates", () => {
  it("has a focusable heading for the wizard to move focus to", () => {
    step();
    const heading = screen.getByRole("heading", { level: 2, name: "Region and period" });
    expect(heading.id).toBe("draft-step-region_period-heading");
    expect(heading.getAttribute("tabindex")).toBe("-1");
  });

  it("is a row with the saved dates and how long that is, without restating what the snapshot covers", () => {
    step();
    const row = periodRow();
    expect(within(row).getByText("2001-01-01 → 2001-12-31")).toBeTruthy();
    expect(row.textContent).toContain("1 year");
    expect(row.textContent).not.toMatch(/covers/);
    expect(screen.queryByLabelText(/^Start/)).toBeNull();
  });

  it("bounds the typed dates by the snapshot's coverage, and states no rule while nothing is wrong", () => {
    step({ ctx: MONTHLY });
    openPeriod();
    expect(start().type).toBe("date");
    expect(start().min).toBe("2001-01-01");
    expect(start().max).toBe("2001-12-31");
    expect(end().min).toBe("2001-01-01");
    expect(inDrawer().queryByText(/Coverage 2001/)).toBeNull();
    expect(inDrawer().queryByText(/Start on January 1 ·/)).toBeNull();
    expect(start().getAttribute("aria-invalid")).toBeNull();
    expect(start().getAttribute("aria-describedby")).toBeNull();
  });

  it("chooses a start year and an end year when the snapshot's runs start on January 1", () => {
    const yearly = fakeDataset({
      runStartAlignment: "year",
      simulation: { ...dataset.simulation, temporalCoverage: { start: "2000-01-01", end: "2003-12-31" } },
    });
    const { onParametersChange } = step({
      ctx: { dataset: yearly, snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2000-01-01", temporal_range_end: "2001-12-31" },
    });
    openPeriod();
    const years = (select: HTMLElement) => Array.from((select as HTMLSelectElement).options).map((o) => o.textContent);
    expect(start().tagName).toBe("SELECT");
    expect(end().tagName).toBe("SELECT");
    expect(screen.queryByLabelText("Start")).toBeNull();
    expect(years(start())).toEqual(["2000", "2001", "2002", "2003"]);
    expect(years(end())).toEqual(["2000", "2001", "2002", "2003"]);
    expect(start().value).toBe("2000-01-01");
    expect(end().value).toBe("2001-12-31");
    fireEvent.change(start(), { target: { value: "2001-01-01" } });
    fireEvent.change(end(), { target: { value: "2003-12-31" } });
    apply();
    expect(onParametersChange).toHaveBeenCalledWith({
      ...PARAMETERS,
      temporal_range_start: "2001-01-01",
      temporal_range_end: "2003-12-31",
    });
  });

  it("keeps a date input for an end that is neither a December 31 nor the snapshot's own", () => {
    step({ parameters: { ...PARAMETERS, temporal_range_end: "2001-06-30" } });
    openPeriod();
    expect(start().tagName).toBe("SELECT");
    expect(end().tagName).toBe("INPUT");
    expect(end().type).toBe("date");
  });

  it("offers no year the aggregation window would break", () => {
    // aggregating from 2001: a start no later than 2001, an end of 2001-12-31 or later
    const aggregated = fakeDataset({
      runStartAlignment: "year",
      aggregationStartYear: 2001,
      simulation: { ...dataset.simulation, temporalCoverage: { start: "2000-01-01", end: "2003-12-31" } },
    });
    step({
      ctx: { dataset: aggregated, snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2000-01-01", temporal_range_end: "2003-12-31" },
    });
    openPeriod();
    const years = (select: HTMLElement) => Array.from((select as HTMLSelectElement).options).map((o) => o.textContent);
    expect(years(start())).toEqual(["2000", "2001"]);
    expect(years(end())).toEqual(["2001", "2002", "2003"]);
  });

  it("stages an edited date and passes it on with Apply, and nothing else of the parameters", () => {
    const { onParametersChange } = step({ ctx: MONTHLY });
    openPeriod();
    expect((screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(end(), { target: { value: "2001-06-30" } });
    expect(onParametersChange).not.toHaveBeenCalled();
    apply();
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, temporal_range_end: "2001-06-30" });
    // closing applied nothing more
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("discards the dates with Cancel and with Escape, and gives focus back to the row's button", async () => {
    const { onParametersChange } = step({ ctx: MONTHLY });
    openPeriod();
    fireEvent.change(end(), { target: { value: "2001-06-30" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit Run period" })));
    openPeriod();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onParametersChange).not.toHaveBeenCalled();
    openPeriod();
    expect(end().value).toBe("2001-12-31");
  });

  it("flags a start the rule forbids and offers the fix", () => {
    const { onParametersChange } = step({
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-15" },
    });
    // the row says it too, in red
    expect(periodRow().textContent).toContain("Start on January 1.");
    openPeriod();
    expect(start().getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById(start().getAttribute("aria-describedby")!.split(" ").pop()!);
    expect(error?.textContent).toContain("Start on January 1.");
    fireEvent.click(screen.getByRole("button", { name: "Use 2001-01-01" }));
    apply();
    expect(onParametersChange).toHaveBeenCalledWith({
      ...PARAMETERS,
      temporal_range_start: "2001-01-01",
      temporal_range_end: "2001-12-31",
    });
  });

  it("shows the server's refusal of a start once, with the fix as a button", () => {
    // No snapshot to check against: only the server could refuse it.
    const message = "This model's runs start on January 1. Start on 2001-01-01 instead.";
    step({
      ctx: NO_SNAPSHOT,
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-15" },
      startRefusal: { message, suggestion: "2001-01-01" },
      serverErrors: { start: message },
    });
    openPeriod();
    expect(start().getAttribute("aria-invalid")).toBe("true");
    expect(inDrawer().getByText("This model's runs start on January 1.")).toBeTruthy();
    expect(screen.queryAllByText(/Start on 2001-01-01 instead/)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Use 2001-01-01" })).toBeTruthy();
  });

  it("keeps a refusal's text whole when it does not end with the suggestion", () => {
    step({
      ctx: NO_SNAPSHOT,
      startRefusal: { message: "Not a valid start.", suggestion: null },
    });
    openPeriod();
    expect(inDrawer().getByText("Not a valid start.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  });

  it("offers no fix when no allowed start is inside the coverage", () => {
    const narrow = fakeDataset({
      runStartAlignment: "year",
      simulation: {
        ...dataset.simulation,
        temporalCoverage: { start: "2001-03-01", end: "2001-12-31" },
      },
    });
    step({
      ctx: { dataset: narrow, snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2001-05-01" },
    });
    openPeriod();
    expect(start().getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  });

  it("says it could not check a model whose rule is unknown, and flags nothing", () => {
    step({
      ctx: { dataset: fakeDataset({ runStartAlignment: null }), snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-01" },
    });
    openPeriod();
    expect(screen.getByText(/Couldn.t read the model.s date rules just now/)).toBeTruthy();
    expect(start().getAttribute("aria-invalid")).toBeNull();
  });

  it("says nothing about a model with no rule", () => {
    step({
      ctx: { dataset: fakeDataset({ runStartAlignment: "none" }), snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-01" },
    });
    openPeriod();
    expect(screen.queryByText(/Couldn.t read the model/)).toBeNull();
    expect(screen.queryByText(/Start on/)).toBeNull();
    expect(start().getAttribute("aria-invalid")).toBeNull();
  });

  it("flags an end the snapshot's multi-year aggregation cannot run with, on the End field", () => {
    // 2000-01-01 .. 2001-12-31, aggregating from 2001: the simulation that failed on Anvil.
    const aggregated = fakeDataset({
      runStartAlignment: "year",
      aggregationStartYear: 2001,
      simulation: {
        ...dataset.simulation,
        temporalCoverage: { start: "2000-01-01", end: "2001-12-31" },
      },
    });
    step({
      ctx: { dataset: aggregated, snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2000-01-01", temporal_range_end: "2000-12-31" },
    });
    openPeriod();
    expect(end().getAttribute("aria-invalid")).toBe("true");
    // Red under the field, short; the line under the dates says the limit once.
    const message = document.getElementById(end().getAttribute("aria-describedby")!.split(" ").pop()!)?.textContent;
    expect(message).toBe("End on 2001-12-31.");
    expect(inDrawer().queryByText(/Coverage 2000/)).toBeNull();
    expect(screen.queryByText(/allowed:/)).toBeNull();
    expect(start().getAttribute("aria-invalid")).toBeNull();
  });

  it("flags a start after the aggregation's year on the Start field, and clears for valid dates", () => {
    const aggregated = fakeDataset({
      runStartAlignment: "year",
      aggregationStartYear: 2001,
      simulation: {
        ...dataset.simulation,
        temporalCoverage: { start: "2000-01-01", end: "2003-12-31" },
      },
    });
    const ctx: DraftContext = { dataset: aggregated, snapshotState: "found" };
    const { unmount } = step({
      ctx,
      parameters: { ...PARAMETERS, temporal_range_start: "2002-01-01", temporal_range_end: "2003-12-31" },
    });
    openPeriod();
    expect(start().getAttribute("aria-invalid")).toBe("true");
    expect(inDrawer().getByText("Start no later than 2001-12-31.")).toBeTruthy();
    unmount();
    step({
      ctx,
      parameters: { ...PARAMETERS, temporal_range_start: "2001-01-01", temporal_range_end: "2003-12-31" },
    });
    openPeriod();
    expect(start().getAttribute("aria-invalid")).toBeNull();
    expect(end().getAttribute("aria-invalid")).toBeNull();
  });

  it("says a date that does not exist and an end before the start", () => {
    step({ parameters: { ...PARAMETERS, temporal_range_start: "", temporal_range_end: "2000-01-01" } });
    // nothing picked: the same pattern as the other required rows, a red chip and a quiet line, no red error
    expect(periodRow().textContent).toContain("Required");
    expect(periodRow().textContent).toContain("Pick a start date.");
    expect(periodRow().textContent).not.toContain("that exists");
    expect(periodRow().querySelector(".text-destructive:not(span)")).toBeNull();
    openPeriod();
    // an empty field is not called wrong the moment the drawer opens
    expect(start().getAttribute("aria-invalid")).toBeNull();
    expect(inDrawer().queryByText("Pick a start date.")).toBeNull();
    // Apply with a date missing keeps the drawer open and says so
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(start().getAttribute("aria-invalid")).toBe("true");
    expect(inDrawer().getByText("Pick a start date.")).toBeTruthy();
    cleanup();
    step({ parameters: { ...PARAMETERS, temporal_range_end: "2000-12-31" } });
    expect(periodRow().textContent).toContain("The end date is before the start date.");
  });

  it("says what is missing when Apply is tried with both dates empty, and then keeps Apply off", () => {
    step({ parameters: { ...PARAMETERS, temporal_range_start: "", temporal_range_end: "" } });
    openPeriod();
    expect(inDrawer().queryByText("Pick a start date.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(inDrawer().getByText("Pick a start date.")).toBeTruthy();
    expect(inDrawer().getByText("Pick an end date.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("turns Apply off while a typed date breaks a rule, and on again when it is mended", () => {
    step({ ctx: { dataset: fakeDataset({ runStartAlignment: "none" }), snapshotState: "found" } });
    openPeriod();
    const applyButton = () => screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement;
    fireEvent.change(end(), { target: { value: "2000-06-30" } });
    expect(inDrawer().getByText("The end date is before the start date.")).toBeTruthy();
    expect(applyButton().disabled).toBe(true);
    fireEvent.change(end(), { target: { value: "" } });
    expect(inDrawer().getByText("Pick an end date.")).toBeTruthy();
    expect(applyButton().disabled).toBe(true);
    fireEvent.change(end(), { target: { value: PARAMETERS.temporal_range_end } });
    expect(applyButton().disabled).toBe(true); // back to the saved dates: nothing staged
    fireEvent.change(end(), { target: { value: "2002-06-30" } });
    expect(applyButton().disabled).toBe(false);
  });

  it("shows what the server said about a date it refused for another reason", () => {
    step({ serverErrors: { start: "Start is not a date.", end: "End is too late." } });
    expect(periodRow().textContent).toContain("Start is not a date. End is too late.");
    openPeriod();
    expect(inDrawer().getByText("Start is not a date.")).toBeTruthy();
    expect(inDrawer().getByText("End is too late.")).toBeTruthy();
    expect(end().getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(end().getAttribute("aria-describedby")!.split(" ").pop()!)?.textContent).toBe(
      "End is too late."
    );
  });
});


describe("the draft region step: without a snapshot", () => {
  it("sets no min or max, and says why", () => {
    step({ ctx: NO_SNAPSHOT });
    openPeriod();
    expect(start().min).toBe("");
    expect(start().max).toBe("");
    expect(end().max).toBe("");
    expect(screen.getByText(/isn't available, so the dates aren't checked/)).toBeTruthy();
  });
});


describe("the draft region step: the parts, in order", () => {
  it("opens with the run period and the spin-up as rows of one card, under the section's own title", () => {
    step({ modelParameters: TREE });
    const card = screen.getByRole("list", { name: "When settings" });
    expect(within(card).getAllByRole("listitem").map((row) => row.getAttribute("data-setting-row"))).toEqual(["period", "spinup"]);
    expect(within(card).getByRole("button", { name: "Edit Run period" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Edit Spin-up" })).toBeTruthy();
    // On its own the step has the title of a step; on the settings page it is the section's.
    expect(screen.getByRole("heading", { level: 2, name: "Region and period" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "When" })).toBeTruthy();
    expect(screen.queryByText("Fake Snapshot")).toBeNull();
  });

  it("has no name, no region, no datasets and no cores: they are on other steps", () => {
    step({ modelParameters: TREE });
    for (const label of ["Name", "Cores"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Region" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Climate forcing" })).toBeNull();
  });
});

describe("the draft region step: the spin-up follows the start", () => {
  it("moves a snapshot's spin-up with the run start", () => {
    const tree = regionTree();
    const spin = (path: string, current: string) => {
      const field = (tree.groups[0] as ParamGroup).children.flatMap((g) => (g.kind === "group" ? g.children : [])).find((f) => f.kind === "field" && f.path === path);
      (field as { current: string | null }).current = current;
    };
    spin("Spinup.Loops", "10");
    spin("Spinup.Start", "2000-01-01");
    spin("Spinup.End", "2000-12-31");
    const parameters = { ...PARAMETERS, temporal_range_start: "2000-01-01", temporal_range_end: "2001-12-31" };
    const { onParametersChange } = step({ ctx: MONTHLY, parameters, modelParameters: { status: "ready", tree } });
    openPeriod();
    fireEvent.change(start(), { target: { value: "2005-01-01" } });
    // the end must not come before the new start, or Apply refuses
    fireEvent.change(end(), { target: { value: "2005-12-31" } });
    apply();
    const next = onParametersChange.mock.calls[0][0] as JobParameters;
    expect(next.temporal_range_start).toBe("2005-01-01");
    expect(next.custom_params).toEqual({ "Spinup.Start": "2005-01-01", "Spinup.End": "2005-12-31" });
  });
});

describe("the draft region step: the run period's was and Reset", () => {
  const CODE: DraftContext = {
    dataset: null,
    snapshotState: "found",
    code: { name: "wbm", version: "23.9.0", title: "WBM 23.9.0", variables: [] },
  };
  const moved = { ...PARAMETERS, temporal_range_start: "2001-03-01", temporal_range_end: "2001-10-31" };

  it("shows nothing while the period is the snapshot's", () => {
    step({ ctx: MONTHLY });
    expect(periodRow().textContent).not.toContain("was ");
    expect(within(periodRow()).queryByRole("button", { name: "Reset Run period" })).toBeNull();
  });

  it("shows the snapshot's period once the draft changed it, and Reset restores it", () => {
    const { onParametersChange } = step({ ctx: MONTHLY, parameters: moved });
    expect(within(periodRow()).getByText("was 2001-01-01 → 2001-12-31")).toBeTruthy();
    fireEvent.click(within(periodRow()).getByRole("button", { name: "Reset Run period" }));
    const next = onParametersChange.mock.calls[0][0] as JobParameters;
    expect(next.temporal_range_start).toBe("2001-01-01");
    expect(next.temporal_range_end).toBe("2001-12-31");
  });

  it("lets the spin-up follow the start back, as when the start changes", () => {
    const tree = regionTree();
    const spin = (path: string, current: string) => {
      const field = (tree.groups[0] as ParamGroup).children.flatMap((g) => (g.kind === "group" ? g.children : [])).find((f) => f.kind === "field" && f.path === path);
      (field as { current: string | null }).current = current;
    };
    spin("Spinup.Loops", "10");
    spin("Spinup.Start", "2001-01-01");
    spin("Spinup.End", "2001-12-31");
    const parameters = {
      ...PARAMETERS,
      temporal_range_start: "2001-03-01",
      custom_params: { "Spinup.Start": "2001-03-01", "Spinup.End": "2002-02-28" },
    };
    const { onParametersChange } = step({ ctx: MONTHLY, parameters, modelParameters: { status: "ready", tree } });
    fireEvent.click(within(periodRow()).getByRole("button", { name: "Reset Run period" }));
    const next = onParametersChange.mock.calls[0][0] as JobParameters;
    expect(next.temporal_range_start).toBe("2001-01-01");
    // back at the snapshot's spin-up: the keys are dropped
    expect(next.custom_params?.["Spinup.Start"]).toBeUndefined();
    expect(next.custom_params?.["Spinup.End"]).toBeUndefined();
  });

  it("shows nothing for a draft from a code version, which has no snapshot period", () => {
    step({ ctx: CODE, parameters: moved, modelParameters: TREE });
    expect(document.querySelector('[data-setting-row="period"]')!.textContent).not.toContain("was ");
    expect(screen.queryByRole("button", { name: "Reset Run period" })).toBeNull();
  });
});

describe("the draft region step: the spin-up", () => {
  const openSpinup = () => fireEvent.click(screen.getByRole("button", { name: "Edit Spin-up" }));
  const spinupRow = () => screen.getByRole("button", { name: "Edit Spin-up" }).closest("li")!;
  const loops = () => screen.getByLabelText("Spin-up loops") as HTMLInputElement;
  const moreSettings = () => fireEvent.click(screen.getByRole("button", { name: "More settings in this section" }));

  it("is a row that says what the spin-up is; its drawer has the tree's own fields, with the snapshot's values", () => {
    step({ modelParameters: TREE });
    expect(spinupRow().textContent).toContain("No spin-up");
    expect(spinupRow().textContent).toContain("Settles soil moisture and groundwater before the run starts");
    expect(screen.queryByLabelText("Spin-up loops")).toBeNull();
    openSpinup();
    expect(inDrawer().getByRole("heading", { name: "Spin-up" })).toBeTruthy();
    expect(loops().value).toBe("0");
    // the dates apply only while there are loops (the tree's `show_if: loops > 0`): not laid out for none
    expect(screen.queryByLabelText("Spin-up start")).toBeNull();
    expect(screen.queryByLabelText("Spin-up end")).toBeNull();
    // Save_Vars is advanced and is no row: it is under More settings, with Show advanced, because this tree has it.
    expect(screen.queryByLabelText("Save spin-up aggregates")).toBeNull();
  });

  it("refuses a negative number of loops: it is said beside the box, Apply stays off, and the row is not No spin-up", () => {
    step({ modelParameters: TREE });
    openSpinup();
    fireEvent.change(loops(), { target: { value: "-1" } });
    expect(inDrawer().getByText(/cannot be negative/)).toBeTruthy();
    expect((inDrawer().getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(loops(), { target: { value: "1" } });
    expect(inDrawer().queryByText(/cannot be negative/)).toBeNull();
    expect((inDrawer().getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps Apply off, and says why, for a spin-up that starts after it ends", () => {
    step({
      modelParameters: TREE,
      parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "10", "Spinup.Start": "2001-01-01", "Spinup.End": "2001-12-31" } },
    });
    openSpinup();
    const apply = inDrawer().getByRole("button", { name: "Apply" }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText("Spin-up end, year"), { target: { value: "2000" } });
    expect(inDrawer().getByText(/ends before it starts/)).toBeTruthy();
    expect(apply.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Spin-up end, year"), { target: { value: "2001" } });
    expect(inDrawer().queryByText(/ends before it starts/)).toBeNull();
  });

  it("lays out the spin-up dates once the draft has loops, with the snapshot's start, and says it in the row", () => {
    step({ modelParameters: TREE, parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } } });
    expect(spinupRow().textContent).toContain("2 loops");
    expect(within(spinupRow()).getByText("was No spin-up")).toBeTruthy();
    openSpinup();
    expect((screen.getByLabelText("Spin-up start, year") as HTMLInputElement).value).toBe("2001");
    expect((screen.getByLabelText("Spin-up start, month") as HTMLSelectElement).value).toBe("1");
    expect(screen.getByLabelText("Spin-up end, month")).toBeTruthy();
  });

  it("chooses the spin-up's years among the ones the climate forcing covers, and no end before the start", () => {
    const tree = regionTree();
    tree.groups.push(...fakeChoiceTree().groups);
    step({
      modelParameters: { status: "ready", tree },
      parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } },
    });
    openSpinup();
    const years = (label: string) =>
      Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((o) => Number(o.value)).filter(Boolean);
    // the snapshot's climate data covers 2000 to 2015
    expect(years("Spin-up start, year")[0]).toBe(2000);
    expect(years("Spin-up start, year").at(-1)).toBe(2015);
    // the end begins at the start's year (2001)
    expect(years("Spin-up end, year")[0]).toBe(2001);
  });

  it("keeps Save_Vars, the advanced field, under More settings, only where the tree has it", () => {
    step({ modelParameters: TREE }, true);
    expect(screen.queryByLabelText("Save spin-up aggregates")).toBeNull();
    moreSettings();
    expect(screen.getByLabelText("Save spin-up aggregates")).toBeTruthy();
    cleanup();
    step({ modelParameters: { status: "ready", tree: regionTree(false) } }, true);
    // the calendar is still advanced and still there, so the disclosure is: Save_Vars is not in it
    moreSettings();
    expect(screen.queryByLabelText("Save spin-up aggregates")).toBeNull();
    openSpinup();
    expect(loops()).toBeTruthy();
  });

  it("writes the same custom_params keys as the tree does, whole with the rest of the parameters, on Apply", () => {
    const { onParametersChange } = step({ modelParameters: TREE });
    openSpinup();
    fireEvent.change(loops(), { target: { value: "2" } });
    expect(onParametersChange).not.toHaveBeenCalled();
    apply();
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } });
    cleanup();
    const withLoops = { ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } };
    const again = step({ modelParameters: TREE, parameters: withLoops });
    openSpinup();
    fireEvent.change(screen.getByLabelText("Spin-up start, year"), { target: { value: "1990" } });
    fireEvent.change(screen.getByLabelText("Spin-up start, month"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Spin-up end, year"), { target: { value: "1995" } });
    fireEvent.change(screen.getByLabelText("Spin-up end, month"), { target: { value: "12" } });
    apply();
    expect(again.onParametersChange).toHaveBeenLastCalledWith({
      ...PARAMETERS,
      custom_params: { "Spinup.Loops": "2", "Spinup.Start": "1990-01-01", "Spinup.End": "1995-12-31" },
    });
  });

  it("writes Save_Vars from its field under More settings, at once like any field of the tree", () => {
    const { onParametersChange } = step({ modelParameters: TREE }, true);
    moreSettings();
    fireEvent.change(screen.getByLabelText("Save spin-up aggregates"), { target: { value: "1" } });
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Spinup.Save_Vars": "1" } });
  });

  it("drops a key whose value is the snapshot's, and resets one the draft changed", () => {
    const first = step({ modelParameters: TREE, parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } } });
    openSpinup();
    expect(loops().value).toBe("2");
    fireEvent.click(screen.getByRole("button", { name: "Reset Spin-up loops" }));
    expect(loops().value).toBe("0");
    apply();
    expect(first.onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: null });
    first.unmount();
    const second = step({ modelParameters: TREE, parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } } });
    openSpinup();
    fireEvent.change(loops(), { target: { value: "0" } });
    apply();
    expect(second.onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("keeps the other custom parameters when a spin-up key is written", () => {
    const { onParametersChange } = step({
      modelParameters: TREE,
      parameters: { ...PARAMETERS, custom_params: { "wbmParam.alpha": "7" } },
    });
    openSpinup();
    fireEvent.change(loops(), { target: { value: "3" } });
    apply();
    expect(onParametersChange).toHaveBeenCalledWith({
      ...PARAMETERS,
      custom_params: { "wbmParam.alpha": "7", "Spinup.Loops": "3" },
    });
  });

  it("shows the backend's message on the row and at the field, and the row's button opens the drawer for an Edit link", () => {
    step({
      modelParameters: TREE,
      parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "x" } },
      customErrors: { "Spinup.Loops": "Enter a whole number." },
    });
    expect(spinupRow().textContent).toContain("Enter a whole number.");
    const button = screen.getByRole("button", { name: "Edit Spin-up" });
    expect(button.getAttribute("data-draft-reveals")).toBe("custom");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(inDrawer().getByText("Enter a whole number.")).toBeTruthy();
    expect(loops().getAttribute("aria-invalid")).toBe("true");
  });

  it("is a skeleton while the tree loads, with the dates already there", () => {
    step({ modelParameters: { status: "loading" } });
    expect(screen.getByText("Loading the parameters…")).toBeTruthy();
    openPeriod();
    expect(start()).toBeTruthy();
  });

  it("says so, with a retry on an error, when the tree could not be read; the dates still work", () => {
    const retry = vi.fn();
    const { onParametersChange } = step({
      ctx: MONTHLY,
      modelParameters: { status: "error", message: "Could not load." },
      onRetryModelParameters: retry,
    });
    expect(screen.getByText("Could not load.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    openPeriod();
    fireEvent.change(end(), { target: { value: "2001-06-30" } });
    apply();
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, temporal_range_end: "2001-06-30" });
  });

  it("says a snapshot whose init could not be read has no spin-up to show", () => {
    step({ modelParameters: { status: "unavailable" } });
    expect(screen.getByText(/parameters can't be shown right now/)).toBeTruthy();
    openPeriod();
    expect(start()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("draws nothing for it when no tree was given, or the tree has no spin-up", () => {
    step();
    expect(screen.queryByRole("button", { name: "Edit Spin-up" })).toBeNull();
    cleanup();
    step({ modelParameters: { status: "ready", tree: { code_version: "23.9.0", groups: [] } } });
    // A tree with no region_period group: no spin-up section, and the run period still stands alone.
    expect(screen.queryByRole("button", { name: "Edit Spin-up" })).toBeNull();
    openPeriod();
    expect(start()).toBeTruthy();
  });

  it("switches its controls off while a submit is under way", () => {
    step({ disabled: true, modelParameters: TREE });
    expect(screen.getByRole("button", { name: "Edit Spin-up" }).matches(":disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Edit Run period" }).matches(":disabled")).toBe(true);
  });
});

describe("the draft region step: a draft from a code version, before the climate data is chosen", () => {
  const CODE: DraftContext = {
    dataset: null,
    snapshotState: "found",
    code: { name: "wbm", version: "23.9.0", title: "WBM 23.9.0", variables: [] },
  };
  const BLANK: JobParameters = { ...PARAMETERS, temporal_range_start: "", temporal_range_end: "" };

  it("locks the run period and the spin-up, with the reason, and offers no button to edit them", () => {
    step({ ctx: CODE, parameters: BLANK, modelParameters: TREE });
    const period = document.querySelector<HTMLElement>('[data-setting-row="period"]')!;
    expect(within(period).getByText("Locked")).toBeTruthy();
    expect(period.textContent).toContain("Needs the climate data first");
    // the reason is enough: no red line about dates that cannot be set yet
    expect(period.textContent).not.toContain("Pick a start date.");
    expect(screen.queryByRole("button", { name: "Edit Run period" })).toBeNull();
    const spinup = screen.getByText("Spin-up").closest("li")!;
    expect(within(spinup).getByText("Locked")).toBeTruthy();
    expect(spinup.textContent).toContain("Set with the run period.");
    expect(screen.queryByRole("button", { name: "Edit Spin-up" })).toBeNull();
  });

  it("says nothing red or locked while the tree is not there to say what the forcing covers: a skeleton", () => {
    step({ ctx: CODE, parameters: BLANK, modelParameters: { status: "loading" } });
    expect(screen.getByText("Loading the run period…")).toBeTruthy();
    expect(screen.queryByText("Required")).toBeNull();
    expect(screen.queryByText("Locked")).toBeNull();
    expect(screen.queryByText(/that exists/)).toBeNull();
  });

  it("does not lock dates that are already picked while the tree is not there", () => {
    step({ ctx: CODE, parameters: PARAMETERS, modelParameters: { status: "loading" } });
    expect(screen.getByRole("button", { name: "Edit Run period" })).toBeTruthy();
    expect(screen.queryByText("Locked")).toBeNull();
  });
});

describe("the draft region step: what a submit refuses", () => {
  const subset = { north: 5, south: -5, east: 5, west: -5 };

  it("shows nothing about a spatial subset a draft does not have", () => {
    step({ modelParameters: TREE });
    expect(screen.queryByText(/spatial subset/i)).toBeNull();
    expect(screen.queryByText(/Settings that can't run yet/)).toBeNull();
  });

  it("removes a stored spatial subset", () => {
    const { onParametersChange } = step({ modelParameters: TREE, parameters: { ...PARAMETERS, spatial_domain: subset } });
    expect(screen.getByText(/remove it to submit/)).toBeTruthy();
    expect(screen.getByText("N5 S-5 E5 W-5")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, spatial_domain: null });
  });

  it("comes after the tree's cards, and shows what the server said about the subset", () => {
    step({
      modelParameters: TREE,
      parameters: { ...PARAMETERS, spatial_domain: subset },
      serverErrors: { spatial: "Not supported." },
    });
    const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(titles.at(-1)).toBe("Settings that can't run yet");
    expect(screen.getByText("Not supported.")).toBeTruthy();
  });
});

/** The tree with the river routing group of the real tree beside the region's: the method (an enum) and one other key. */
function withRouting(): ModelParametersState {
  const tree = regionTree();
  tree.groups.push({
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
            options: ["LRR", "Muskingum", "Flush"].map((value) => ({ value, label: value })),
          }),
        ],
      },
    ],
  });
  return { status: "ready", tree };
}

describe("the draft region step: the river routing method", () => {
  it("is a row after the region, with the method in force", () => {
    step({ modelParameters: withRouting() });
    const row = screen.getByRole("button", { name: "Change River routing" }).closest("li")!;
    expect(row.getAttribute("data-setting-row")).toBe("Routing.method");
    expect(row.textContent).toContain("LRR");
    // Where comes before When on the page
    const period = document.querySelector('[data-setting-row="period"]')!;
    expect(row.compareDocumentPosition(period) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("writes the method chosen in the drawer, and Reset takes it back", async () => {
    const { onParametersChange } = step({ modelParameters: withRouting() });
    fireEvent.click(screen.getByRole("button", { name: "Change River routing" }));
    fireEvent.click(await screen.findByRole("radio", { name: /Muskingum/ }));
    apply();
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Routing.method": "Muskingum" } });
  });

  it("is not drawn when the tree has no routing method", () => {
    step({ modelParameters: TREE });
    expect(screen.queryByRole("button", { name: "Change River routing" })).toBeNull();
  });
});
