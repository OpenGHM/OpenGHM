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
  fetchModelInputById: vi.fn(async (id: string) => ({ id, about: { name: "Hydro H" }, category: "Hydroinfrastructure" })),
  fetchModelInputs: vi.fn(async () => ({
    items: [{ id: "8".repeat(64), about: { name: "Hydro H" }, category: "Hydroinfrastructure" }],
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
import { DAMS_INIT, HYDRO_H, fakeDraft, fakeReservoirsTree } from "@/lib/workspace/fixtures";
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
  fetchModelParameters.mockImplementation(async () => ({ ok: true, data: fakeReservoirsTree() }));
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

describe("a new snapshot draft that switches Reservoirs on with the dam descriptor of an input it does not list", () => {
  it("chooses the descriptor, writes the key as its path and adds the input once", async () => {
    window.history.replaceState(null, "", "/workspace/job-1?step=model");
    render(<DraftWizard job={STORED} ctx={CTX} blockedReason={null} initialStep="model" />);
    const modules = await screen.findByRole("button", { name: /^Modules/ });
    if (modules.getAttribute("aria-expanded") === "false") fireEvent.click(modules);
    fireEvent.click(await screen.findByRole("switch", { name: "Reservoirs" }));
    const select = screen.getByLabelText("Reservoirs data") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toContain(DAMS_INIT);
    fireEvent.change(select, { target: { value: DAMS_INIT } });

    fireEvent.click(screen.getAllByRole("button", { name: /Save draft/ })[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalled());
    const patch = updateDraft.mock.calls[0][1];
    expect(patch.model_input_ids).toEqual([HYDRO_H.id]);
    // exactly the key the UNH init uses: the module's key holds the descriptor's path; no setting is written beside it
    expect(patch.parameters.custom_params).toEqual({ Reservoirs: DAMS_INIT });

    fireEvent.click(screen.getByRole("link", { name: /Review & submit/ }));
    await waitFor(() => expect(draftChecks).toHaveBeenCalled());
    expect(draftChecks.mock.calls.at(-1)?.[2]).toEqual([HYDRO_H.id]);
  });
});
