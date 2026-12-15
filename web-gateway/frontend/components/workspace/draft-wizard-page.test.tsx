import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { DraftContext } from "@/lib/workspace/draft-state";

const { updateDraft, fetchJob, draftChecks, fetchModelParameters, initPreview, push, replace, refresh } = vi.hoisted(() => ({
  updateDraft: vi.fn(),
  fetchJob: vi.fn(),
  draftChecks: vi.fn(),
  fetchModelParameters: vi.fn(),
  initPreview: vi.fn(),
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
  initPreview,
  publishedAnswer: vi.fn(() => new Promise(() => {})),
  deriveDraft: vi.fn(),
  deleteDraft: vi.fn(),
  duplicateDraft: vi.fn(),
}));
vi.mock("@/lib/workspace/use-published-answer", () => ({
  usePublishedAnswer: () => ({ state: { status: "none" }, refresh: () => {} }),
}));
vi.mock("@/lib/repository/actions", () => ({
  fetchModelInputById: vi.fn(async () => null),
  fetchModelInputs: vi.fn(async () => ({ items: [] })),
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
import { fakeDraft, fakeModelParameters } from "@/lib/workspace/fixtures";
import { allFields } from "@/lib/workspace/model-parameters";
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

const CODE_CTX: DraftContext = {
  dataset: null,
  snapshotState: "found",
  code: { name: "wbm", version: "23.9.0", title: "WBM 23.9.0", variables: [] },
};
const STORED = fakeDraft("DRAFT", {
  id: "job-1",
  dataset_id: null,
  basis: { kind: "code", name: "wbm", version: "23.9.0" },
  dataset_title: "WBM 23.9.0",
  updated_at: "2026-10-01T12:00:00.000Z",
  parameters: {
    temporal_range_start: "",
    temporal_range_end: "",
    spatial_domain: null,
    variables: [],
    custom_params: null,
  },
  slurm_config: { cores: 8 },
});
const MISSING = (path: string, message: string) => ({ rule: "required_input", level: "error" as const, message, paths: [path] });

const PREVIEW = {
  version: "23.9.0",
  base: "empty",
  file: null,
  changed: 2,
  lines: [
    { no: null, kind: "add", text: "{", gateway: false },
    { no: null, kind: "add", text: "  ID => 'draft',", gateway: true },
    { no: null, kind: "add", text: "}", gateway: false },
  ],
};

beforeEach(() => {
  clearDraftCache();
  forgetModelParameters();
  forgetInputCatalogue();
  for (const m of [updateDraft, fetchJob, draftChecks, fetchModelParameters, initPreview, push, replace, refresh]) m.mockReset();
  draftChecks.mockResolvedValue({
    ok: true,
    data: {
      errors: [MISSING("Network", "Choose a river network: WBM cannot run without one."), MISSING("MT_Precip.Primary", "Choose a precipitation dataset.")],
      warnings: [],
      files_checked: true,
    },
  });
  fetchModelParameters.mockImplementation(async () => ({ ok: true, data: fakeModelParameters() }));
  initPreview.mockResolvedValue({ ok: true, data: PREVIEW });
  fetchJob.mockResolvedValue({ ok: true, data: STORED });
});
afterEach(() => {
  cleanup();
  document.body.style.pointerEvents = "";
});

function page() {
  window.history.replaceState(null, "", "/workspace/job-1");
  render(<DraftWizard job={STORED} ctx={CODE_CTX} blockedReason={null} initialStep={null} />);
}

describe("the settings page: essentials", () => {
  it("counts what a draft from a WBM code version still lacks, and offers the next one", async () => {
    page();
    expect(await screen.findByRole("heading", { name: /essentials left/ })).toBeTruthy();
    // the region and the precipitation are missing, the air temperature, soil and rooting depth are not reported by this check,
    // and no variables are chosen: the banner counts what the checklist and the variables say
    expect(screen.getByRole("button", { name: "Continue: region" })).toBeTruthy();
  });
});

describe("the settings page: the search", () => {
  it("opens with Ctrl+K from the page and with the band's button, and finds a setting by its init key", async () => {
    page();
    await screen.findByRole("heading", { name: /essentials left/ });
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    const box = await screen.findByRole("combobox", { name: "Search settings or init keys" });
    fireEvent.change(box, { target: { value: "wbmParam.alpha" } });
    expect(within(screen.getByRole("listbox")).getByRole("option", { name: /Soil moisture drying coefficient/ })).toBeTruthy();
    fireEvent.keyDown(box, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Search settings or init keys" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Search settings or init keys/ }));
    expect(await screen.findByRole("combobox", { name: "Search settings or init keys" })).toBeTruthy();
  });

  it("shows the row of an advanced parameter once it is picked, which Show advanced would otherwise hide", async () => {
    const tree = fakeModelParameters();
    allFields(tree.groups).find((f) => f.path === "wbmParam.Infiltration")!.tier = "advanced";
    fetchModelParameters.mockImplementation(async () => ({ ok: true, data: tree }));
    page();
    await screen.findByRole("heading", { name: /essentials left/ });
    expect(document.querySelector('[data-setting-row="wbmParam.Infiltration"]')).toBeNull();
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    const box = await screen.findByRole("combobox", { name: "Search settings or init keys" });
    fireEvent.change(box, { target: { value: "Infiltration method" } });
    fireEvent.click(within(screen.getByRole("listbox")).getByRole("option", { name: /Infiltration method/ }));
    await waitFor(() => expect(document.querySelector('[data-setting-row="wbmParam.Infiltration"]')).not.toBeNull());
  });

  it("has no search or filter bar of its own in a section", async () => {
    page();
    await screen.findByRole("heading", { name: /essentials left/ });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("group", { name: "Show parameters" })).toBeNull();
  });

  it("has no Show advanced switch", async () => {
    page();
    await screen.findByRole("heading", { name: /essentials left/ });
    expect(screen.queryAllByRole("switch", { name: /Show advanced/ })).toHaveLength(0);
  });
});

describe("the settings page: the Init file tab", () => {
  it("asks for the init only when the tab is opened, and shows it", async () => {
    page();
    await screen.findByRole("heading", { name: /essentials left/ });
    expect(initPreview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: /Init file/ }));
    expect(await screen.findByRole("region", { name: "Init file" })).toBeTruthy();
    expect(initPreview).toHaveBeenCalledTimes(1);
    expect(initPreview.mock.calls[0][0]).toBe("code:wbm:23.9.0");
    expect(screen.getByText("set by the gateway")).toBeTruthy();
    // the settings are still there for when the tab comes back
    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.getByRole("tabpanel", { name: "Settings" }).hasAttribute("hidden")).toBe(false);
  });
});

describe("the settings page: the name in the band", () => {
  it("shows the name typed in the rename box as the title", async () => {
    page();
    await screen.findByRole("heading", { name: /essentials left/ });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name of the snapshot draft" }), { target: { value: "My baseline" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Name of the snapshot draft" }), { key: "Enter" });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("My baseline");
  });
});
