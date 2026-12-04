import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { choose as pick, chosen, group, values } from "@/lib/workspace/radio-test-helpers";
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
  startTestRun: vi.fn(),
  cancelTestRun: vi.fn(),
  fetchTestRunLog: vi.fn(),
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

/** Add a process opens the drawer of every process; Add on Irrigated Crops opens its card in place. */
async function openIrrigation() {
  window.history.replaceState(null, "", "/workspace/job-1?step=rivers_groundwater");
  render(<DraftWizard job={STORED} ctx={CTX} blockedReason={null} initialStep="rivers_groundwater" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add a process" }));
  fireEvent.click(await screen.findByRole("button", { name: "Add Irrigated Crops" }));
  return screen.findByRole("group", { name: "Irrigated Crops" });
}

const addButton = () => screen.getByRole("button", { name: "Add irrigated crops" }) as HTMLButtonElement;

describe("a new snapshot draft that adds Irrigated Crops with the Crops input it does not list", () => {
  it("fills in the file that is the only one, offers the crop area as a select of the Crops datasets, and adds the input once", async () => {
    const card = await openIrrigation();
    // the crop area is a select of the datasets (it takes a constant too), and is still to be chosen
    const area = group(card, "Crop area fraction");
    expect(within(area).queryByRole("combobox")).toBeNull();
    const radios = within(area).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.length).toBeGreaterThanOrEqual(3); // the datasets, and a constant
    expect(radios.every((r) => !r.checked)).toBe(true);
    expect(within(area).getByRole("radio", { name: "A constant" })).toBeTruthy();
    // the crop parameter file has one candidate: it is filled in, and said so
    expect(within(card).getByText("MIRCA2000 average land cover (crop) parameters")).toBeTruthy();
    expect(within(card).getByText("The only one published")).toBeTruthy();
    expect(within(card).queryByLabelText("Crop parameter file")).toBeNull();
    // Add waits for the crop area, and says which
    expect(addButton().disabled).toBe(true);
    expect(within(card).getByRole("status").textContent).toBe("Choose crop area fraction to add it.");

    fireEvent.click(within(area).getByRole("radio", { name: "MIRCA2000 crop area as fraction of cell area" }));
    expect(addButton().disabled).toBe(false);
    // nothing is written until Add
    expect(updateDraft).not.toHaveBeenCalled();
    fireEvent.click(addButton());
    expect(await screen.findByRole("button", { name: "Switch off Irrigated Crops" })).toBeTruthy();

    // the efficiency is optional: it is chosen in the process's own drawer
    fireEvent.click(screen.getByRole("button", { name: "Edit Irrigated Crops" }));
    const dialog = await screen.findByRole("dialog", { name: "Irrigated Crops" });
    expect(values(dialog, "Irrigation efficiency")).toContain(IRR_EFFICIENCY_INIT);
    expect(chosen(dialog, "Irrigation efficiency")).toBe("");
    pick(dialog, "Irrigation efficiency", IRR_EFFICIENCY_INIT);
    fireEvent.click(within(dialog).getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));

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

    await waitFor(() => expect(draftChecks.mock.calls.at(-1)?.[2]).toEqual([CROPS_C.id]));
  });

  it("still takes a constant for the crop area, and links the input for the file alone", async () => {
    const card = await openIrrigation();
    fireEvent.change(within(group(card, "Crop area fraction")).getByLabelText("Crop area fraction, a constant"), { target: { value: "0.5" } });
    fireEvent.click(addButton());
    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    const patch = updateDraft.mock.calls[0][1];
    expect(patch.model_input_ids).toEqual([CROPS_C.id]);
    expect(patch.parameters.custom_params).toEqual({
      "Irrigation.CropAreaFrac": "0.5", "Irrigation.CropParFile": CROP_TABLE_INIT, landCollapse: "average",
    });
  });

  it("says that the crop parameter file sets Land cover aggregation, and sets it", async () => {
    const card = await openIrrigation();
    expect(card.textContent).toContain("Also set: land cover aggregation to average");
    fireEvent.change(within(group(card, "Crop area fraction")).getByLabelText("Crop area fraction, a constant"), { target: { value: "0.5" } });
    fireEvent.click(addButton());
    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    expect(updateDraft.mock.calls[0][1].parameters.custom_params.landCollapse).toBe("average");
  });

  it("changes nothing when the card is cancelled, and offers Add again", async () => {
    const card = await openIrrigation();
    fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Irrigated Crops" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add Irrigated Crops" })).toBeTruthy();
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });
});
