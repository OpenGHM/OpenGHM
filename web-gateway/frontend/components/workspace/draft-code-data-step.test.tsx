import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DraftCodeDataStep } from "@/components/workspace/draft-code-data-step";
import type { CheckFinding, JobParameters } from "@/lib/jobs/types";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { CLIMATE_A, fakeChoice, fakeParamField } from "@/lib/workspace/fixtures";
import type { ModelParameters } from "@/lib/workspace/model-parameters";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

afterEach(cleanup);

const CTX: DraftContext = {
  dataset: null,
  snapshotState: "found",
  code: { name: "wbm", version: "23.9.0", title: "WBM 23.9.0", variables: [] },
};

function tree(): ModelParameters {
  const field = (path: string, sub: string) =>
    fakeParamField(path, {
      type: "dataset",
      editable: true,
      current: null,
      candidates: [fakeChoice(`/wbm/data/${path}.init`, CLIMATE_A, sub, { name: `${sub} A` })],
    });
  return {
    code_version: "23.9.0",
    groups: [
      {
        kind: "group",
        key: "all",
        label: "All",
        doc: null,
        tier: "basic",
        children: [
          field("Network", "Digital river network flow direction"),
          field("MT_Precip.Primary", "Precipitation"),
          field("MT_airT.Primary", "Mean daily air temperature"),
          field("soilAWCapacity", "Soil available water capacity"),
          field("rootingDepth", "Root depth"),
          fakeParamField("MT_airT.airTmin", { type: "dataset", editable: false, current: null, candidates: null }),
        ],
      },
    ],
  };
}

const PARAMETERS: JobParameters = {
  temporal_range_start: "",
  temporal_range_end: "",
  spatial_domain: null,
  variables: ["runoff", "discharge"],
  custom_params: null,
};
const READY: ModelParametersState = { status: "ready", tree: tree() };
const missing = (path: string, message: string): CheckFinding => ({
  rule: "required_input",
  level: "error",
  message,
  paths: [path],
});

function step(props: Partial<React.ComponentProps<typeof DraftCodeDataStep>> = {}) {
  const onParametersChange = vi.fn();
  render(
    <DraftCodeDataStep
      ctx={CTX}
      parameters={PARAMETERS}
      modelInputIds={null}
      serverErrors={{}}
      checkErrors={[]}
      modelParameters={READY}
      onParametersChange={onParametersChange}
      {...props}
    />
  );
  return { onParametersChange };
}

describe("DraftCodeDataStep", () => {
  it("marks every empty required slot and says what the checklist said about it", () => {
    step({ checkErrors: [missing("Network", "Choose a river network."), missing("soilAWCapacity", "Choose a soil dataset.")] });
    expect(screen.getAllByText("Required")).toHaveLength(5);
    expect(screen.getByText("Choose a river network.")).toBeTruthy();
    expect(screen.getByText("Choose a soil dataset.")).toBeTruthy();
    expect(screen.getByText("WBM 23.9.0 · New snapshot")).toBeTruthy();
  });

  it("writes the chosen dataset under the slot's init key", () => {
    const { onParametersChange } = step();
    fireEvent.click(screen.getByRole("button", { name: "Choose Precipitation" }));
    fireEvent.click(screen.getByRole("button", { name: /Precipitation A/ }));
    expect(onParametersChange).toHaveBeenCalledOnce();
    expect(onParametersChange.mock.calls[0][0].custom_params).toEqual({ "MT_Precip.Primary": "/wbm/data/MT_Precip.Primary.init" });
  });

  it("shows a chosen slot as its dataset, with no required mark and no snapshot to go back to", () => {
    step({ parameters: { ...PARAMETERS, custom_params: { "MT_Precip.Primary": "/wbm/data/MT_Precip.Primary.init" } } });
    expect(screen.getAllByText("Required")).toHaveLength(4);
    expect(screen.getByText("Precipitation A")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Reset/ })).toBeNull();
  });

  it("does not offer minimum and maximum where no dataset is published", () => {
    step();
    expect((screen.getByRole("button", { name: "Minimum & maximum" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/publishes no minimum or maximum/)).toBeTruthy();
  });
});
