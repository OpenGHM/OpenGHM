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
  fetchModelInputById: vi.fn(async (id: string) => ({
    id,
    about: { name: { a: "Climate A", b: "Climate B", "5": "Soil S" }[id[0]] ?? id },
    category: { a: "Climate", b: "Climate", "5": "Soil" }[id[0]] ?? "",
  })),
  fetchModelInputs: vi.fn(async () => ({
    items: [
      { id: "a".repeat(64), about: { name: "Climate A" }, category: "Climate" },
      { id: "b".repeat(64), about: { name: "Climate B" }, category: "Climate" },
      { id: "5".repeat(64), about: { name: "Soil S" }, category: "Soil" },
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

import type { DraftStep } from "@/lib/workspace/draft-wizard";
import { DraftWizard } from "@/components/workspace/draft-wizard";
import { clearDraftCache } from "@/lib/workspace/draft-cache";
import {
  CLIMATE_A,
  CLIMATE_B,
  PRECIP_B,
  SOIL_S,
  TEMP_B,
  fakeChoiceTree,
  fakeDataset,
  fakeDraft,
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
  uses: { ...fakeDataset().uses, modelInputs: [{ id: CLIMATE_A.id }, { id: SOIL_S.id }] },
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
  fetchModelParameters.mockImplementation(async () => ({ ok: true, data: fakeChoiceTree() }));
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

function open(step: DraftStep = "climate") {
  window.history.replaceState(null, "", `/workspace/job-1?step=${step}`);
  return render(<DraftWizard job={STORED} ctx={FOUND} blockedReason={null} initialStep={step} />);
}

async function choosePrecipB() {
  fireEvent.click(await screen.findByRole("button", { name: "Change Precipitation" }));
  const sheet = await screen.findByRole("dialog");
  fireEvent.click(within(within(sheet).getByRole("region", { name: "Climate B" })).getByRole("radio"));
  fireEvent.click(within(sheet).getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
}

const section = (id: string) => document.getElementById(`draft-section-${id}`) as HTMLElement;
const toChanges = () => fireEvent.click(screen.getByRole("tab", { name: /Changes/ }));

describe("the wizard with the datasets on the steps of their own processes", () => {
  it("shows a skeleton while the tree loads, then the climate forcing as rows of its own on Climate", async () => {
    let resolve: (value: unknown) => void = () => {};
    fetchModelParameters.mockImplementation(() => new Promise((r) => (resolve = r)));
    open();
    // every section of the page that draws the tree shows its own skeleton
    expect(within(section("climate")).getByText("Loading the parameters…")).toBeTruthy();
    resolve({ ok: true, data: fakeChoiceTree() });
    expect(await within(section("climate")).findByRole("button", { name: "Change Precipitation" })).toBeTruthy();
    expect(within(section("climate")).queryByText("Loading the parameters…")).toBeNull();
    expect(within(section("climate")).getByRole("button", { name: "Change Air temperature" })).toBeTruthy();
  });

  it("chooses a soil dataset on its own row on Land surface and soil, and no climate dataset there", async () => {
    open("land");
    expect(await within(section("land")).findByRole("button", { name: "Change Soil water" })).toBeTruthy();
    expect(within(section("land")).queryByRole("button", { name: "Change Precipitation" })).toBeNull();
    // every dataset is chosen in one place, its row: no Data step to send the choice to
    expect(screen.queryByText(/Chosen on the Data step/)).toBeNull();
  });

  it("previews the list: a chosen dataset adds its input, for the checks and for the save", async () => {
    open();
    await choosePrecipB();

    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    const patch = updateDraft.mock.calls[0][1];
    expect(patch.model_input_ids).toEqual([CLIMATE_A.id, SOIL_S.id, CLIMATE_B.id]);
    expect(patch.parameters.custom_params).toEqual({ "MT_Precip.Primary": PRECIP_B });

    // The checks ask the rules about the same list, before and after the save alike, and the Changes tab says what the list is
    toChanges();
    await waitFor(() => expect(draftChecks).toHaveBeenCalled());
    expect(draftChecks.mock.calls.at(-1)).toEqual([
      dataset.id,
      { ...PARAMETERS, custom_params: { "MT_Precip.Primary": PRECIP_B } },
      [CLIMATE_A.id, SOIL_S.id, CLIMATE_B.id],
      8,
    ]);
    expect(await screen.findByText(/builds its own spool and takes longer/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Model inputs \(/ }));
    expect(screen.getAllByText(/added by this draft/).length).toBeGreaterThan(0);
  });

  it("lists the change and the other model inputs on the Changes tab", async () => {
    open();
    await choosePrecipB();
    toChanges();
    expect(await screen.findByText(/B precipitation \(Climate B\)/)).toBeTruthy();
    expect(screen.getByText("was: A precipitation")).toBeTruthy();
    // the change is on the line of the step that holds it
    expect(screen.getByText("Climate", { selector: "dt" })).toBeTruthy();
    const dt = screen.getByText("Model inputs", { selector: "dt" });
    await waitFor(() => expect(within(dt.parentElement as HTMLElement).getByText(/Climate B/)).toBeTruthy());
    expect((dt.parentElement as HTMLElement).textContent).toContain("added by this draft");
  });

  it("drops the input again when the choice is taken back", async () => {
    open();
    await choosePrecipB();
    fireEvent.click(await screen.findByRole("button", { name: "Reset Precipitation" }));
    toChanges();
    await waitFor(() => expect(draftChecks).toHaveBeenCalled());
    expect(draftChecks.mock.calls.at(-1)).toEqual([dataset.id, PARAMETERS, null, 8]);
    expect(screen.queryByText(/builds its own spool/)).toBeNull();
  });

  it("swaps an input on the Changes tab: the fields follow, the tree is asked about the new list, and the save sends it", async () => {
    open("review");
    toChanges();
    fireEvent.click(await screen.findByRole("button", { name: /^Model inputs \(/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Use Climate B for Climate" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Back to Climate A" })).toBeTruthy());
    await waitFor(() =>
      expect(fetchModelParameters).toHaveBeenCalledWith(dataset.id, [CLIMATE_B.id, SOIL_S.id])
    );
    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    const patch = updateDraft.mock.calls[0][1];
    expect(patch.model_input_ids).toEqual([CLIMATE_B.id, SOIL_S.id]);
    expect(patch.parameters.custom_params).toEqual({ "MT_Precip.Primary": PRECIP_B, "MT_airT.Primary": TEMP_B });
  });
});
