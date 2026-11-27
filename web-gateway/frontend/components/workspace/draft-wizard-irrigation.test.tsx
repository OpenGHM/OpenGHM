import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  fetchModelInputById: vi.fn(async (id: string) => ({ id, about: { name: "Crops C" }, category: "Crops" })),
  fetchModelInputs: vi.fn(async () => ({
    items: [{ id: "7".repeat(64), about: { name: "Crops C" }, category: "Crops" }],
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
  CROPS_C,
  CROP_AREA_INIT,
  CROP_AREA_OTHER_INIT,
  CROP_TABLE_INIT,
  IRR_EFFICIENCY_INIT,
  fakeDraft,
  fakeIrrigationTree,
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

const CTX: DraftContext = {
  dataset: null,
  snapshotState: "found",
  code: { name: "wbm", version: "26.10.0", title: "WBM 26.10.0", variables: [] },
};
const PARAMETERS = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge"],
  custom_params: null,
};
const STORED = fakeDraft("DRAFT", {
  id: "job-1",
  dataset_id: null,
  basis: { kind: "code", name: "wbm", version: "26.10.0" },
  dataset_title: "WBM 26.10.0",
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
  fetchModelParameters.mockImplementation(async () => ({ ok: true, data: fakeIrrigationTree() }));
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

async function openIrrigation() {
  window.history.replaceState(null, "", "/workspace/job-1?step=model");
  render(<DraftWizard job={STORED} ctx={CTX} blockedReason={null} initialStep="model" />);
  const modules = await screen.findByRole("button", { name: /^Modules/ });
  if (modules.getAttribute("aria-expanded") === "false") fireEvent.click(modules);
  fireEvent.click(await screen.findByRole("switch", { name: "Irrigated Crops" }));
}

const optionsOf = (label: string) =>
  Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((o) => o.textContent);

describe("a new snapshot draft that switches Irrigated Crops on with the Crops input it does not list", () => {
  it("offers the crop area and the efficiency as selects of the Crops datasets, and adds the input once", async () => {
    await openIrrigation();
    // the crop area is a select of the datasets (it takes a constant too), the efficiency a select with no constant
    const area = screen.getByLabelText("Crop area fraction") as HTMLSelectElement;
    expect(area.tagName).toBe("SELECT");
    expect(Array.from(area.options).map((o) => o.value)).toEqual(expect.arrayContaining([CROP_AREA_INIT, CROP_AREA_OTHER_INIT]));
    expect(optionsOf("Irrigation efficiency").some((t) => t?.includes("Irrigation efficiency"))).toBe(true);
    expect(optionsOf("Crop parameter file").some((t) => t?.includes("MIRCA2000 average land cover"))).toBe(true);

    fireEvent.change(screen.getByLabelText("Crop parameter file"), { target: { value: CROP_TABLE_INIT } });
    fireEvent.change(area, { target: { value: CROP_AREA_INIT } });
    fireEvent.change(screen.getByLabelText("Irrigation efficiency"), { target: { value: IRR_EFFICIENCY_INIT } });

    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    const patch = updateDraft.mock.calls[0][1];
    // the three choices read one input, which the list gets once
    expect(patch.model_input_ids).toEqual([CROPS_C.id]);
    expect(patch.parameters.custom_params).toEqual({
      "Irrigation.CropAreaFrac": CROP_AREA_INIT,
      "Irrigation.CropParFile": CROP_TABLE_INIT,
      "Irrigation.IrrEfficiency": IRR_EFFICIENCY_INIT,
      landCollapse: "average",
    });

    fireEvent.click(screen.getByRole("link", { name: /Review & submit/ }));
    await waitFor(() => expect(draftChecks).toHaveBeenCalled());
    expect(draftChecks.mock.calls.at(-1)?.[2]).toEqual([CROPS_C.id]);
  });

  it("still takes a constant for the crop area, and links the input for the file alone", async () => {
    await openIrrigation();
    fireEvent.change(screen.getByLabelText("Crop parameter file"), { target: { value: CROP_TABLE_INIT } });
    fireEvent.change(screen.getByLabelText("Crop area fraction, a constant"), { target: { value: "0.5" } });
    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    const patch = updateDraft.mock.calls[0][1];
    expect(patch.model_input_ids).toEqual([CROPS_C.id]);
    expect(patch.parameters.custom_params).toEqual({
      "Irrigation.CropAreaFrac": "0.5", "Irrigation.CropParFile": CROP_TABLE_INIT, landCollapse: "average",
    });
  });

  it("says on the crop parameter file that choosing it sets Land cover aggregation, and sets it", async () => {
    await openIrrigation();
    expect(document.body.textContent).toContain("sets Land cover aggregation to average");
    fireEvent.change(screen.getByLabelText("Crop parameter file"), { target: { value: CROP_TABLE_INIT } });
    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    expect(updateDraft.mock.calls[0][1].parameters.custom_params.landCollapse).toBe("average");
  });
});
