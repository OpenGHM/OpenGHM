import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ActionResult, Job } from "@/lib/jobs/types";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { group } from "@/lib/workspace/radio-test-helpers";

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
  fetchModelInputById: vi.fn(async (id: string) => ({ id, about: { name: "Masks" }, category: "Masks" })),
  fetchModelInputs: vi.fn(async () => ({
    items: [{ id: "6".repeat(64), about: { name: "WBM Ancillary Data: Masks" }, category: "Masks" }],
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
  MASKS_M,
  MASK_OTHER,
  MASK_STATE,
  TABLE_OTHER,
  TABLE_STATE,
  fakeDraft,
  fakeRunoffMaskTree,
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
  code: { name: "wbm", version: "23.9.0", title: "WBM 23.9.0", variables: [] },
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
  basis: { kind: "code", name: "wbm", version: "23.9.0" },
  dataset_title: "WBM 23.9.0",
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
  fetchModelParameters.mockImplementation(async () => ({ ok: true, data: fakeRunoffMaskTree() }));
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


const POLYGON_ID = "Polygon ID raster";
const POLYGON_TABLE = "Polygon attribute file";

/** Source water tracking is a process wherever the tree puts it (here under Outputs): Add a process lists it. */
async function openRunoffMask() {
  window.history.replaceState(null, "", "/workspace/job-1?step=rivers_groundwater");
  render(<DraftWizard job={STORED} ctx={CTX} blockedReason={null} initialStep="rivers_groundwater" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add a process" }));
  fireEvent.click(await screen.findByRole("button", { name: "Add Source water tracking by land area" }));
  return screen.findByRole("group", { name: "Source water tracking by land area" });
}

const addButton = () => screen.getByRole("button", { name: "Add source water tracking by land area" }) as HTMLButtonElement;
/** The radio of a candidate in the card of a field (the cards of the dataset picker). */
const radio = (card: HTMLElement, label: string, name: string) =>
  within(group(card, label)).getByRole("radio", { name }) as HTMLInputElement;
const pick = (card: HTMLElement, label: string, name: string) => fireEvent.click(radio(card, label, name));
const optionsOf = (card: HTMLElement, label: string) =>
  Array.from((within(card).getByLabelText(label) as HTMLSelectElement).options).map((o) => o.textContent);

describe("a new snapshot draft that adds source water tracking by land area", () => {
  it("chooses the polygons once, then the ID and name columns from the header of their table", async () => {
    const card = await openRunoffMask();
    // the columns come from the table, which is not chosen yet
    const idColumn = within(card).getByLabelText("ID column") as HTMLSelectElement;
    expect(idColumn.disabled).toBe(true);
    expect(optionsOf(card, "ID column")).toEqual(["Choose the polygons first"]);
    expect(addButton().disabled).toBe(true);

    // one choice of the pair sets the other
    pick(card, POLYGON_ID, "State mask");
    expect(radio(card, POLYGON_TABLE, "State mask").checked).toBe(true);
    expect((within(card).getByLabelText("ID column") as HTMLSelectElement).disabled).toBe(false);
    expect(optionsOf(card, "ID column")).toEqual(["Choose a column…", "Min", "Max", "red", "green", "blue", "name"]);
    expect(optionsOf(card, "Name column")).toContain("name");
    // Add waits for the columns
    expect(addButton().disabled).toBe(true);
    fireEvent.change(within(card).getByLabelText("ID column"), { target: { value: "Min" } });
    fireEvent.change(within(card).getByLabelText("Name column"), { target: { value: "name" } });
    expect(addButton().disabled).toBe(false);
    fireEvent.click(addButton());

    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    const patch = updateDraft.mock.calls[0][1];
    expect(patch.model_input_ids).toEqual([MASKS_M.id]);
    expect(patch.parameters.custom_params).toEqual({
      "Runoff_mask.maskFile": MASK_STATE,
      "Runoff_mask.attFile": TABLE_STATE,
      "Runoff_mask.colID": "Min",
      "Runoff_mask.colName": "name",
    });
  });

  it("leaves the columns of the old table behind when other polygons are chosen", async () => {
    const card = await openRunoffMask();
    pick(card, POLYGON_ID, "State mask");
    fireEvent.change(within(card).getByLabelText("ID column"), { target: { value: "Min" } });
    fireEvent.change(within(card).getByLabelText("Name column"), { target: { value: "name" } });

    pick(card, POLYGON_TABLE, "Other mask");
    expect(radio(card, POLYGON_ID, "Other mask").checked).toBe(true);
    expect(optionsOf(card, "ID column")).toEqual(["Choose a column…", "ID", "label"]);
    expect((within(card).getByLabelText("ID column") as HTMLSelectElement).value).toBe("");
    expect((within(card).getByLabelText("Name column") as HTMLSelectElement).value).toBe("");
    expect(addButton().disabled).toBe(true);

    fireEvent.change(within(card).getByLabelText("ID column"), { target: { value: "ID" } });
    fireEvent.change(within(card).getByLabelText("Name column"), { target: { value: "label" } });
    fireEvent.click(addButton());
    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    expect(updateDraft.mock.calls[0][1].parameters.custom_params).toEqual({
      "Runoff_mask.maskFile": MASK_OTHER,
      "Runoff_mask.attFile": TABLE_OTHER,
      "Runoff_mask.colID": "ID",
      "Runoff_mask.colName": "label",
    });
  });

  it("writes nothing until Add: the choices are staged on the card, and the Changes tab lists them under Processes, where the process is edited, once added", async () => {
    const card = await openRunoffMask();
    pick(card, POLYGON_ID, "Other mask");
    fireEvent.change(within(card).getByLabelText("ID column"), { target: { value: "ID" } });
    fireEvent.change(within(card).getByLabelText("Name column"), { target: { value: "label" } });
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    fireEvent.click(addButton());
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Changes/ }));
    const dt = await screen.findByText("Processes", { selector: "dt" });
    expect((dt.parentElement as HTMLElement).textContent).toContain("Other mask");
  });
});
