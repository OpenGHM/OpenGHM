import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { JobParameters } from "@/lib/jobs/types";

import { DraftOutputStep } from "@/components/workspace/draft-output-step";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { fakeDataset, fakeParamField } from "@/lib/workspace/fixtures";
import type { ModelParameters } from "@/lib/workspace/model-parameters";
import { allOutputNames, monthlyField, monthlyNames, withMonthly } from "@/lib/workspace/monthly-outputs";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

afterEach(cleanup);

const dataset = fakeDataset({
  simulation: {
    ...fakeDataset().simulation,
    outputVariables: [
      { name: "discharge", fullName: "Discharge", unit: "m3/s" },
      { name: "runoff", fullName: "Runoff", unit: "mm" },
      { name: "snowEvap", fullName: "Snow evaporation", unit: "mm" },
    ],
  },
});
const FOUND: DraftContext = { dataset, snapshotState: "found" };

/** A tree with only the Outputs group, whose list of monthly names is there (WBM 26.10.0) or not (23.9.0). */
function tree(current: string | null | undefined): ModelParametersState {
  const children =
    current === undefined
      ? []
      : [fakeParamField("Output_vars_m", { key: "variables_monthly", label: "Monthly output variables", type: "list", tier: "advanced", current })];
  const t: ModelParameters = {
    code_version: current === undefined ? "23.9.0" : "26.10.0",
    groups: [
      {
        kind: "group",
        key: "outputs",
        label: "Outputs",
        doc: null,
        tier: "basic",
        children: [{ kind: "group", key: "output_variables", label: "Output variables", doc: null, tier: "basic", children }],
      },
    ],
  };
  return { status: "ready", tree: t };
}

const bare = (current: string | null | undefined): ModelParameters | null => {
  const state = tree(current);
  return state.status === "ready" ? state.tree : null;
};

const PARAMETERS: JobParameters = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge", "runoff"],
  custom_params: null,
};

function renderStep(modelParameters: ModelParametersState, parameters: JobParameters = PARAMETERS) {
  const onParametersChange = vi.fn();
  render(
    <DraftOutputStep
      ctx={FOUND}
      datasetId="snap-1"
      parameters={parameters}
      modelInputIds={null}
      serverErrors={{}}
      modelParameters={modelParameters}
      onParametersChange={onParametersChange}
    />
  );
  return onParametersChange;
}

const openVariables = () => fireEvent.click(screen.getByRole("button", { name: /^(Edit|Choose) Output variables$/ }));
const monthlyButton = (name: string) => screen.getByRole("button", { name: `${name}: Monthly only, smaller output` });
const dailyButton = (name: string) => screen.getByRole("button", { name: `${name}: Daily` });
const apply = () => fireEvent.click(screen.getByRole("button", { name: "Apply" }));

describe("the monthly-only output list as a custom parameter", () => {
  const field = monthlyField(bare("snowEvap"))!;

  it("is offered only where the tree has the key", () => {
    expect(field.path).toBe("Output_vars_m");
    expect(monthlyField(bare(undefined))).toBeNull();
    expect(monthlyField(null)).toBeNull();
  });

  it("reads the draft's own list, else the snapshot's, and an empty own list removes it", () => {
    expect(monthlyNames(field, null)).toEqual(["snowEvap"]);
    expect(monthlyNames(field, { Output_vars_m: "runoff discharge" })).toEqual(["runoff", "discharge"]);
    expect(monthlyNames(field, { Output_vars_m: "" })).toEqual([]);
    expect(allOutputNames(["a", "b"], ["b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("writes a change only when the set differs from the snapshot's", () => {
    expect(withMonthly(field, null, ["snowEvap"])).toBeNull();
    expect(withMonthly(field, { Output_vars_m: "runoff" }, ["snowEvap"])).toBeNull();
    expect(withMonthly(field, { "Routing.method": "x" }, ["snowEvap"])).toEqual({ "Routing.method": "x" });
    expect(withMonthly(field, null, ["runoff", "snowEvap"])).toEqual({ Output_vars_m: "snowEvap runoff" });
    expect(withMonthly(field, null, [])).toEqual({ Output_vars_m: "" });
    const none = monthlyField(bare(null))!;
    expect(withMonthly(none, null, [])).toBeNull();
    expect(withMonthly(none, null, ["runoff"])).toEqual({ Output_vars_m: "runoff" });
  });
});

describe("the Daily / Monthly choice of the output variables", () => {
  it("moves a variable from the daily list to the monthly one on Apply", () => {
    const change = renderStep(tree(null));
    openVariables();
    expect(dailyButton("runoff").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(monthlyButton("runoff"));
    expect(monthlyButton("runoff").getAttribute("aria-pressed")).toBe("true");
    apply();
    const next = change.mock.calls[0][0] as JobParameters;
    expect(next.variables).toEqual(["discharge"]);
    expect(next.custom_params).toEqual({ Output_vars_m: "runoff" });
  });

  it("shows only chosen variables with the choice, and unticking a monthly one drops it from both lists", () => {
    const change = renderStep(tree(null), { ...PARAMETERS, variables: ["discharge"], custom_params: { Output_vars_m: "runoff" } });
    openVariables();
    expect(screen.queryByRole("button", { name: "snowEvap: Daily" })).toBeNull();
    expect(monthlyButton("runoff").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("checkbox", { name: /runoff/ }));
    apply();
    const next = change.mock.calls[0][0] as JobParameters;
    expect(next.variables).toEqual(["discharge"]);
    // the snapshot has no monthly list, so nothing is left to write
    expect(next.custom_params).toBeNull();
  });

  it("removes the snapshot's own monthly list with an empty value when none is left", () => {
    const change = renderStep(tree("runoff"), { ...PARAMETERS, variables: ["discharge"] });
    openVariables();
    fireEvent.click(dailyButton("runoff"));
    apply();
    const next = change.mock.calls[0][0] as JobParameters;
    expect(next.variables).toEqual(["discharge", "runoff"]);
    expect(next.custom_params).toEqual({ Output_vars_m: "" });
  });

  it("makes every chosen variable monthly in one step and warns that one must stay daily", () => {
    renderStep(tree(null));
    openVariables();
    fireEvent.click(screen.getByRole("button", { name: "All chosen: monthly" }));
    expect(screen.getByText(/Keep at least one variable daily/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "All chosen: daily" }));
    expect(screen.queryByText(/Keep at least one variable daily/)).toBeNull();
  });

  it("loads a draft that already has monthly names: counted in the row, the key not drawn twice", () => {
    renderStep(tree(null), { ...PARAMETERS, variables: ["discharge"], custom_params: { Output_vars_m: "runoff" } });
    expect(screen.getByText(/2 of 3 variables, 1 monthly only/)).toBeTruthy();
    expect(screen.queryByText("Monthly output variables")).toBeNull();
  });

  it("is not offered for a WBM version without the key, which says so", () => {
    renderStep(tree(undefined));
    openVariables();
    expect(screen.queryByRole("button", { name: /Daily/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "All chosen: monthly" })).toBeNull();
    expect(screen.getByText(/needs WBM 26\.10\.0/)).toBeTruthy();
  });

  it("asks for a daily variable when every one is monthly", () => {
    renderStep(tree(null), { ...PARAMETERS, variables: [], custom_params: { Output_vars_m: "discharge runoff" } });
    expect(screen.getByText("At least one daily variable")).toBeTruthy();
  });
});
