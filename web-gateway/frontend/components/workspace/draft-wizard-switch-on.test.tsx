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
const GLACIERS = { id: "9".repeat(64), name: "WBM Ancillary Data: Glaciers", category: "Glaciers" };
vi.mock("@/lib/repository/actions", () => ({
  fetchModelInputById: vi.fn(async (id: string) => ({ id, about: { name: "Glaciers" }, category: "Glaciers" })),
  fetchModelInputs: vi.fn(async () => ({
    items: [{ id: "9".repeat(64), about: { name: "WBM Ancillary Data: Glaciers" }, category: "Glaciers" }],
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
import { fakeDraft, fakeSwitchOnTree } from "@/lib/workspace/fixtures";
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

const MELT = "/wbm/data_init/glaciers/discharge_m.init";
const AREA = "/wbm/data_init/glaciers/area_1km.init";

/** The switch-on tree with the Glaciers datasets coming from an input the draft does not link, as the backend serves them. */
function glacierTree() {
  const tree = fakeSwitchOnTree();
  const group = tree.groups[0];
  if (group.kind !== "group") throw new Error("the fixture starts with a group");
  const glaciers = group.children.find((n) => n.kind === "module" && n.path === "Glaciers");
  if (glaciers?.kind !== "module") throw new Error("the fixture has Glaciers");
  for (const child of glaciers.children) {
    if (child.kind !== "field") continue;
    child.candidates = (child.candidates ?? []).map((c) => ({
      ...c, model_input: GLACIERS, subcategory: "Glacier runoff", temporal_coverage: null, current: false, linked: false,
    }));
  }
  return tree;
}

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
  fetchModelParameters.mockImplementation(async () => ({ ok: true, data: glacierTree() }));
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

describe("a code-basis draft that adds a process with datasets of an input it does not list", () => {
  it("adds that input to the list the checks, the save and the Changes tab use", async () => {
    window.history.replaceState(null, "", "/workspace/job-1?step=rivers_groundwater");
    render(<DraftWizard job={STORED} ctx={CTX} blockedReason={null} initialStep="rivers_groundwater" />);
    // the glaciers are a process wherever the tree puts them (here under Land): Add a process lists them
    fireEvent.click(await screen.findByRole("button", { name: "Add a process" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add Runoff from Glaciated Areas" }));
    const card = await screen.findByRole("group", { name: "Runoff from Glaciated Areas" });
    // each dataset has one candidate WBM can read (the other is disabled): both are given, and Add is on at once
    expect(within(card).getAllByText("The only one published")).toHaveLength(2);
    expect(within(card).getByText("Glacier area fraction, 1 km")).toBeTruthy();
    const add = within(card).getByRole("button", { name: "Add runoff from glaciated areas" }) as HTMLButtonElement;
    expect(add.disabled).toBe(false);
    fireEvent.click(add);

    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    const patch = updateDraft.mock.calls[0][1];
    expect(patch.model_input_ids).toEqual([GLACIERS.id]);
    expect(patch.parameters.custom_params).toEqual({ "Glaciers.glMelt": MELT, "Glaciers.glArea": AREA });

    await waitFor(() => expect(draftChecks.mock.calls.at(-1)?.[2]).toEqual([GLACIERS.id]));
    fireEvent.click(screen.getByRole("tab", { name: /Changes/ }));
    const dt = await screen.findByText("Model inputs", { selector: "dt" });
    await waitFor(() => expect((dt.parentElement as HTMLElement).textContent).toContain("Chosen for this draft"));
    expect((dt.parentElement as HTMLElement).textContent).toContain("Glaciers (Glaciers) · added by this draft");
  });
});
