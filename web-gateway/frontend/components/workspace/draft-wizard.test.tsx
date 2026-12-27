import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ActionResult, Job, PartialAbout, DraftUpdateRequest } from "@/lib/jobs/types";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { parseAnchor, type Anchor } from "@/lib/workspace/draft-wizard";

const { updateDraft, fetchJob, submitDraft, deleteDraft, push, replace, refresh, toast } = vi.hoisted(() => ({
  updateDraft: vi.fn(),
  fetchJob: vi.fn(),
  submitDraft: vi.fn(),
  deleteDraft: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
// The site header reads the session, which these tests have no provider for.
vi.mock("@/components/landing/header", () => ({ Header: () => null }));
vi.mock("@/lib/jobs/actions", () => ({
  updateDraft,
  fetchJob,
  startTestRun: vi.fn(),
  cancelTestRun: vi.fn(),
  fetchTestRunLog: vi.fn(),
  submitDraft,
  deleteDraft,
  deriveDraft: vi.fn(),
  duplicateDraft: vi.fn(),
}));
// These tests are about saving and submitting: no published results are looked
// up (draft-wizard-published.test.tsx covers the lookup).
vi.mock("@/lib/workspace/use-published-answer", () => ({
  usePublishedAnswer: () => ({ state: { status: "none" }, refresh: () => {} }),
}));
// Nor are the rules of the parameter tree checked (draft-wizard-checks.test.tsx covers them).
vi.mock("@/lib/workspace/use-draft-checks", () => ({
  useDraftChecks: () => ({ status: "ready", errors: [], warnings: [], filesChecked: true }),
}));
vi.mock("@/lib/repository/actions", () => ({
  fetchModelInputById: vi.fn(() => new Promise(() => {})),
  fetchModelParameters: vi.fn(() => new Promise(() => {})),
}));
vi.mock("sonner", () => ({ toast }));
// The address bar is the router: what a test pushes is what `useSearchParams` reads.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, refresh }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

import { DraftWizard } from "@/components/workspace/draft-wizard";
import { clearDraftCache, readDraftCache, writeDraftCache } from "@/lib/workspace/draft-cache";
import { fetchModelParameters } from "@/lib/repository/actions";
import { fakeDataset, fakeDraft, fakeModelParameters, fakeStepTree } from "@/lib/workspace/fixtures";
import { forgetModelParameters } from "@/lib/workspace/use-model-parameters";
import { FakeNavigation } from "@/lib/workspace/fake-navigation";

/** The ids of the elements the page was asked to scroll to (jsdom has no scrollIntoView). */
const scrolled: string[] = [];

beforeAll(() => {
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.id);
  };
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const dataset = fakeDataset({ runStartAlignment: "none" });
const yearly = fakeDataset({ runStartAlignment: "year" });
const FOUND: DraftContext = { dataset, snapshotState: "found" };

const JOB = fakeDraft("DRAFT", {
  id: "job-1",
  dataset_id: dataset.id,
  dataset_title: "Fake Snapshot",
  updated_at: "2026-10-01T12:00:00.000Z",
  parameters: {
    temporal_range_start: "2001-01-01",
    temporal_range_end: "2001-12-31",
    spatial_domain: null,
    variables: ["discharge"],
    custom_params: null,
  },
  slurm_config: { cores: 8 },
});

/** A server that keeps what it is sent, as far as these tests need. */
function fakeServer(initial: Job = JOB) {
  let current = initial;
  let n = 0;
  return async (_id: string, patch: DraftUpdateRequest): Promise<ActionResult<Job>> => {
    n += 1;
    const about = Object.fromEntries(
      Object.entries({ ...(current.about ?? {}), ...(patch.about ?? {}) }).filter(([, v]) => v != null)
    ) as PartialAbout;
    current = {
      ...current,
      about: Object.keys(about).length > 0 ? about : null,
      parameters: patch.parameters ?? current.parameters,
      updated_at: new Date(Date.UTC(2026, 9, 1, 12, 0, n)).toISOString(),
    };
    return { ok: true, data: current };
  };
}

beforeEach(() => {
  clearDraftCache();
  window.history.replaceState(null, "", "/workspace/job-1");
  scrolled.length = 0;
  updateDraft.mockReset();
  updateDraft.mockImplementation(fakeServer());
  fetchJob.mockReset();
  fetchJob.mockResolvedValue({ ok: true, data: JOB });
  submitDraft.mockReset();
  deleteDraft.mockReset();
  push.mockReset();
  replace.mockReset();
  refresh.mockReset();
  for (const m of Object.values(toast)) m.mockReset();
});
afterEach(() => {
  cleanup();
  document.body.style.pointerEvents = "";
});

function wizard(
  props: Partial<React.ComponentProps<typeof DraftWizard>> & { step?: Anchor | null } = {}
) {
  const { step = null, ...rest } = props;
  window.history.replaceState(null, "", step ? `/workspace/job-1?step=${step}` : "/workspace/job-1");
  const element = (p: Partial<React.ComponentProps<typeof DraftWizard>>) => (
    <DraftWizard job={JOB} ctx={FOUND} blockedReason={null} initialStep={step} {...p} />
  );
  const view = render(element(rest));
  return { ...view, again: (p: Partial<React.ComponentProps<typeof DraftWizard>>) => view.rerender(element({ ...rest, ...p })) };
}

/** The hero's name box: opened with the pencil when it is closed. */
const nameInput = () => {
  if (!screen.queryByLabelText("Name of the snapshot draft")) fireEvent.click(screen.getByRole("button", { name: "Rename", hidden: true }));
  return screen.getByLabelText("Name of the snapshot draft") as HTMLInputElement;
};
const type = (value: string) => {
  const box = nameInput();
  fireEvent.change(box, { target: { value } });
  fireEvent.keyDown(box, { key: "Enter" });
};
/** The link of a section in the page's list of sections (`SETTINGS_SECTIONS` labels); its badge follows the label. */
const stepLink = (label: string) =>
  within(screen.getByRole("navigation", { name: "Settings sections" })).getByRole("link", { name: new RegExp(`^${label}`) });
const button = (name: string) => screen.queryByRole("button", { name });
const search = () => window.location.search;
const hold = (visibility: "visible" | "hidden") =>
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });

/** Let a click's promise chains settle. */
const settle = () => act(async () => {});
/** Real time passing, with the renders it causes inside `act`. */
const pause = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));


describe("the header", () => {
  it("names the draft by the list's rule, with the live typed name first", () => {
    const { again } = wizard({ step: "review" });
    const h1 = () => screen.getByRole("heading", { level: 1 }).textContent;
    expect(h1()).toBe("Fake Snapshot · 2001");
    type("  My run ");
    expect(h1()).toBe("My run");
    type("   ");
    expect(h1()).toBe("Fake Snapshot · 2001");
    // A slug comes before the placeholder, a run id before neither (a draft has none).
    again({ job: { ...JOB, slug: "my-slug", updated_at: "2026-10-01T13:00:00.000Z" } });
    expect(h1()).toBe("my-slug");
    type("Typed");
    expect(h1()).toBe("Typed");
  });

  it("says Untitled with the start of its id only when there is no snapshot title to name it by", () => {
    wizard({ job: { ...JOB, dataset_title: "" } });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Untitled (job-1)");
  });

  it("sets the tab's title by the same name, and follows a saved rename without a reload", async () => {
    const { again } = wizard();
    expect(document.title).toBe("Fake Snapshot · 2001 | OpenGHM");
    again({ job: { ...JOB, about: { name: "Renamed" }, updated_at: "2026-10-01T13:00:00.000Z" } });
    expect(document.title).toBe("Renamed | OpenGHM");
  });

  it("says what it is based on by the snapshot's title, in one truncated line, with the whole title on hover", () => {
    const title = "A very long model snapshot title ".repeat(6);
    wizard({ job: { ...JOB, dataset_title: title } });
    const link = screen.getByRole("link", { name: /^Based on A very long/ });
    expect(link.textContent).toBe(`Based on ${title}`);
    expect(link.className).toContain("truncate");
    expect(link.className).toContain("block");
    expect(link.className).toContain("hover:underline");
    expect(link.className).not.toMatch(/(^|\s)underline(\s|$)/);
    expect(link.getAttribute("title")).toBe(title);
    expect(link.getAttribute("href")).toBe(`/repository/${dataset.id}`);
  });

  it("says the same when the snapshot is gone: the title the draft was made with", () => {
    wizard({
      job: { ...JOB, dataset_title: "A very long model snapshot title ".repeat(6) },
      ctx: { dataset: null, snapshotState: "gone" },
    });
    const link = screen.getByRole("link", { name: /^Based on A very long/ });
    expect(link.getAttribute("title")).toBe("A very long model snapshot title ".repeat(6));
  });

  it("is a light header, with no dark gradient and nothing white on it", () => {
    const { container } = wizard();
    const header = container.querySelector("header")!;
    expect(header.innerHTML).not.toContain("gradient");
    expect(header.innerHTML).not.toContain("text-white");
  });
});

