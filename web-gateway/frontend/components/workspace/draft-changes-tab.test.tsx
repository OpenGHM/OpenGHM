import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@/lib/repository/actions", () => ({
  fetchDatasetById: vi.fn(async () => null),
  fetchModelInputById: vi.fn(async () => null),
}));

import { DraftChangesTab } from "@/components/workspace/draft-changes-tab";
import { fromJob, type DraftLocal } from "@/lib/workspace/draft-state";
import {
  FORK_PRECIP_INIT,
  FORK_REPAIRED_INIT,
  fakeDataset,
  fakeDraft,
  fakeForkTree,
  fakeModelParameters,
  fakeSwitchOnTree,
} from "@/lib/workspace/fixtures";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

afterEach(cleanup);

const dataset = fakeDataset({ id: "snap-1" });

const LOCAL: DraftLocal = fromJob(
  fakeDraft("DRAFT", {
    parameters: {
      temporal_range_start: "2001-03-01",
      temporal_range_end: "2001-06-30",
      spatial_domain: null,
      variables: ["discharge", "runoff"],
      custom_params: null,
    },
    slurm_config: { cores: 8 },
  })
);

function changes(props: Partial<React.ComponentProps<typeof DraftChangesTab>> = {}) {
  const handlers = {
    onEditStep: vi.fn(),
    onParametersChange: vi.fn(),
    onSwapModelInput: vi.fn(),
  };
  render(
    <DraftChangesTab
      datasetId="snap-1"
      ctx={{ dataset, snapshotState: "found" }}
      local={LOCAL}
      {...handlers}
      {...props}
    />
  );
  return handlers;
}

/** The line of the list whose label is `label`. */
const row = (label: string) => screen.getByText(label, { selector: "dt" }).parentElement as HTMLElement;

describe("DraftChangesTab: run settings", () => {
  it("lists a changed run period under When, the section that edits it, with what the snapshot had and an Edit link to it", () => {
    const handlers = changes();
    const line = row("When");
    expect(within(line).getByText(/2001-03-01 → 2001-06-30/)).toBeTruthy();
    expect(within(line).getByText(/was: 2001-01-01 → 2001-12-31/)).toBeTruthy();
    fireEvent.click(within(line).getByRole("button", { name: /Edit when/ }));
    expect(handlers.onEditStep).toHaveBeenCalledWith("when", "start");
    expect(within(row("Outputs")).getByText(/\+runoff/)).toBeTruthy();
  });
});

