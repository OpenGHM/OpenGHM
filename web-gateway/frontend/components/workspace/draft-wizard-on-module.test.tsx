import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ActionResult, Job } from "@/lib/jobs/types";
import type { DraftContext } from "@/lib/workspace/draft-state";

const { updateDraft, fetchJob, draftChecks, fetchModelParameters, push, replace, refresh } = vi.hoisted(() => ({
  updateDraft: vi.fn(),
  fetchJob: vi.fn(),
  draftChecks: vi.fn(),
  fetchModelParameters: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/components/landing/header", () => ({ Header: () => null }));
vi.mock("@/lib/jobs/actions", () => ({
  updateDraft,
  fetchJob,
  submitDraft: vi.fn(),
  draftChecks,
  publishedAnswer: vi.fn(() => new Promise(() => {})),
  deriveDraft: vi.fn(),
  deleteDraft: vi.fn(),
  duplicateDraft: vi.fn(),
}));
vi.mock("@/lib/workspace/use-published-answer", () => ({
  usePublishedAnswer: () => ({ state: { status: "none" }, refresh: () => {} }),
}));
vi.mock("@/lib/repository/actions", () => ({
  fetchModelInputById: vi.fn(async (id: string) => ({
    id,
    about: { name: id[0] === "e" ? "Climate E" : "Evaporation F" },
    category: "Climate",
  })),
  fetchModelInputs: vi.fn(async () => ({
    items: [
      { id: "e".repeat(64), about: { name: "Climate E" }, category: "Climate" },
      { id: "f".repeat(64), about: { name: "Evaporation F" }, category: "Climate" },
    ],
  })),
  fetchModelParameters,
  fetchDatasetById: vi.fn(async () => null),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, refresh }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

import { DraftWizard } from "@/components/workspace/draft-wizard";
import { clearDraftCache } from "@/lib/workspace/draft-cache";
import {
  EVAP_ALT,
  EVAP_INPUT,
  EVAP_OTHER_INPUT,
  fakeDataset,
  fakeDraft,
  fakeOnModuleDatasetTree,
} from "@/lib/workspace/fixtures";
import { forgetModelParameters } from "@/lib/workspace/use-model-parameters";
import { forgetInputCatalogue } from "@/lib/workspace/use-input-catalogue";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
});

const dataset = fakeDataset({
  runStartAlignment: "none",
  uses: { ...fakeDataset().uses, modelInputs: [{ id: EVAP_INPUT.id }] },
});
const FOUND: DraftContext = { dataset, snapshotState: "found" };
const PARAMETERS = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge"],
  custom_params: null,
};
const STORED = fakeDraft("DRAFT", {
  id: "job-1",
  dataset_id: dataset.id,
  dataset_title: "Fake Snapshot",
  updated_at: "2026-10-01T12:00:00.000Z",
  parameters: PARAMETERS,
  slurm_config: { cores: 8 },
});

beforeEach(() => {
  clearDraftCache();
  forgetModelParameters();
  forgetInputCatalogue();
  for (const m of [updateDraft, fetchJob, draftChecks, fetchModelParameters, push, replace, refresh]) m.mockReset();
  draftChecks.mockResolvedValue({ ok: true, data: { errors: [], warnings: [], files_checked: true } });
  fetchModelParameters.mockImplementation(async () => ({ ok: true, data: fakeOnModuleDatasetTree() }));
  updateDraft.mockImplementation(async (_id: string, patch: Record<string, unknown>): Promise<ActionResult<Job>> => ({
    ok: true,
    data: {
      ...STORED,
      parameters: (patch.parameters as Job["parameters"] | undefined) ?? STORED.parameters,
      model_input_ids: (patch.model_input_ids as string[] | null | undefined) ?? null,
    },
  }));
  fetchJob.mockResolvedValue({ ok: true, data: STORED });
});
afterEach(() => {
  cleanup();
  document.body.style.pointerEvents = "";
});

async function reach() {
  window.history.replaceState(null, "", "/workspace/job-1?step=model");
  render(<DraftWizard job={STORED} ctx={FOUND} blockedReason={null} initialStep="model" />);
  const modules = await screen.findByRole("button", { name: /^Modules/ });
  if (modules.getAttribute("aria-expanded") === "false") fireEvent.click(modules);
  fireEvent.click(await screen.findByRole("button", { name: "Show settings of Evaporation from Open Water" }));
}

describe("a snapshot draft that gives a module the snapshot has on another dataset", () => {
  it("saves the path on the module's key, adds the input of the dataset, and Review says what changed", async () => {
    await reach();
    const select = screen.getByLabelText("Dataset") as HTMLSelectElement;
    expect(select.value).toBe("/wbm/data/climate/evwater/merra2_evwater_dc.init");
    fireEvent.change(select, { target: { value: EVAP_ALT } });
    expect(await screen.findByText(/adds Evaporation F \(Climate\) to this run's model inputs/)).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    const patch = updateDraft.mock.calls[0][1];
    expect(patch.parameters.custom_params).toEqual({ openWaterEvap: EVAP_ALT });
    expect(patch.model_input_ids).toEqual([EVAP_INPUT.id, EVAP_OTHER_INPUT.id]);

    fireEvent.click(screen.getByRole("link", { name: /Review & submit/ }));
    await waitFor(() => expect(draftChecks).toHaveBeenCalled());
    expect(draftChecks.mock.calls.at(-1)).toEqual([
      dataset.id,
      { ...PARAMETERS, custom_params: { openWaterEvap: EVAP_ALT } },
      [EVAP_INPUT.id, EVAP_OTHER_INPUT.id],
      8,
    ]);
    expect(await screen.findByText(/Other open-water evaporation \(Evaporation F\)/)).toBeTruthy();
    expect(screen.getByText("was: MERRA-2 open-water evaporation")).toBeTruthy();
    const dt = screen.getByText("Model inputs", { selector: "dt" });
    await waitFor(() => expect((dt.parentElement as HTMLElement).textContent).toContain("added by this draft"));
  });

  it("drops the input again, and returns the module to the snapshot's dataset, on Reset", async () => {
    await reach();
    fireEvent.change(screen.getByLabelText("Dataset"), { target: { value: EVAP_ALT } });
    fireEvent.click(await screen.findByRole("button", { name: "Reset Dataset" }));
    await waitFor(() => expect(screen.queryByText(/to this run's model inputs/)).toBeNull());
    expect((screen.getByLabelText("Dataset") as HTMLSelectElement).value).toBe(
      "/wbm/data/climate/evwater/merra2_evwater_dc.init"
    );
    fireEvent.click(screen.getByRole("link", { name: /Review & submit/ }));
    await waitFor(() => expect(draftChecks).toHaveBeenCalled());
    expect(draftChecks.mock.calls.at(-1)).toEqual([dataset.id, PARAMETERS, null, 8]);
  });

  it("still switches the module off", async () => {
    await reach();
    fireEvent.click(screen.getByRole("switch", { name: "Evaporation from Open Water" }));
    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    expect(updateDraft.mock.calls[0][1].parameters.custom_params).toEqual({ openWaterEvap: "" });
    expect(within(document.body).queryByLabelText("Dataset")).toBeNull();
  });
});