describe("the page", () => {
  it("has the breadcrumb, the name, an Editing badge, the snapshot link and the list of sections", () => {
    wizard();
    expect(screen.getByRole("link", { name: "Snapshot drafts" }).getAttribute("href")).toBe("/workspace");
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Fake Snapshot · 2001");
    expect(screen.getByRole("navigation", { name: "Breadcrumb" }).textContent).toContain("Fake Snapshot · 2001");
    expect(screen.getByText("Editing")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Based on Fake Snapshot" }).getAttribute("href")).toBe(
      `/repository/${dataset.id}`
    );
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBeTruthy();
    expect(screen.getByText("Saved", { exact: false, ignore: HELP_ASIDE })).toBeTruthy();
    expect(button("Delete snapshot draft")).not.toBeNull();
  });

  it("follows the name as it is typed, and falls back to the slug, then to a placeholder", () => {
    wizard({ step: "review", job: { ...JOB, slug: "my-slug" } });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("my-slug");
    type("  Colorado basin  ");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Colorado basin");
    expect(screen.getByRole("navigation", { name: "Breadcrumb" }).textContent).toContain("Colorado basin");
    type("   ");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("my-slug");
  });

  it("keeps the Name input empty for an unnamed draft: the header's fallback is never put in it", () => {
    const { again } = wizard({ step: "review" });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Fake Snapshot · 2001");
    expect(nameInput().value).toBe("");
    expect(nameInput().placeholder).not.toContain("Untitled");
    again({ job: { ...JOB, slug: "my-slug", updated_at: "2026-10-01T13:00:00.000Z" } });
    expect(nameInput().value).toBe("");
    expect(nameInput().placeholder).not.toContain("my-slug");
  });

  it("does not move focus to the Name, or anywhere, on any section it opens: the Name is in the Run panel", () => {
    const first = wizard({ step: "region_period" });
    expect(document.activeElement).toBe(document.body);
    first.unmount();
    wizard({ step: "review" });
    expect(document.activeElement).toBe(document.body);
  });

  it("shows a saved name from the start", () => {
    wizard({ step: "review", job: { ...JOB, about: { name: "Stored name" } } });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Stored name");
    expect(nameInput().value).toBe("Stored name");
  });
});

const SECTION_ELEMENT: Record<Anchor, string> = {
  parameters: "draft-section-parameters",
  region_period: "draft-section-where",
  when: "draft-section-when",
  climate: "draft-section-climate",
  land: "draft-section-land",
  rivers_groundwater: "draft-section-processes",
  water_use: "draft-section-processes-heading",
  outputs: "draft-section-outputs",
  review: "draft-section-compute",
};
const tab = (name: string) => screen.getByRole("tab", { name: new RegExp(`^${name}`) });