describe("DraftChangesTab: what the draft changes", () => {
  it("says nothing is changed when the draft runs the snapshot as published", () => {
    changes({
      local: {
        ...LOCAL,
        parameters: {
          ...LOCAL.parameters,
          temporal_range_start: dataset.simulation.temporalCoverage.start,
          temporal_range_end: dataset.simulation.temporalCoverage.end,
          variables: dataset.simulation.outputVariables.map((v) => v.name),
        },
      },
    });
    expect(screen.getByRole("heading", { level: 3, name: "What you changed" })).toBeTruthy();
    expect(screen.getByText(/Nothing is changed/)).toBeTruthy();
    expect(screen.queryByRole("term")).toBeNull();
  });

  it("has no row when the changes are empty", () => {
    changes({ local: { ...LOCAL, parameters: { ...LOCAL.parameters, custom_params: {} } } });
    expect(screen.queryByText("Land surface and soil", { selector: "dt" })).toBeNull();
  });

  it("lists changes without a tree under the first step that has parameters, each with an Edit to it", () => {
    const { onEditStep } = changes({
      local: { ...LOCAL, parameters: { ...LOCAL.parameters, custom_params: { a: "1", b: "2" } } },
    });
    expect(within(row("Land surface and soil")).getByText("2 changed")).toBeTruthy();
    expect(within(row("Land surface and soil")).getByText("a = 1")).toBeTruthy();
    expect(within(row("Land surface and soil")).getByText("b = 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit land surface and soil parameters" }));
    expect(onEditStep).toHaveBeenLastCalledWith("land", "custom");
  });

  describe("the changed model parameters", () => {
    const withChanges = (modelParameters?: ModelParametersState) =>
      changes({
        modelParameters,
        local: {
          ...LOCAL,
          parameters: {
            ...LOCAL.parameters,
            custom_params: { "wbmParam.maxRffStorage": "500", Glaciers: "", "wbmParam.Infiltration": "HBV" },
          },
        },
      });

    it("lists each parameter by its name and a readable value, with the key under it, once the tree is known", () => {
      withChanges({ status: "ready", tree: fakeModelParameters() });
      // a module is edited in Processes, the soil settings in Land surface and soil: each under its section
      expect(within(row("Processes")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "Runoff from Glaciated Areas· switched offGlaciers",
      ]);
      const list = row("Land surface and soil");
      expect(within(list).getByText("2 changed")).toBeTruthy();
      expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "Infiltration method· HBVwbmParam.Infiltration",
        "Runoff storage limit· 500 mmwbmParam.maxRffStorage",
      ]);
    });

    it("says a module is switched on and lists the datasets chosen for it by name", () => {
      changes({
        modelParameters: { status: "ready", tree: fakeSwitchOnTree() },
        local: {
          ...LOCAL,
          parameters: {
            ...LOCAL.parameters,
            custom_params: {
              "Glaciers.glMelt": "/wbm/data_init/glaciers/discharge_m.init",
              "Glaciers.glArea": "/wbm/data_init/glaciers/area_1km.init",
            },
          },
        },
      });
      const list = row("Processes");
      expect(within(list).getByText("3 changed")).toBeTruthy();
      expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "Runoff from Glaciated Areas· switched onGlaciers",
        "Glacier area fraction· Glacier area fraction, 1 kmGlaciers.glArea= /wbm/data_init/glaciers/area_1km.init",
        "Glacier melt discharge· Glacier discharge, monthlyGlaciers.glMelt= /wbm/data_init/glaciers/discharge_m.init",
      ]);
    });

    it("lists a dataset the run copies as a copy of the original with what it sets, and a repair", () => {
      changes({
        modelParameters: { status: "ready", tree: fakeForkTree() },
        local: {
          ...LOCAL,
          parameters: {
            ...LOCAL.parameters,
            custom_params: { "MT_Precip.Scale": "1.2" },
            forks: [
              { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "95040", Units: "mm/day" } },
              { path: "Glaciers.glArea", original: FORK_REPAIRED_INIT, set: {} },
            ],
          },
        },
      });
      expect(within(row("Climate")).getByText("2 changed")).toBeTruthy();
      expect(within(row("Climate")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "Primary dataset· copy of merra2_prectotcorr_d.init, Var_Scale 95040, Units mm/dayMT_Precip.Primary= /wbm/data/climate/precip/merra2_prectotcorr_d.init",
        "Precipitation scale factor· 1.2MT_Precip.Scale",
      ]);
      expect(within(row("Processes")).getByText("1 changed")).toBeTruthy();
      expect(within(row("Processes")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "Glacier area fraction· copy of irrEfficiency.init (repaired)Glaciers.glArea= /wbm/data_init/irrigation/irrEfficiency.init",
      ]);
    });

    it("lists a copy even when no custom parameter is changed", () => {
      changes({
        local: {
          ...LOCAL,
          parameters: {
            ...LOCAL.parameters,
            forks: [{ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "2" } }],
          },
        },
      });
      expect(within(row("Climate")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "MT_Precip.Primary · copy of merra2_prectotcorr_d.init, Var_Scale 2",
      ]);
    });

    it("lists the keys alone while the tree is not there", () => {
      withChanges({ status: "loading" });
      expect(within(row("Land surface and soil")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "Glaciers = ''",
        "wbmParam.Infiltration = HBV",
        "wbmParam.maxRffStorage = 500",
      ]);
    });
  });

  it("says 'set' for a draft from a WBM code version, and has its own wording when nothing is set", () => {
    const code = { name: "wbm", version: "23.9.0", title: "WBM 23.9.0", variables: [] };
    changes({
      ctx: { dataset: null, snapshotState: "found", code },
      local: { ...LOCAL, parameters: { ...LOCAL.parameters, custom_params: { a: "1" } } },
    });
    expect(screen.getByRole("heading", { level: 3, name: "What you set" })).toBeTruthy();
    expect(within(row("Land surface and soil")).getByText("1 set")).toBeTruthy();
    expect(screen.getByText(/After the run you can publish it as a new snapshot/)).toBeTruthy();
    cleanup();
    changes({ ctx: { dataset: null, snapshotState: "found", code } });
    expect(screen.getByText(/Nothing is set yet/)).toBeTruthy();
  });

  it("switches everything off while a submit is under way", () => {
    changes({
      disabled: true,
      local: { ...LOCAL, parameters: { ...LOCAL.parameters, custom_params: { a: "1" } } },
    });
    expect(screen.getByRole("button", { name: "Edit land surface and soil parameters" }).closest("fieldset")?.disabled).toBe(true);
  });
});

describe("DraftChangesTab: the parts that moved here from Review", () => {
  const READY: ModelParametersState = { status: "ready", tree: fakeModelParameters() };

  it("lists the model inputs the run reads in a closed disclosure", () => {
    changes({ modelParameters: READY });
    const disclosure = screen.getByRole("button", { name: /^Model inputs \(/ });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows the run's details from the tree's review group, with no search or filter", () => {
    changes({ modelParameters: READY });
    // the draft's Name and Description are the only ones asked for; the init's own are behind a button
    expect(screen.queryByLabelText("Run description")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Show description in the init/i }));
    expect(screen.getByRole("heading", { level: 3, name: "Run details" })).toBeTruthy();
    expect(screen.getByLabelText("Run description")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("writes a run detail into custom_params with the rest of the parameters", () => {
    const { onParametersChange } = changes({ modelParameters: READY });
    fireEvent.click(screen.getByRole("button", { name: /Show description in the init/i }));
    fireEvent.change(screen.getByLabelText("Run description"), { target: { value: "Dry year" } });
    expect(onParametersChange).toHaveBeenCalledWith({ ...LOCAL.parameters, custom_params: { Comment: "Dry year" } });
  });

  it("lists a change the tree has no field for, with a Remove that takes it out", () => {
    const { onParametersChange } = changes({
      modelParameters: READY,
      local: { ...LOCAL, parameters: { ...LOCAL.parameters, custom_params: { "Nothing.There": "1" } } },
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove Nothing.There" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...LOCAL.parameters, custom_params: null });
  });
});