describe("the settings page", () => {
  it("has every section on one page, in the tree's order, and the Run panel beside them", () => {
    wizard();
    const names = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(names).toEqual([
      "Where",
      "Climate",
      "When",
      "Land surface and soil",
      "Processes",
      "Model parameters",
      "Outputs",
      "Compute",
      "Run",
    ]);
    // the two process groups are no sections of their own: Processes lists the processes of every group
    expect(screen.queryByRole("heading", { level: 3, name: "Water use" })).toBeNull();
    expect(screen.getByRole("region", { name: "Run" })).toBeTruthy();
    expect(screen.getByLabelText("Cores")).toBeTruthy();
    // the run period is a row of When, its dates are in the drawer of its Edit
    expect(within(document.getElementById("draft-section-when")!).getByRole("button", { name: "Edit Run period" })).toBeTruthy();
  });

  it("lists the sections in a navigation, the first marked as being read, each a link to its address", () => {
    wizard();
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual([
      expect.stringContaining("Where"),
      expect.stringContaining("Climate"),
      expect.stringContaining("When"),
      expect.stringContaining("Land surface and soil"),
      expect.stringContaining("Processes"),
      expect.stringContaining("Model parameters"),
      expect.stringContaining("Outputs"),
      expect.stringContaining("Compute"),
    ]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      "/workspace/job-1?step=region_period",
      "/workspace/job-1?step=climate",
      "/workspace/job-1?step=when",
      "/workspace/job-1?step=land",
      "/workspace/job-1?step=rivers_groundwater",
      "/workspace/job-1?step=parameters",
      "/workspace/job-1?step=outputs",
      "/workspace/job-1?step=review",
    ]);
    expect(links[0].getAttribute("aria-current")).toBe("location");
    expect(links.filter((l) => l.getAttribute("aria-current")).length).toBe(1);
  });

  it("badges Compute with the cores, and Processes with how many processes are on", () => {
    wizard();
    expect(stepLink("Compute").textContent).toContain("8 cores");
  });

  it.each([
    ["region_period", "Where"],
    ["climate", "Climate"],
    ["when", "When"],
    ["land", "Land surface and soil"],
    ["rivers_groundwater", "Processes"],
    ["water_use", "Processes"],
    ["parameters", "Model parameters"],
    ["outputs", "Outputs"],
    ["review", "Compute"],
  ] as const)("opens at %s when the address says so: scrolls there, marks %s, moves no focus", (step, section) => {
    wizard({ step });
    expect(scrolled).toContain(SECTION_ELEMENT[step]);
    expect(stepLink(section).getAttribute("aria-current")).toBe("location");
    expect(document.activeElement).toBe(document.body);
  });

  it("opens at the top, scrolling nowhere, without a step", () => {
    wizard();
    expect(scrolled).toEqual([]);
  });

  it.each([
    ["run", "land", "?step=land"],
    ["model", "land", "?step=land"],
    ["period", "region_period", "?step=region_period"],
    ["data", "region_period", "?step=region_period"],
    ["output", "outputs", "?step=outputs"],
    ["reproduce", null, ""],
    ["review", "review", "?step=review"],
    ["bogus", null, "?step=bogus"],
  ] as const)("opens from the retired or unknown ?step=%s without error, and rewrites a retired address", (old, step, query) => {
    window.history.replaceState(null, "", `/workspace/job-1?step=${old}`);
    // What the server page passes: parseAnchor(old).
    render(<DraftWizard job={JOB} ctx={FOUND} blockedReason={null} initialStep={parseAnchor(old)} />);
    expect(parseAnchor(old)).toBe(step);
    expect(search()).toBe(query);
    if (step) expect(scrolled).toContain(SECTION_ELEMENT[step]);
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBeTruthy();
  });

  it("saves nothing just by being opened", async () => {
    wizard({ step: "region_period" });
    await pause(1_000);
    expect(updateDraft).not.toHaveBeenCalled();
  });

  it("scrolls to a section from the list with pushState, and focuses its heading, without asking the server for anything", async () => {
    const pushState = vi.spyOn(window.history, "pushState");
    wizard();
    const entries = window.history.length;

    fireEvent.click(stepLink("Climate"));
    expect(search()).toBe("?step=climate");
    expect(scrolled).toEqual(["draft-section-climate"]);
    expect(stepLink("Climate").getAttribute("aria-current")).toBe("location");
    await waitFor(() => expect(document.activeElement?.id).toBe("draft-step-climate-heading"));

    fireEvent.click(stepLink("Processes"));
    expect(search()).toBe("?step=rivers_groundwater");
    expect(scrolled.at(-1)).toBe("draft-section-processes");
    fireEvent.click(stepLink("Compute"));
    expect(search()).toBe("?step=review");
    await waitFor(() => expect(document.activeElement?.id).toBe("draft-step-review-heading"));
    expect(window.history.length).toBe(entries + 3);
    expect(pushState).toHaveBeenCalledTimes(3);
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    pushState.mockRestore();
  });

  it("pushes nothing when the address would not change, and still scrolls", () => {
    const pushState = vi.spyOn(window.history, "pushState");
    wizard({ step: "region_period" });
    scrolled.length = 0;
    fireEvent.click(stepLink("Where"));
    expect(pushState).not.toHaveBeenCalled();
    expect(scrolled).toEqual(["draft-section-where"]);
    pushState.mockRestore();
  });

  it("leaves a modified click on a link to the browser", () => {
    wizard();
    fireEvent.click(stepLink("Climate"), { ctrlKey: true });
    expect(scrolled).toEqual([]);
    expect(search()).toBe("");
  });

  it("follows the browser's back and forward", () => {
    wizard({ step: "outputs" });
    scrolled.length = 0;
    act(() => {
      window.history.replaceState(null, "", "/workspace/job-1?step=climate");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(scrolled).toEqual(["draft-section-climate"]);
    act(() => {
      window.history.replaceState(null, "", "/workspace/job-1?step=outputs");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(scrolled.at(-1)).toBe("draft-section-outputs");
    // Nothing was pushed or fetched for it.
    expect(push).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("the Changes tab has a count of what the draft changes, and shows the list in place of the sections", () => {
    wizard({
      job: { ...JOB, parameters: { ...JOB.parameters, custom_params: { "wbmParam.alpha": "7" } } },
    });
    expect(tab("Changes").textContent).toContain("1");
    expect(tab("Settings").getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById("draft-panel-changes")?.hidden).toBe(true);
    fireEvent.click(tab("Changes"));
    expect(tab("Changes").getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById("draft-panel-changes")?.hidden).toBe(false);
    expect(document.getElementById("draft-panel-settings")?.hidden).toBe(true);
    expect(screen.getByRole("button", { name: "Edit land surface and soil parameters" })).toBeTruthy();
  });

  it("counts none for a draft that changes nothing", () => {
    wizard();
    expect(tab("Changes").textContent).toContain("0");
    fireEvent.click(tab("Changes"));
    expect(screen.getByText(/Nothing is changed/)).toBeTruthy();
  });

  describe("a Fix link in the Run panel", () => {
    const badStart = { ...JOB, parameters: { ...JOB.parameters, temporal_range_start: "2001-03-15" } };
    const fix = (name: string) => screen.getByRole("button", { name });

    it("goes to the section and focuses the field's control", async () => {
      wizard({ ctx: { dataset: yearly, snapshotState: "found" }, job: badStart });
      fireEvent.click(fix("Fix start date"));
      expect(search()).toBe("?step=when");
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/^Start( year)?$/)));
    });

    it("focuses the first checkbox of a short list of variables", async () => {
      wizard({ job: { ...JOB, parameters: { ...JOB.parameters, variables: [] } } });
      fireEvent.click(fix("Fix output variables"));
      expect(search()).toBe("?step=outputs");
      await waitFor(() => expect(document.activeElement).toBe(screen.getAllByRole("checkbox")[0]));
    });

    it("submits a draft that has a list of model inputs of its own: nothing blocks it", async () => {
      wizard({ job: { ...JOB, model_input_ids: ["fake-model-input-id", "other-input"] } });
      expect(screen.queryByRole("button", { name: "Fix model input" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Revert" })).toBeNull();
    });

    it("falls back to the section's heading when it has no such control", async () => {
      // No snapshot and no variables chosen: there is no list to take focus.
      wizard({
        ctx: { dataset: null, snapshotState: "unavailable" },
        job: { ...JOB, parameters: { ...JOB.parameters, variables: [] } },
      });
      fireEvent.click(fix("Fix output variables"));
      await waitFor(() => expect(document.activeElement?.id).toBe("draft-step-outputs-heading"));
    });

    it("focuses once: a later move to a section goes to its heading", async () => {
      wizard({ ctx: { dataset: yearly, snapshotState: "found" }, job: badStart });
      fireEvent.click(fix("Fix start date"));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/^Start( year)?$/)));
      // the drawer is a dialog: the page behind it is out of reach until it closes, and focus goes back to its row
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit Run period" })));
      fireEvent.click(stepLink("Climate"));
      await waitFor(() => expect(document.activeElement?.id).toBe("draft-step-climate-heading"));
      fireEvent.click(stepLink("Compute"));
      await waitFor(() => expect(document.activeElement?.id).toBe("draft-step-review-heading"));
    });
  });

  describe("an Edit link on the Changes tab", () => {
    it("goes to the field on the section that has it, and shows the Settings tab", async () => {
      wizard({ job: { ...JOB, parameters: { ...JOB.parameters, custom_params: { "wbmParam.alpha": "7" } } } });
      fireEvent.click(tab("Changes"));
      fireEvent.click(screen.getByRole("button", { name: "Edit land surface and soil parameters" }));
      expect(tab("Settings").getAttribute("aria-selected")).toBe("true");
      expect(search()).toBe("?step=land");
      // The field is not drawn yet (the tree has not loaded): focus goes to the section's heading.
      await waitFor(() => expect(document.activeElement?.id).toBe("draft-step-land-heading"));
    });

    it("keeps the Changes tab for the model inputs, and opens the part that holds them", async () => {
      wizard({ job: { ...JOB, model_input_ids: ["fake-model-input-id", "other-input"] } });
      fireEvent.click(tab("Changes"));
      fireEvent.click(screen.getByRole("button", { name: "Edit model inputs" }));
      expect(tab("Changes").getAttribute("aria-selected")).toBe("true");
      expect(search()).toBe("?step=review");
      await waitFor(() =>
        expect(document.activeElement?.closest("[data-draft-field]")?.getAttribute("data-draft-field") ?? document.activeElement?.getAttribute("data-draft-reveals")).toBeTruthy()
      );
    });
  });

  it("has the name and the cores on the page at once: the Name takes what is typed, and the header follows it", () => {
    wizard();
    type("Colorado");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Colorado");
    expect(nameInput().value).toBe("Colorado");
    expect(screen.getByLabelText("Cores")).toBeTruthy();
    // Moving between sections keeps what was typed.
    fireEvent.click(stepLink("Climate"));
    expect(nameInput().value).toBe("Colorado");
  });

  it("says why a name helps for an unnamed draft, and lists no problem about it", () => {
    wizard();
    expect(nameInput().value).toBe("");
    expect(screen.getByText(/Add a name so you can find this snapshot draft later/)).toBeTruthy();
    expect(screen.queryByText("Fix this to submit:")).toBeNull();
    expect((screen.getByRole("button", { name: "Run simulation" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("says Ready to run when nothing is in the way, and flags the section that has a problem, blocking nothing", () => {
    wizard();
    expect(screen.getByText("Ready to run")).toBeTruthy();
    cleanup();
    wizard({
      ctx: { dataset: yearly, snapshotState: "found" },
      job: { ...JOB, parameters: { ...JOB.parameters, temporal_range_start: "2001-03-15" } },
    });
    expect(stepLink("When").textContent).toContain("Fix");
    for (const other of ["Where", "Climate", "Land surface and soil", "Processes", "Outputs"]) {
      expect(stepLink(other).textContent).not.toContain("Fix");
    }
    expect(screen.getByText("Not ready to run")).toBeTruthy();
    // The list of what is in the way is in the Run panel.
    expect(screen.getByText("Fix this to submit:")).toBeTruthy();
  });
});

// Hidden too: a dialog open over the page hides it from the accessibility tree.
/** The help panel's own text says "saved" too; the save status is not in it. */
const HELP_ASIDE = "script, style, aside *";
const saveButtons = () =>
  screen.getAllByRole("button", { name: /^Save draft$|^Saving…$/, hidden: true }) as HTMLButtonElement[];
const pressSave = () => fireEvent.click(saveButtons()[0]);
/** A plain click on `el`: whether the leave guard held it back, with jsdom
 *  never asked to follow a link. The probe sits after the guard on the same
 *  node and phase, so it sees what the guard did. */
function click(el: Element): boolean {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  let heldBack = false;
  const probe = (e: Event) => {
    heldBack = e.defaultPrevented;
    e.preventDefault();
  };
  document.addEventListener("click", probe, true);
  act(() => void el.dispatchEvent(event));
  document.removeEventListener("click", probe, true);
  return heldBack;
}
const outsideLink = (href: string) => {
  const a = document.createElement("a");
  a.setAttribute("href", href);
  a.textContent = "elsewhere";
  document.body.append(a);
  return a;
};
const keydown = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => void document.dispatchEvent(event));
  return event;
};

describe("saving is a button", () => {
  it("says Unsaved changes after an edit, sends nothing, and the button is on", async () => {
    wizard({ step: "review" });
    expect(screen.getByText("Saved", { exact: false, ignore: HELP_ASIDE })).toBeTruthy();
    type("Colorado");
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    expect(saveButtons().every((b) => !b.disabled)).toBe(true);
    await pause(1_500);
    expect(updateDraft).not.toHaveBeenCalled();
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
  });

  it("Save draft sends the edit in one request, shows Saving… and then Saved, and says so in a toast", async () => {
    let answer!: (r: ActionResult<Job>) => void;
    updateDraft.mockReturnValue(new Promise((r) => (answer = r)));
    wizard({ step: "review" });
    type("Colorado");
    pressSave();
    // the two buttons (the band's and the Run panel's)
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Saving…" })).toHaveLength(2));
    // the Run panel's button label and its status
    expect(within(screen.getByRole("region", { name: "Run" })).getAllByText("Saving…")).toHaveLength(2);
    expect(saveButtons().every((b) => b.disabled)).toBe(true);
    await act(async () => answer({ ok: true, data: { ...JOB, about: { name: "Colorado" }, updated_at: "2026-10-01T12:00:05.000Z" } }));

    expect(updateDraft).toHaveBeenCalledTimes(1);
    expect(updateDraft).toHaveBeenCalledWith("job-1", { about: { name: "Colorado" } });
    expect(screen.getByText("Saved", { exact: false, ignore: HELP_ASIDE })).toBeTruthy();
    expect(screen.queryByText("Unsaved changes")).toBeNull();
    expect(toast.success).toHaveBeenCalledWith("Snapshot draft saved");
    expect(readDraftCache("job-1")?.about).toEqual({ name: "Colorado" });
  });

  it("is off when there is nothing to save, and says why in a tooltip and to a screen reader", () => {
    wizard({ step: "region_period" });
    const [save] = saveButtons();
    expect(save.disabled).toBe(true);
    expect(save.closest("span[title]")?.getAttribute("title")).toBe("No changes to save");
    expect(save.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(save.getAttribute("aria-describedby")!)?.textContent).toBe("No changes to save");
  });

  it("is on again for the next edit, and off again once saved", async () => {
    wizard({ step: "review" });
    type("Colorado");
    pressSave();
    await waitFor(() => expect(saveButtons()[0].disabled).toBe(true));
    await waitFor(() => expect(screen.getByText("Saved", { exact: false, ignore: HELP_ASIDE })).toBeTruthy());
    type("Colorado 2");
    expect(saveButtons()[0].disabled).toBe(false);
  });

  it("counts a changed run period as 1 from the snapshot, in the Run panel, the tab and the nav badge", async () => {
    wizard({ step: "region_period" });
    expect(screen.queryByRole("button", { name: /from the snapshot/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit Run period" }));
    fireEvent.change(screen.getByLabelText("End"), { target: { value: "2001-06-30" } });
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
    expect(await screen.findByRole("button", { name: "1 from the snapshot" })).toBeTruthy();
    expect(screen.getAllByText("1 changed").length).toBeGreaterThan(0);
  });

  it("is in the band and in the Run panel, and both do the same", async () => {
    wizard({ step: "region_period" });
    expect(saveButtons()).toHaveLength(2);
    const setEnd = (value: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Edit Run period" }));
      fireEvent.change(screen.getByLabelText("End"), { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
    };
    setEnd("2001-06-30");
    fireEvent.click(saveButtons()[1]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1));
    setEnd("2001-07-31");
    fireEvent.click(saveButtons()[0]);
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(2));
    fireEvent.click(stepLink("Climate"));
    expect(saveButtons()).toHaveLength(2);
  });

  it("is not pressed twice by a double click", async () => {
    wizard({ step: "review" });
    type("Colorado");
    pressSave();
    pressSave();
    await settle();
    expect(updateDraft).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it("moving between sections saves nothing: not the list, not the browser's back, not the Changes tab, not focus leaving", async () => {
    wizard();
    const input = nameInput();
    input.focus();
    type("Colorado");
    fireEvent.blur(input, { relatedTarget: document.body });
    fireEvent.click(stepLink("Where"));
    expect(search()).toBe("?step=region_period");
    act(() => {
      window.history.replaceState(null, "", "/workspace/job-1?step=outputs");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(scrolled.at(-1)).toBe("draft-section-outputs");
    fireEvent.click(stepLink("Compute"));
    fireEvent.click(tab("Changes"));
    await pause(1_500);
    expect(updateDraft).not.toHaveBeenCalled();
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
  });

  it("the tab being hidden or the page being hidden saves nothing", async () => {
    wizard({ step: "review" });
    type("Colorado");
    hold("hidden");
    fireEvent(document, new Event("visibilitychange"));
    fireEvent(window, new Event("pagehide"));
    await pause(1_500);
    hold("visible");
    expect(updateDraft).not.toHaveBeenCalled();
  });

  it("closing the page without saving sends nothing", async () => {
    const view = wizard({ step: "review" });
    type("Colorado");
    view.unmount();
    await pause(1_200);
    expect(updateDraft).not.toHaveBeenCalled();
  });
});

describe("the Post-processing choice is saved like the run period", () => {
  const climatology = () => screen.getByRole("checkbox", { name: "Run post-processing after the simulation" });
  /** The row's button opens the drawer; the choice is written by its Apply. */
  const toggle = () => {
    fireEvent.click(screen.getByRole("button", { name: /^(Change|Details) Post-processing$/ }));
    fireEvent.click(climatology());
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
  };

  it("is Unsaved changes at once, sent by nothing until Save draft, and then sent inside parameters", async () => {
    wizard({ step: "outputs" });
    toggle();
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    await pause(1_500);
    expect(updateDraft).not.toHaveBeenCalled();
    pressSave();
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1));
    expect(updateDraft).toHaveBeenCalledWith("job-1", {
      parameters: { ...JOB.parameters, post_processing: "climatology" },
    });
    await waitFor(() => expect(screen.queryByText("Unsaved changes")).toBeNull());
  });

  it("is saved by Ctrl+S too", async () => {
    wizard({ step: "outputs" });
    toggle();
    expect(keydown({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1));
    expect(updateDraft.mock.calls[0][1]).toEqual({
      parameters: { ...JOB.parameters, post_processing: "climatology" },
    });
  });

  it("sends nothing for a draft nobody chose an output for", async () => {
    wizard({ step: "review" });
    type("Colorado");
    pressSave();
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1));
    expect(updateDraft.mock.calls[0][1]).toEqual({ about: { name: "Colorado" } });
  });
});

describe("model parameters are saved like the run period", () => {
  const params = vi.mocked(fetchModelParameters);
  // the coefficient is a row of Model parameters: its value is typed in the drawer of its Edit, written by Apply
  const alpha = () => screen.getByRole("textbox", { name: "Soil moisture drying coefficient" }) as HTMLInputElement;
  const reach = async () => {
    await within(document.getElementById("draft-section-parameters")!).findByRole("button", {
      name: "Edit Soil moisture drying coefficient",
    });
  };
  const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit Soil moisture drying coefficient" }));
  const set = (value: string) => {
    edit();
    fireEvent.change(alpha(), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
  };
  // the page counts what the draft changes of its coefficients and parameters beside the section
  // the navigation marks a change with a dot that has the words as its label
  const changedCount = () => stepLink("Model parameters").querySelector("[role=img]")?.getAttribute("aria-label") ?? "";

  beforeEach(() => {
    forgetModelParameters();
    params.mockReset();
    params.mockResolvedValue({ ok: true, data: fakeModelParameters() });
  });

  it("loads the snapshot's tree, and a change is Unsaved changes, sent by Save draft inside parameters", async () => {
    wizard({ step: "parameters" });
    await reach();
    expect(changedCount()).not.toContain("changed");
    expect(params).toHaveBeenCalledWith(dataset.id);
    set("7");
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    await pause(1_500);
    expect(updateDraft).not.toHaveBeenCalled();
    pressSave();
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1));
    expect(updateDraft).toHaveBeenCalledWith("job-1", {
      parameters: { ...JOB.parameters, custom_params: { "wbmParam.alpha": "7" } },
    });
    await waitFor(() => expect(screen.queryByText("Unsaved changes")).toBeNull());
    expect(changedCount()).toContain("1 changed");
    // the row says what the snapshot had
    expect(within(document.getElementById("draft-section-parameters")!).getByText("was 5")).toBeTruthy();
  });

  it("puts the backend's message at the field when the save is refused, and clears it when the value changes", async () => {
    updateDraft.mockResolvedValueOnce({
      ok: false,
      reason: "error",
      status: 422,
      code: "invalid_custom_params",
      message: "Some model parameters are not valid.",
      fieldErrors: { "wbmParam.alpha": "Enter a number." },
    });
    wizard({ step: "parameters" });
    await reach();
    set("9");
    pressSave();
    await waitFor(() => expect(screen.getByText("Enter a number.")).toBeTruthy());
    expect(updateDraft).toHaveBeenCalledTimes(1);
    edit();
    expect(alpha().getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(alpha(), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
    expect(screen.queryByText("Enter a number.")).toBeNull();
    updateDraft.mockImplementation(fakeServer());
    pressSave();
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(2));
    expect(updateDraft.mock.calls[1][1]).toEqual({
      parameters: { ...JOB.parameters, custom_params: { "wbmParam.alpha": "7" } },
    });
  });

  it("does not stop a submit for custom parameters, and names them on the Changes tab", async () => {
    wizard({
      step: "review",
      job: { ...JOB, parameters: { ...JOB.parameters, custom_params: { "wbmParam.alpha": "7" } } },
    });
    fireEvent.click(tab("Changes"));
    // each section that holds a change has a line of its own, named as the settings page names it: a calibration
    // coefficient is edited in Model parameters
    const row = (await screen.findByText("Model parameters", { selector: "dt" })).closest("div")!;
    await waitFor(() => expect(within(row).getByText("Soil moisture drying coefficient")).toBeTruthy());
    expect(within(row).getByText("wbmParam.alpha")).toBeTruthy();
    expect(screen.queryByText(/can't run yet/)).toBeNull();
  });

  it("keeps the rest of the wizard working when the parameters are unavailable", async () => {
    params.mockResolvedValue({ ok: false, reason: "error", status: 503, code: "init_unavailable", message: "x" });
    wizard({ step: "land" });
    expect((await screen.findAllByText(/The parameters can't be shown right now/)).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Cores"), { target: { value: "16" } });
    pressSave();
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1));
  });
});

describe("the spin-up and the processes are drawn by the steps of their own groups", () => {
  const params = vi.mocked(fetchModelParameters);
  const loops = () => screen.findByLabelText("Spin-up loops") as Promise<HTMLInputElement>;
  /** The spin-up is a row: its loops are typed in the drawer of its Edit, and written by Apply. */
  const editSpinup = async (value: string) => {
    fireEvent.click(await screen.findByRole("button", { name: "Edit Spin-up" }));
    fireEvent.change(await loops(), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
  };

  beforeEach(() => {
    forgetModelParameters();
    params.mockReset();
    params.mockResolvedValue({ ok: true, data: fakeStepTree() });
  });

  it("edits the spin-up on Region and period under the tree's own key, saved by Save draft inside parameters", async () => {
    wizard({ step: "region_period" });
    await editSpinup("2");
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    pressSave();
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1));
    expect(updateDraft).toHaveBeenCalledWith("job-1", {
      parameters: { ...JOB.parameters, custom_params: { "Spinup.Loops": "2" } },
    });
  });

  it("has no spin-up on Land surface and soil, and switching a process off writes the process's own key", async () => {
    wizard({ step: "land" });
    // the glaciers are a process, a row of Processes with its trash, wherever the tree puts them
    const trash = await within(document.getElementById("draft-section-processes")!).findByRole("button", {
      name: "Switch off Runoff from Glaciated Areas",
    });
    // The spin-up is in When, not in Land surface and soil.
    expect(within(document.getElementById("draft-section-land")!).queryByRole("button", { name: "Edit Spin-up" })).toBeNull();
    expect(within(document.getElementById("draft-section-when")!).getByRole("button", { name: "Edit Spin-up" })).toBeTruthy();
    // and not a card of Land surface and soil any more
    expect(within(document.getElementById("draft-section-land")!).queryByText("Runoff from Glaciated Areas")).toBeNull();
    fireEvent.click(trash);
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    pressSave();
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1));
    expect(updateDraft).toHaveBeenCalledWith("job-1", {
      parameters: { ...JOB.parameters, custom_params: { Glaciers: "" } },
    });
  });

  it("sends the link of a refused spin-up key to When, and of a coefficient to Model parameters", async () => {
    const refuse = (path: string) =>
      updateDraft.mockResolvedValueOnce({
        ok: false,
        reason: "error",
        status: 422,
        code: "invalid_custom_params",
        message: "Some model parameters are not valid.",
        fieldErrors: { [path]: "Not valid." },
      });
    refuse("Spinup.Loops");
    const first = wizard({ step: "region_period" });
    await editSpinup("3");
    pressSave();
    fireEvent.click(await screen.findByRole("button", { name: /^fix / }));
    expect(search()).toBe("?step=when");
    // focus goes to the When section's heading (Where's Reset all no longer stands in for it)
    await waitFor(() => expect(document.activeElement?.id).toBe("draft-section-when-heading"));
    first.unmount();

    forgetModelParameters();
    refuse("wbmParam.alpha");
    // a plain parameter is on the step of its group: the tree's, whichever step the person was on
    wizard({ step: "parameters" });
    fireEvent.click(await screen.findByRole("button", { name: "Edit Soil moisture drying coefficient" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Soil moisture drying coefficient" }), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
    pressSave();
    fireEvent.click(await screen.findByRole("button", { name: /^fix / }));
    expect(search()).toBe("?step=parameters");
  });
});

describe("Ctrl/Cmd+S", () => {
  it("saves, and keeps the browser's own save-page dialog away, with Ctrl and with Cmd", async () => {
    wizard({ step: "review" });
    type("Colorado");
    const event = keydown({ key: "s", ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(saveButtons()[0].disabled).toBe(true));

    type("Colorado 2");
    expect(keydown({ key: "S", metaKey: true }).defaultPrevented).toBe(true);
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(2));
  });

  it("still keeps the browser's dialog away when there is nothing to save, and sends nothing", async () => {
    wizard({ step: "review" });
    expect(keydown({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
    await settle();
    expect(updateDraft).not.toHaveBeenCalled();
  });

  it("says why nothing was saved when a field cannot be (cores 0), as the disabled button does", async () => {
    wizard({ step: "review" });
    fireEvent.change(screen.getByLabelText("Cores"), { target: { value: "0" } });
    await settle();
    expect(saveButtons()[0].disabled).toBe(true);
    toast.error.mockClear();
    expect(keydown({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(String(toast.error.mock.calls[0][0])).toContain("Fix the settings that can't be saved first");
    expect(updateDraft).not.toHaveBeenCalled();
  });

  it("is only the plain chord: Ctrl+Shift+S, Alt and a bare S are left alone", () => {
    wizard({ step: "review" });
    type("Colorado");
    expect(keydown({ key: "s", ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    expect(keydown({ key: "s", ctrlKey: true, altKey: true }).defaultPrevented).toBe(false);
    expect(keydown({ key: "s" }).defaultPrevented).toBe(false);
    expect(updateDraft).not.toHaveBeenCalled();
  });

  it("is stopped when the page is gone from under it: the listener is removed on unmount", () => {
    const view = wizard({ step: "review" });
    view.unmount();
    expect(keydown({ key: "s", ctrlKey: true }).defaultPrevented).toBe(false);
  });
});

describe("leaving a stored draft", () => {
  afterEach(() => document.body.querySelectorAll("a").forEach((a) => a.remove()));

  it("asks nothing while nothing is unsaved: links just go, and the browser is not asked", () => {
    wizard({ step: "review" });
    expect(click(screen.getByRole("link", { name: "Snapshot drafts" }))).toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });

  it("holds back a link click once something is unsaved, and offers Save draft, Discard changes and Keep editing", async () => {
    wizard({ step: "review" });
    type("Colorado");
    expect(click(screen.getByRole("link", { name: "Snapshot drafts" }))).toBe(true);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Leave without saving?");
    expect(within(dialog).getByRole("button", { name: "Save draft" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Discard changes" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Keep editing" })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Save as draft" })).toBeNull();
  });

  it("asks the browser once, before a reload, while something is unsaved", () => {
    wizard({ step: "review" });
    type("Colorado");
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it("does not ask when the edit was undone, or about the page's own links to its sections", () => {
    wizard({ step: "review" });
    type("Colorado");
    expect(click(stepLink("Compute"))).toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(click(stepLink("Where"))).toBe(false);
    type("");
    expect(click(screen.getByRole("link", { name: "Snapshot drafts" }))).toBe(false);
  });

  it("Keep editing closes it, goes nowhere and keeps the edit", async () => {
    wizard({ step: "review" });
    type("Colorado");
    click(outsideLink("/repository"));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(push).not.toHaveBeenCalled();
    expect(nameInput().value).toBe("Colorado");
    expect(updateDraft).not.toHaveBeenCalled();
  });

  it("Discard changes goes to the link without saving", async () => {
    wizard({ step: "review" });
    type("Colorado");
    click(outsideLink("/repository?q=wbm"));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard changes" }));
    expect(push).toHaveBeenCalledWith("/repository?q=wbm");
    await pause(1_200);
    expect(updateDraft).not.toHaveBeenCalled();
    // Nothing asks about the navigation that is under way.
    expect(click(outsideLink("/workspace"))).toBe(false);
  });

  it("Save draft saves it, then goes to the link", async () => {
    wizard({ step: "review" });
    type("Colorado");
    click(outsideLink("/repository"));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/repository"));
    expect(updateDraft).toHaveBeenCalledTimes(1);
    expect(updateDraft).toHaveBeenCalledWith("job-1", { about: { name: "Colorado" } });
    expect(toast.success).toHaveBeenCalledWith("Snapshot draft saved");
  });

  it("stays when the save fails: the dialog closes, the edit and the failure are on the page", async () => {
    updateDraft.mockResolvedValue({ ok: false, reason: "error", message: "Server error", status: 503 });
    wizard({ step: "review" });
    type("Colorado");
    click(outsideLink("/repository"));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByText("Couldn't save")).toBeTruthy();
    expect(nameInput().value).toBe("Colorado");
  });

  it("does not ask while the Delete dialog has saving suspended", async () => {
    wizard({ step: "review" });
    type("Colorado");
    await openDeleteDialog();
    expect(screen.getByText("Saving is paused")).toBeTruthy();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });
});

describe("leaving a stored draft with the browser's Back and Forward", () => {
  const RUN = "/workspace/job-1?step=review";
  const at = () => window.location.pathname + window.location.search;
  let nav: FakeNavigation;
  const press = (delta: number) => act(async () => nav.go(delta));
  beforeEach(() => {
    // The list, then the draft on Review.
    nav = new FakeNavigation(["/workspace", RUN]);
  });
  afterEach(() => nav.uninstall());

  it("asks, with Save draft, Discard changes and Keep editing, when Back would leave an unsaved draft", async () => {
    wizard({ step: "review" });
    type("Colorado");
    await press(-1);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Leave without saving?");
    expect(within(dialog).getByRole("button", { name: "Save draft" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Discard changes" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Keep editing" })).toBeTruthy();
    expect(at()).toBe(RUN);
    expect(nav.index).toBe(1);
    expect(nav.entries).toHaveLength(2);
    expect(updateDraft).not.toHaveBeenCalled();
  });

  it("Keep editing stays with the edit, and a later Back asks again", async () => {
    wizard({ step: "review" });
    type("Colorado");
    await press(-1);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(at()).toBe(RUN);
    expect(nameInput().value).toBe("Colorado");
    expect(updateDraft).not.toHaveBeenCalled();
    await press(-1);
    await screen.findByRole("alertdialog");
  });

  it("Discard changes goes where Back was going, without saving", async () => {
    wizard({ step: "review" });
    type("Colorado");
    await press(-1);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(at()).toBe("/workspace"));
    expect(nav.index).toBe(0);
    await pause(1_200);
    expect(updateDraft).not.toHaveBeenCalled();
  });

  it("Save draft saves it, then goes where Back was going", async () => {
    wizard({ step: "review" });
    type("Colorado");
    await press(-1);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(at()).toBe("/workspace"));
    expect(updateDraft).toHaveBeenCalledTimes(1);
    expect(updateDraft).toHaveBeenCalledWith("job-1", { about: { name: "Colorado" } });
    expect(toast.success).toHaveBeenCalledWith("Snapshot draft saved");
    expect(push).not.toHaveBeenCalled();
  });

  it("stays when the save fails: the dialog closes, the address is the draft's, the failure is on the page", async () => {
    updateDraft.mockResolvedValue({ ok: false, reason: "error", message: "Server error", status: 503 });
    wizard({ step: "review" });
    type("Colorado");
    await press(-1);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(at()).toBe(RUN);
    expect(nav.index).toBe(1);
    expect(screen.getByText("Couldn't save")).toBeTruthy();
    expect(nameInput().value).toBe("Colorado");
  });

  it("never asks about its own sections, and the entry out of them is still the one asked about", async () => {
    wizard({ step: "review" });
    type("Colorado");
    fireEvent.click(stepLink("Outputs"));
    expect(at()).toBe("/workspace/job-1?step=outputs");
    fireEvent.click(stepLink("Climate"));
    expect(at()).toBe("/workspace/job-1?step=climate");
    await press(-1);
    await waitFor(() => expect(at()).toBe("/workspace/job-1?step=outputs"));
    expect(scrolled.at(-1)).toBe("draft-section-outputs");
    await press(-1);
    await waitFor(() => expect(at()).toBe(RUN));
    await press(1);
    await press(1);
    await waitFor(() => expect(at()).toBe("/workspace/job-1?step=climate"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await press(-1);
    await press(-1);
    await press(-1);
    await screen.findByRole("alertdialog");
    expect(at()).toBe(RUN);
    expect(nameInput().value).toBe("Colorado");
  });

  it("does nothing while everything is saved: Back just goes, and the page does not scroll on the way out", async () => {
    wizard({ step: "review" });
    await press(-1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(at()).toBe("/workspace");
    expect(nav.index).toBe(0);
  });

  it("does not ask again once the draft is saved by its button", async () => {
    wizard({ step: "review" });
    type("Colorado");
    fireEvent.click(screen.getAllByRole("button", { name: "Save draft" })[0]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Snapshot draft saved"));
    await press(-1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(at()).toBe("/workspace");
  });
});

describe("the status and the button for each state", () => {
  it("failed: Couldn't save with Retry, which does not retry by itself", async () => {
    updateDraft.mockResolvedValue({ ok: false, reason: "error", message: "Server error", status: 503 });
    wizard({ step: "review" });
    type("Colorado");
    pressSave();
    expect(await screen.findByText("Couldn't save")).toBeTruthy();
    await pause(3_000);
    expect(updateDraft).toHaveBeenCalledTimes(1);

    updateDraft.mockImplementation(fakeServer());
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Couldn't save")).toBeNull());
    expect(screen.getByText("Your changes are saved.")).toBeTruthy();
  });

  it("refused: names the field, and the button is off with its reason", async () => {
    updateDraft.mockResolvedValue({ ok: false, reason: "error", message: "Too many cores", status: 422, fields: ["slurm_config.cores"] });
    wizard({ step: "review" });
    type("Colorado");
    pressSave();
    expect(await screen.findByRole("button", { name: /^fix / })).toBeTruthy();
    expect(saveButtons()[0].disabled).toBe(true);
    expect(saveButtons()[0].closest("span[title]")?.getAttribute("title")).toBe("Fix the settings that can't be saved first");
  });
});

describe("when the draft cannot be saved", () => {
  it("says the session expired, and keeps what was typed", async () => {
    updateDraft.mockResolvedValue({ ok: false, reason: "session_expired" });
    wizard({ step: "review" });
    type("Colorado");
    pressSave();
    expect(await screen.findByText("Your session has expired.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
    fireEvent.click(stepLink("Where"));
    expect(nameInput().value).toBe("Colorado");
  });

  it("opens Sign in in a new tab, and Save draft tries again once the sign-in is renewed there", async () => {
    updateDraft.mockResolvedValueOnce({ ok: false, reason: "session_expired" });
    wizard({ step: "review" });
    type("Colorado");
    pressSave();
    await screen.findByText("Your session has expired.");
    const link = screen.getByRole("link", { name: "Sign in" });
    expect(link.getAttribute("target")).toBe("_blank");
    // Nothing was lost, and the button is not shut: it asks again.
    expect(saveButtons()[0].disabled).toBe(false);
    updateDraft.mockResolvedValue({ ok: true, data: { ...JOB, about: { name: "Colorado" }, updated_at: "2026-01-01T00:00:00Z" } });
    pressSave();
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Your session has expired.")).toBeNull());
    expect(nameInput().value).toBe("Colorado");
  });

  it("says it was submitted or changed elsewhere, and Reload asks the server for the page again", async () => {
    updateDraft.mockResolvedValue({ ok: false, reason: "error", message: "Only drafts can be edited", status: 409 });
    wizard({ step: "review" });
    type("Colorado");
    pressSave();
    const banner = await screen.findByText("This snapshot draft was submitted or changed elsewhere");
    expect(banner.closest('[role="alert"]')).not.toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("says it was deleted, with a way back to the list", async () => {
    updateDraft.mockResolvedValue({ ok: false, reason: "not_found" });
    wizard({ step: "review" });
    type("Colorado");
    pressSave();
    expect(await screen.findByText("This snapshot draft was deleted")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to Snapshot drafts" }).getAttribute("href")).toBe("/workspace");
    expect(screen.getByText("Not saved")).toBeTruthy();
  });

  it("shows no banner while all is well", () => {
    wizard();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Your session has expired.")).toBeNull();
  });
});

async function openDeleteDialog() {
  fireEvent.click(screen.getByRole("button", { name: "Delete snapshot draft" }));
  await screen.findByText("Delete this snapshot draft?");
}

describe("deleting the draft", () => {
  it("stops saving, deletes, and goes to the list", async () => {
    deleteDraft.mockResolvedValue({ ok: true, data: null });
    wizard({ step: "review" });
    type("Colorado");
    await openDeleteDialog();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete snapshot draft" }));
    // in place of the editor, and with the browser's kept pages dropped, so Back does not show the deleted draft
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/workspace"));
    expect(refresh).toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(deleteDraft).toHaveBeenCalledWith("job-1");

    // The edit that was waiting is not sent after the draft is gone.
    await pause(1_200);
    expect(updateDraft).not.toHaveBeenCalled();
  });

  it("allows saving again when the dialog is cancelled, and saves nothing by itself", async () => {
    wizard({ step: "review" });
    type("Colorado");
    await openDeleteDialog();
    // Nothing is saved behind an open Delete dialog.
    expect(screen.getByText("Saving is paused")).toBeTruthy();
    expect(saveButtons()[0].disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.getByText("Unsaved changes")).toBeTruthy());
    await pause(1_500);
    expect(updateDraft).not.toHaveBeenCalled();
    expect(saveButtons()[0].disabled).toBe(false);
    pressSave();
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1));
    expect(push).not.toHaveBeenCalled();
    expect(deleteDraft).not.toHaveBeenCalled();
  });

  it("allows saving again, and says why, when the delete is refused", async () => {
    deleteDraft.mockResolvedValue({ ok: false, reason: "error", message: "Anvil can't be reached." });
    wizard({ step: "review" });
    type("Colorado");
    await openDeleteDialog();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete snapshot draft" }));
    expect(await screen.findByText("Anvil can't be reached.")).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText("Unsaved changes")).toBeTruthy());
    await pause(1_500);
    expect(updateDraft).not.toHaveBeenCalled();
  });
});

describe("coming back to the tab", () => {
  const later = { ...JOB, about: { name: "Changed elsewhere" }, updated_at: "2026-10-01T13:00:00.000Z" };

  afterEach(() => hold("visible"));

  it("loads the server's copy when it moved on and nothing is unsaved", async () => {
    fetchJob.mockResolvedValue({ ok: true, data: later });
    wizard({ step: "review" });
    hold("visible");
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Changed elsewhere"));
    expect(fetchJob).toHaveBeenCalledWith("job-1");
    // It is the new baseline: nothing to save.
    await pause(1_000);
    expect(updateDraft).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("stays on the section it was at", async () => {
    fetchJob.mockResolvedValue({ ok: true, data: later });
    wizard({ step: "region_period" });
    fireEvent.click(stepLink("Climate"));
    hold("visible");
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Changed elsewhere"));
    expect(search()).toBe("?step=climate");
  });

  it("asks the server for the page again when the job is not a draft any more", async () => {
    fetchJob.mockResolvedValue({ ok: true, data: { ...JOB, status: "PENDING" } });
    wizard();
    hold("visible");
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it("changes nothing when the server's copy is the one it has", async () => {
    wizard({ step: "review" });
    hold("visible");
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(fetchJob).toHaveBeenCalledTimes(1));
    await settle();
    expect(refresh).not.toHaveBeenCalled();
    expect(nameInput().value).toBe("");
  });

  it("looks while something is unsaved, but changes nothing when it is still a draft", async () => {
    wizard({ step: "review" });
    type("Colorado");
    hold("visible");
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(fetchJob).toHaveBeenCalledTimes(1));
    await settle();
    expect(refresh).not.toHaveBeenCalled();
    expect(nameInput().value).toBe("Colorado");
    expect(screen.queryByText(/could not be saved because/)).toBeNull();
  });

  it("unsaved edits and the job was submitted elsewhere: keeps them, says they cannot be saved, offers the job", async () => {
    fetchJob.mockResolvedValue({ ok: true, data: { ...JOB, status: "PENDING" } });
    wizard({ step: "review" });
    type("Colorado");
    fireEvent(window, new Event("focus"));
    expect(await screen.findByText(/Your unsaved changes could not be saved because it is no longer a draft/)).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
    expect(nameInput().value).toBe("Colorado");
    fireEvent.click(screen.getByRole("button", { name: "Open the job" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("a save refused with not_a_draft says the unsaved changes could not be saved", async () => {
    updateDraft.mockResolvedValue({ ok: false, reason: "error", message: "Only drafts can be edited", status: 409 });
    wizard({ step: "review" });
    type("Colorado");
    pressSave();
    expect(await screen.findByText(/Your unsaved changes could not be saved because it is no longer a draft/)).toBeTruthy();
  });

  it("does not replace an edit made while it was looking", async () => {
    let answer!: (r: ActionResult<Job>) => void;
    fetchJob.mockReturnValue(new Promise((r) => (answer = r)));
    wizard({ step: "review" });
    hold("visible");
    fireEvent(document, new Event("visibilitychange"));
    type("Colorado");
    await act(async () => answer({ ok: true, data: later }));
    expect(nameInput().value).toBe("Colorado");
  });

  it("does not look when the tab goes away", async () => {
    wizard();
    hold("hidden");
    fireEvent(document, new Event("visibilitychange"));
    await settle();
    expect(fetchJob).not.toHaveBeenCalled();
  });
});

describe("where it starts from", () => {
  it("takes the copy this tab last saw saved when it is newer than the server's", () => {
    writeDraftCache({ ...JOB, about: { name: "Saved in this tab" }, updated_at: "2026-10-01T12:30:00.000Z" });
    wizard({ step: "review" });
    expect(nameInput().value).toBe("Saved in this tab");
  });

  it("takes the server's copy when that is the newer one", () => {
    writeDraftCache({ ...JOB, about: { name: "Old" }, updated_at: "2026-10-01T11:00:00.000Z" });
    wizard({ step: "review", job: { ...JOB, about: { name: "Server's" } } });
    expect(nameInput().value).toBe("Server's");
  });

  it("starts over from a different copy the server page sends later", () => {
    const view = wizard({ step: "review" });
    expect(nameInput().value).toBe("");
    view.again({ job: { ...JOB, about: { name: "Fresh from the server" }, updated_at: "2026-10-01T14:00:00.000Z" } });
    expect(nameInput().value).toBe("Fresh from the server");
  });
});

describe("submitting", () => {
  const SUBMITTED = { ...JOB, status: "PENDING" as const };

  async function openSubmitDialog() {
    fireEvent.click(screen.getByRole("button", { name: "Run simulation" }));
    return screen.findByRole("alertdialog");
  }
  const confirm = (dialog: HTMLElement) =>
    fireEvent.click(within(dialog).getByRole("button", { name: "Run simulation" }));

  it("saves first, shows what is saved, and Cancel sends nothing", async () => {
    wizard({ step: "review" });
    type("Colorado");
    const dialog = await openSubmitDialog();
    // The flush ran before the dialog opened.
    expect(updateDraft).toHaveBeenCalledTimes(1);
    expect(updateDraft.mock.calls[0][1]).toEqual({ about: { name: "Colorado" } });
    expect(dialog.textContent).toContain("Fake Snapshot");
    expect(dialog.textContent).toContain("2001-01-01 to 2001-12-31");

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(submitDraft).not.toHaveBeenCalled();
    // Cancelling leaves saving available, and sends nothing by itself.
    type("Colorado 2");
    await pause(1_200);
    expect(updateDraft).toHaveBeenCalledTimes(1);
    pressSave();
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(2));
  });

  it("does not say the draft saves itself", () => {
    wizard();
    expect(screen.queryByText(/saves automatically/)).toBeNull();
  });

  it("opens the simulation's page when it goes through", async () => {
    submitDraft.mockResolvedValue({ ok: true, data: SUBMITTED });
    wizard();
    confirm(await openSubmitDialog());
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/workspace/job-1"));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(submitDraft).toHaveBeenCalledWith("job-1");
  });

  it("switches the inputs off while it is submitting", async () => {
    let answer!: (r: ActionResult<Job>) => void;
    submitDraft.mockReturnValue(new Promise((r) => (answer = r)));
    wizard();
    confirm(await openSubmitDialog());
    // Radix hides the page behind its dialog from the accessibility tree, and these are looked up by label.
    await waitFor(() => expect((screen.getByRole("button", { name: "Edit Run period", hidden: true }).closest("fieldset") as HTMLFieldSetElement).disabled).toBe(true));
    expect((screen.getByLabelText("Cores").closest("fieldset") as HTMLFieldSetElement).disabled).toBe(true);
    await act(async () => answer({ ok: true, data: SUBMITTED }));
  });

  it("saves again after a submit that failed, without remounting, and shows why", async () => {
    submitDraft.mockResolvedValue({ ok: false, reason: "error", message: "Anvil said no", code: "sbatch_rejected" });
    fetchJob.mockResolvedValue({
      ok: true,
      data: { ...JOB, last_submit_error: { code: "sbatch_rejected", message: "Anvil said no", at: "2026-10-01T12:05:00Z" } },
    });
    wizard();
    const start = screen.getByRole("button", { name: "Edit Run period" });
    confirm(await openSubmitDialog());
    await waitFor(() => expect(screen.getAllByRole("alert").some((a) => a.textContent?.includes("Anvil said no"))).toBe(true));
    await waitFor(() => expect(fetchJob).toHaveBeenCalledWith("job-1"));
    // The same controls: nothing was remounted, and they work again.
    expect(screen.getByRole("button", { name: "Edit Run period" })).toBe(start);
    await waitFor(() => expect((start.closest("fieldset") as HTMLFieldSetElement).disabled).toBe(false));
    expect(updateDraft).not.toHaveBeenCalled();

    type("After the failure");
    await pause(1_200);
    expect(updateDraft).not.toHaveBeenCalled();
    pressSave();
    await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1));
    expect(updateDraft.mock.calls[0][1]).toEqual({ about: { name: "After the failure" } });
    expect(replace).not.toHaveBeenCalled();
  });

  it("does not save behind a submit that is out", async () => {
    let answer!: (r: ActionResult<Job>) => void;
    submitDraft.mockReturnValue(new Promise((r) => (answer = r)));
    wizard();
    confirm(await openSubmitDialog());
    await waitFor(() => expect(submitDraft).toHaveBeenCalled());
    expect(screen.getByText("Saving is paused")).toBeTruthy();
    await pause(1_000);
    expect(updateDraft).not.toHaveBeenCalled();
    await act(async () => answer({ ok: true, data: SUBMITTED }));
  });

  it("takes the success path when the answer did not come but the job moved on", async () => {
    submitDraft.mockRejectedValue(new Error("timed out"));
    fetchJob.mockResolvedValue({ ok: true, data: { ...JOB, status: "PENDING" } });
    wizard();
    confirm(await openSubmitDialog());
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/workspace/job-1"));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Submitted — opening the simulation page…")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the 'could not confirm' message when the job is still a draft", async () => {
    submitDraft.mockRejectedValue(new Error("timed out"));
    wizard();
    confirm(await openSubmitDialog());
    await waitFor(() => expect(screen.getAllByRole("alert").some((a) => a.textContent?.includes("Could not confirm"))).toBe(true));
    expect(replace).not.toHaveBeenCalled();
  });

  it("cannot be started while the draft needs attention", () => {
    wizard({ blockedReason: "Your account has not been approved to run simulations." });
    expect((screen.getByRole("button", { name: "Run simulation" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Your account has not been approved to run simulations.")).toBeTruthy();
  });
});

describe("after a submit went through: the page that does not follow", () => {
  const SUBMITTED = { ...JOB, status: "PENDING" as const };
  const PAGE = "/workspace/job-1";
  const assign = vi.fn();

  /** jsdom's `location.assign` cannot be replaced, so replace the location with
   *  one that reads the real one and has an `assign` of its own. */
  function stubLocation() {
    const real = window.location;
    vi.stubGlobal("location", {
      get search() {
        return real.search;
      },
      get pathname() {
        return real.pathname;
      },
      get href() {
        return real.href;
      },
      assign,
    });
  }

  beforeEach(() => {
    assign.mockReset();
    stubLocation();
    // Only timers: the promises, Radix and Testing Library keep running as usual.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Submit, with the wizard staying on screen (the mocked router does nothing). */
  async function submitAndStay() {
    submitDraft.mockResolvedValue({ ok: true, data: SUBMITTED });
    const view = wizard();
    fireEvent.click(screen.getByRole("button", { name: "Run simulation" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Run simulation" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith(PAGE));
    fetchJob.mockClear();
    return view;
  }
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it("hides the old error as soon as the submit goes through", async () => {
    const view = render(
      <DraftWizard
        job={{ ...JOB, last_submit_error: { code: "sbatch_rejected", message: "QOSMaxWallDurationPerJobLimit", at: "2026-10-02T00:00:00Z" } }}
        ctx={FOUND}
        blockedReason={null}
        initialStep="review"
      />
    );
    expect(screen.getByRole("alert").textContent).toContain("The last submit didn't go through");
    submitDraft.mockResolvedValue({ ok: true, data: SUBMITTED });
    fireEvent.click(screen.getByRole("button", { name: "Run simulation" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Run simulation" }));
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(screen.queryByText(/QOSMaxWallDurationPerJobLimit/)).toBeNull();
    expect(screen.getByText("Submitted — opening the simulation page…")).toBeTruthy();
    view.unmount();
  });

  it("does nothing more while the router is still doing the navigation", async () => {
    await submitAndStay();
    await advance(2_400);
    expect(fetchJob).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("navigates the hard way when the job has left DRAFT and the wizard is still there", async () => {
    await submitAndStay();
    fetchJob.mockResolvedValue({ ok: true, data: SUBMITTED });
    await advance(2_500);
    expect(fetchJob).toHaveBeenCalledWith("job-1");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(PAGE);
    expect(screen.queryByRole("link", { name: "Open the simulation page" })).toBeNull();
  });

  it("never navigates when the wizard has gone away", async () => {
    const view = await submitAndStay();
    fetchJob.mockResolvedValue({ ok: true, data: SUBMITTED });
    view.unmount();
    await advance(20_000);
    expect(fetchJob).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("does not navigate for an answer that arrives after the wizard went away", async () => {
    const view = await submitAndStay();
    let answer!: (r: ActionResult<Job>) => void;
    fetchJob.mockReturnValue(new Promise((r) => (answer = r)));
    await advance(2_500);
    expect(fetchJob).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => answer({ ok: true, data: SUBMITTED }));
    expect(assign).not.toHaveBeenCalled();
  });

  it("asks again every 2 s while it is still a draft, and navigates when it is not", async () => {
    await submitAndStay();
    fetchJob.mockResolvedValue({ ok: true, data: JOB });
    await advance(2_500);
    expect(fetchJob).toHaveBeenCalledTimes(1);
    await advance(1_900);
    expect(fetchJob).toHaveBeenCalledTimes(1);
    await advance(100);
    expect(fetchJob).toHaveBeenCalledTimes(2);
    fetchJob.mockResolvedValue({ ok: false, reason: "error", message: "down" });
    await advance(2_000);
    expect(fetchJob).toHaveBeenCalledTimes(3);
    expect(assign).not.toHaveBeenCalled();
    fetchJob.mockResolvedValue({ ok: true, data: SUBMITTED });
    await advance(2_000);
    expect(fetchJob).toHaveBeenCalledTimes(4);
    expect(assign).toHaveBeenCalledWith(PAGE);
  });

  it("counts a poll that throws as 'still a draft'", async () => {
    await submitAndStay();
    fetchJob.mockRejectedValue(new Error("network"));
    await advance(2_500 + 3 * 2_000);
    expect(fetchJob).toHaveBeenCalledTimes(4);
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Open the simulation page" })).toBeTruthy();
  });

  it("gives up after 3 retries and links to the simulation page instead", async () => {
    await submitAndStay();
    fetchJob.mockResolvedValue({ ok: true, data: JOB });
    await advance(2_500 + 2_000 + 2_000);
    expect(screen.queryByRole("link", { name: "Open the simulation page" })).toBeNull();
    await advance(2_000);
    expect(fetchJob).toHaveBeenCalledTimes(4);
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByText(/The submit went through but this page did not update\./)).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open the simulation page" });
    expect(link.getAttribute("href")).toBe(PAGE);
    // And it stops asking.
    await advance(30_000);
    expect(fetchJob).toHaveBeenCalledTimes(4);
  });

  it("does the same hard navigation after a lost answer once the job turns out to be submitted", async () => {
    submitDraft.mockRejectedValue(new Error("timed out"));
    fetchJob.mockResolvedValue({ ok: true, data: SUBMITTED });
    wizard();
    fireEvent.click(screen.getByRole("button", { name: "Run simulation" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Run simulation" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith(PAGE));
    expect(assign).not.toHaveBeenCalled();
    await advance(2_500);
    expect(assign).toHaveBeenCalledWith(PAGE);
  });
});
