import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@/lib/repository/actions", () => ({ fetchDatasetById: vi.fn(async () => null), fetchModelInputById: vi.fn(async () => null) }));

import type { ComputeEstimate } from "@/lib/jobs/types";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { SpoolCheckState } from "@/lib/workspace/use-spool-check";
import { DraftReviewStep } from "@/components/workspace/draft-review-step";
import type { PublishedAnswerState } from "@/lib/workspace/use-published-answer";
import { fromJob, type DraftLocal } from "@/lib/workspace/draft-state";
import {
  FORK_PRECIP_INIT,
  FORK_REPAIRED_INIT,
  NET_GLOBAL,
  PRECIP_B,
  fakeDataTree,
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
    about: { name: "My run", description: "A test" },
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

function review(props: Partial<React.ComponentProps<typeof DraftReviewStep>> = {}) {
  const handlers = {
    onEditStep: vi.fn(),
    onNameChange: vi.fn(),
    onDescriptionChange: vi.fn(),
    onSlurmChange: vi.fn(),
    onParametersChange: vi.fn(),
    onSwapModelInput: vi.fn(),
  };
  render(
    <DraftReviewStep
      datasetId="snap-1"
      datasetTitle="Stored title"
      ctx={{ dataset, snapshotState: "found" }}
      local={LOCAL}
      recommended={dataset.simulation.recommendedCompute}
      submitArea={<div data-testid="submit-area">submit here</div>}
      {...handlers}
      {...props}
    />
  );
  return handlers;
}

/** The summary line whose label is `label`. */
const row = (label: string) => screen.getByText(label, { selector: "dt" }).parentElement as HTMLElement;

describe("DraftReviewStep: name and description", () => {
  const nameInput = () => screen.getByLabelText("Name") as HTMLInputElement;
  const descriptionInput = () => screen.getByLabelText(/^Description/) as HTMLTextAreaElement;

  it("has a focusable heading for the wizard to move focus to", () => {
    review();
    const heading = screen.getByRole("heading", { level: 2, name: "Review" });
    expect(heading.id).toBe("draft-step-review-heading");
    expect(heading.getAttribute("tabindex")).toBe("-1");
  });

  it("starts the step with them, before the summary, an empty Name showing an example and no generated name", () => {
    review({ local: { ...LOCAL, name: "", description: "" } });
    const sections = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(sections[0]).toBe("Name and description");
    expect(nameInput().value).toBe("");
    expect(nameInput().placeholder).toMatch(/^e\.g\. /);
    expect(nameInput().placeholder).not.toContain("Untitled");
    expect(descriptionInput().value).toBe("");
    const card = nameInput().closest("section")!;
    expect(card.compareDocumentPosition(row("Based on")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows what it is given, and reports what is typed, whole", () => {
    const { onNameChange, onDescriptionChange } = review();
    expect(nameInput().value).toBe("My run");
    expect(descriptionInput().value).toBe("A test");
    fireEvent.change(nameInput(), { target: { value: "Renamed" } });
    fireEvent.change(descriptionInput(), { target: { value: "New text" } });
    expect(onNameChange).toHaveBeenCalledWith("Renamed");
    expect(onDescriptionChange).toHaveBeenCalledWith("New text");
  });

  it("marks both for the wizard's focus", () => {
    review();
    expect(nameInput().getAttribute("data-draft-field")).toBe("name");
    expect(descriptionInput().getAttribute("data-draft-field")).toBe("description");
  });

  it("is not repeated as summary rows: the inputs are where they are edited", () => {
    review();
    expect(screen.queryByText("Name", { selector: "dt" })).toBeNull();
    expect(screen.queryByText("Description", { selector: "dt" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit name" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit description" })).toBeNull();
  });

  it("nudges, muted and without blocking, to name a draft that has no name", () => {
    review({ local: { ...LOCAL, name: "  " } });
    const nudge = screen.getByText("Add a name so you can find this snapshot draft later.");
    expect(nudge.className).toContain("text-muted-foreground");
    expect(nameInput().getAttribute("aria-describedby")).toContain(nudge.id);
    expect(screen.queryByRole("alert")).toBeNull();
    // The submit area is still there and is the caller's: nothing here holds it back.
    expect(screen.getByTestId("submit-area")).toBeTruthy();
  });

  it("says nothing about naming a draft that has a name", () => {
    review();
    expect(screen.queryByText(/Add a name/)).toBeNull();
  });

  it("shows what the server said about each, and ties it to the field", () => {
    review({ serverErrors: { name: "Name is too long.", description: "Description is too long." } });
    expect(nameInput().getAttribute("aria-invalid")).toBe("true");
    expect(nameInput().getAttribute("aria-describedby")).toContain(screen.getByText("Name is too long.").id);
    expect(descriptionInput().getAttribute("aria-describedby")).toContain(screen.getByText("Description is too long.").id);
  });

  it("switches both off while a submit is under way", () => {
    review({ disabled: true });
    expect(nameInput().matches(":disabled")).toBe(true);
    expect(descriptionInput().matches(":disabled")).toBe(true);
  });
});

describe("DraftReviewStep: compute", () => {
  const cores = () => screen.getByLabelText("Cores") as HTMLInputElement;

  it("is a Compute section after the summary, with the cores the draft asks for and the recommendation under them", () => {
    review();
    const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(titles.slice(0, 2)).toEqual(["Name and description", "Compute"]);
    expect(cores().value).toBe("8");
    expect(cores().getAttribute("data-draft-field")).toBe("cores");
    expect(screen.getByText("Recommended 16").id).toBe(
      cores().getAttribute("aria-describedby")!.split(" ").find((i) => i.endsWith("-cores-hint"))
    );
    const summary = row("Estimated run time").closest("section")!;
    expect(summary.compareDocumentPosition(cores()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The walltime is not the user's: no field for it.
    expect(screen.queryByLabelText(/Walltime/i)).toBeNull();
  });

  it("shows the recommendation as the placeholder of an empty field, and nothing when there is none", () => {
    const first = review({ local: { ...LOCAL, slurm: { cores: null } } });
    expect(cores().value).toBe("");
    expect(cores().getAttribute("placeholder")).toBe("16");
    expect(first).toBeTruthy();
    cleanup();
    review({ recommended: null, local: { ...LOCAL, slurm: { cores: null } } });
    expect(screen.queryByText(/^Recommended \d/)).toBeNull();
  });

  it("passes cores on", () => {
    const { onSlurmChange } = review();
    fireEvent.change(cores(), { target: { value: "4" } });
    expect(onSlurmChange).toHaveBeenCalledWith({ cores: 4 });
    fireEvent.change(cores(), { target: { value: "" } });
    expect(onSlurmChange).toHaveBeenLastCalledWith({ cores: null });
  });

  it("keeps a refused value's message under the field, from the checks and from the server", () => {
    review({ local: { ...LOCAL, slurm: { cores: 0 } } });
    expect(screen.getByText("Use a whole number from 1 to 128.")).toBeTruthy();
    expect(cores().getAttribute("aria-invalid")).toBe("true");
    cleanup();
    review({ serverErrors: { cores: "Too many cores." } });
    expect(screen.getByText("Too many cores.").previousElementSibling).toBe(cores());
  });

  it("warns next to the field when the cores are below the recommendation, and is not an error", () => {
    review({
      recommended: { cores: 64, walltime: "15:00" },
      local: { ...LOCAL, slurm: { cores: 1 } },
    });
    const warning = screen.getAllByText(/1 core is below the recommended 64/);
    expect(warning.length).toBeGreaterThan(0);
    expect(cores().getAttribute("aria-invalid")).not.toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Why?" }));
    expect(screen.getByText(/On Anvil's shared partition memory comes with cores/)).toBeTruthy();
  });

  it("says nothing about the time or about jobs, however long the reference simulation took", () => {
    review({ recommended: { cores: 16, walltime: "111:30:00" } });
    expect(screen.queryByText(/\d+ jobs/)).toBeNull();
    expect(screen.queryByText(/limit for one job|reference simulation took/)).toBeNull();
  });

  it("switches off while a submit is under way", () => {
    review({ disabled: true });
    expect(cores().matches(":disabled")).toBe(true);
  });
});

describe("DraftReviewStep: the summary", () => {
  it("is one list: based on, run period, output variables, output, cores, estimated run time", () => {
    review();
    expect(screen.getAllByRole("term").map((t) => t.textContent)).toEqual([
      "Based on",
      "Run period",
      "Output variables",
      "Post-processing",
      "Cores",
      "Estimated run time",
    ]);
    // Nothing is repeated as a card of its own.
    expect(screen.queryByRole("heading", { name: "Model snapshot" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Model input" })).toBeNull();
    expect(screen.queryByText("Needs attention")).toBeNull();
  });

  it("names the snapshot by its title, two lines at most, and links it to the repository with no Edit", () => {
    review();
    const based = row("Based on");
    // The snapshot's title, whole in the page, cut by CSS, and on hover.
    const title = within(based).getByText("Fake Snapshot");
    expect(title.getAttribute("title")).toBe("Fake Snapshot");
    expect(title.className).toContain("line-clamp-2");
    // The facts are plain phrases beside it, never a name.
    expect(within(based).getByText("WBM 23.9.0 · 2001 · 0.5°")).toBeTruthy();
    expect(based.textContent).not.toMatch(/Regional|Global/);
    expect(within(based).getByRole("link", { name: /View.*Fake Snapshot.*in the repository/ }).getAttribute("href")).toBe(
      "/repository/snap-1"
    );
    expect(within(based).queryByRole("button", { name: /Edit/ })).toBeNull();
  });

  it("sends each editable line to its field on the step that has it", () => {
    const { onEditStep } = review();
    const edits = [
      ["Edit run period", "region_period", "start"],
      ["Edit output variables", "outputs", "variables"],
    ] as const;
    for (const [name, step, field] of edits) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(onEditStep).toHaveBeenLastCalledWith(step, field);
    }
  });

  it("states the run period and the variables as a count with the first few", () => {
    review();
    expect(within(row("Run period")).getByText("2001-03-01 → 2001-06-30")).toBeTruthy();
    expect(within(row("Output variables")).getByText("2 selected")).toBeTruthy();
    expect(within(row("Output variables")).getByText(/discharge, runoff/)).toBeTruthy();
    expect(within(row("Output variables")).queryByRole("button", { name: "show all" })).toBeNull();
    expect(screen.queryByText("Spatial subset")).toBeNull();
    expect(screen.queryByText("Land surface and soil", { selector: "dt" })).toBeNull();
  });

  it("shows only the first few of many variables, and all of them on request", () => {
    const names = Array.from({ length: 51 }, (_, i) => `var${i}`);
    review({ local: { ...LOCAL, parameters: { ...LOCAL.parameters, variables: names } } });
    const line = row("Output variables");
    expect(within(line).getByText("51 selected")).toBeTruthy();
    expect(line.textContent).toContain("var0, var1, var2, var3 and 47 more");
    expect(line.textContent).not.toContain("var10");
    fireEvent.click(within(line).getByRole("button", { name: "show all" }));
    expect(line.textContent).toContain("var50");
    expect(within(line).getByRole("button", { name: "show fewer" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("shows a stored spatial subset and model parameters, and an empty variable list", () => {
    const { onEditStep } = review({
      local: {
        ...LOCAL,
        parameters: {
          ...LOCAL.parameters,
          variables: [],
          spatial_domain: { north: 5, south: -5, east: 5, west: -5 },
          custom_params: { a: "1", b: "2" },
        },
      },
    });
    expect(within(row("Spatial subset")).getByText("N5 S-5 E5 W-5")).toBeTruthy();
    // without the tree a key has no step of its own: it is listed under the first step that has parameters
    expect(within(row("Land surface and soil")).getByText("2 changed")).toBeTruthy();
    expect(within(row("Land surface and soil")).getByText("a = 1")).toBeTruthy();
    expect(within(row("Land surface and soil")).getByText("b = 2")).toBeTruthy();
    expect(within(row("Output variables")).getByText("None chosen")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit spatial subset" }));
    expect(onEditStep).toHaveBeenLastCalledWith("region_period", "spatial");
    fireEvent.click(screen.getByRole("button", { name: "Edit land surface and soil parameters" }));
    expect(onEditStep).toHaveBeenLastCalledWith("land", "custom");
  });

  describe("the changed model parameters", () => {
    const withChanges = (modelParameters?: ModelParametersState) =>
      review({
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
      const list = row("Land surface and soil");
      expect(within(list).getByText("3 changed")).toBeTruthy();
      const items = within(list).getAllByRole("listitem").map((li) => li.textContent);
      expect(items).toEqual([
        "Runoff from Glaciated Areas· switched offGlaciers",
        "Infiltration method· HBVwbmParam.Infiltration",
        "Runoff storage limit· 500 mmwbmParam.maxRffStorage",
      ]);
    });

    it("says a module is switched on and lists the datasets chosen for it by name", () => {
      review({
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
      const list = row("Land surface and soil");
      expect(within(list).getByText("3 changed")).toBeTruthy();
      const items = within(list).getAllByRole("listitem").map((li) => li.textContent);
      expect(items).toEqual([
        "Runoff from Glaciated Areas· switched onGlaciers",
        "Glacier area fraction· Glacier area fraction, 1 kmGlaciers.glArea= /wbm/data_init/glaciers/area_1km.init",
        "Glacier melt discharge· Glacier discharge, monthlyGlaciers.glMelt= /wbm/data_init/glaciers/discharge_m.init",
      ]);
    });

    it("lists a dataset the run copies as a copy of the original with what it sets, and a repair", () => {
      review({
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
      // one row for each step that holds a change: the precipitation in Climate, the glacier dataset in Land
      expect(within(row("Climate")).getByText("2 changed")).toBeTruthy();
      expect(within(row("Climate")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "Primary dataset· copy of merra2_prectotcorr_d.init, Var_Scale 95040, Units mm/dayMT_Precip.Primary= /wbm/data/climate/precip/merra2_prectotcorr_d.init",
        "Precipitation scale factor· 1.2MT_Precip.Scale",
      ]);
      expect(within(row("Land surface and soil")).getByText("1 changed")).toBeTruthy();
      expect(within(row("Land surface and soil")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "Glacier area fraction· copy of irrEfficiency.init (repaired)Glaciers.glArea= /wbm/data_init/irrigation/irrEfficiency.init",
      ]);
    });

    it("lists a copy even when no custom parameter is changed", () => {
      review({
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
      const items = within(row("Land surface and soil")).getAllByRole("listitem").map((li) => li.textContent);
      expect(items).toEqual([
        "Glaciers = ''",
        "wbmParam.Infiltration = HBV",
        "wbmParam.maxRffStorage = 500",
      ]);
    });

    it("has no row when nothing is changed", () => {
      review({ local: { ...LOCAL, parameters: { ...LOCAL.parameters, custom_params: {} } } });
      expect(screen.queryByText("Land surface and soil", { selector: "dt" })).toBeNull();
    });
  });

  it("shows the compute it will ask for, and where an unset value comes from", () => {
    review();
    expect(within(row("Cores")).getByText("8")).toBeTruthy();
    // The time is the snapshot's recommendation as it is, whatever the cores are.
    expect(row("Estimated run time").textContent).toContain("15 min · model snapshot's recommendation");
    expect(row("Cores").textContent).not.toContain("· recommended");
    expect(screen.queryByRole("button", { name: /Edit estimated run time|Edit walltime/ })).toBeNull();

    cleanup();
    review({ local: { ...LOCAL, slurm: { cores: null } } });
    expect(row("Cores").textContent).toContain("16 · recommended");
    expect(row("Estimated run time").textContent).toContain("15 min · model snapshot's recommendation");
  });

  it("says the low-cores warning once, under Cores, in one line, and only then", () => {
    const BIG = { cores: 64, walltime: "15:00" };
    review({ recommended: BIG, local: { ...LOCAL, slurm: { cores: 1 } } });
    const note = within(row("Cores")).getByText("1 core is below the recommended 64: the simulation may run out of memory.");
    expect(note.className).toContain("text-warning");
    expect(screen.queryByText(/On Anvil's shared partition/)).toBeNull();

    for (const cores of [64, null]) {
      cleanup();
      review({ recommended: BIG, local: { ...LOCAL, slurm: { cores } } });
      expect(screen.queryByText(/below the recommended/)).toBeNull();
    }
    cleanup();
    review({ recommended: null, local: { ...LOCAL, slurm: { cores: 1 } } });
    expect(screen.queryByText(/below the recommended/)).toBeNull();
  });

  it("shows the estimate of a run longer than one job whole, not cut to a job's limit, and never as jobs", () => {
    review({
      local: { ...LOCAL, slurm: { cores: null } },
      recommended: { cores: 16, walltime: "111:30:00" },
    });
    // 111 h 30 min, as recommended: no headroom.
    expect(row("Estimated run time").textContent).toContain("4 d 15 h · model snapshot's recommendation");
    expect(row("Estimated run time").textContent).not.toMatch(/limit for one job|\d+ jobs/);
  });

  it("adds the post-processing time to the estimate of a climatology choice, and says so", () => {
    const recommended = { cores: 16, walltime: "15:00", postProcessingWalltime: "1:00:00" };
    const local = (post_processing: "standard" | "climatology") => ({
      ...LOCAL,
      parameters: { ...LOCAL.parameters, post_processing },
      slurm: { cores: null },
    });
    review({ local: local("climatology"), recommended });
    expect(row("Estimated run time").textContent).toContain("1 h 15 min · model snapshot's recommendation + post-processing");
    cleanup();
    review({ local: local("standard"), recommended });
    expect(row("Estimated run time").textContent).toContain("15 min · model snapshot's recommendation");
    expect(row("Estimated run time").textContent).not.toContain("50%");
  });

  it("still summarises a draft whose snapshot is gone, with no link to it", () => {
    review({ ctx: { dataset: null, snapshotState: "gone" }, recommended: null });
    expect(within(row("Based on")).getByText("Stored title")).toBeTruthy();
    expect(within(row("Based on")).queryByRole("link")).toBeNull();
    expect(within(row("Cores")).getByText("8")).toBeTruthy();
  });

  it("shows a cleared date as missing", () => {
    review({ local: { ...LOCAL, parameters: { ...LOCAL.parameters, temporal_range_start: "" } } });
    expect(within(row("Run period")).getByText("No start date → 2001-06-30")).toBeTruthy();
  });
});

describe("DraftReviewStep: the rest", () => {
  it("renders the submit area it is given, last", () => {
    review();
    const area = screen.getByTestId("submit-area");
    expect(area.textContent).toBe("submit here");
    // After the summary and the cores beside its estimated run time.
    expect(area.previousElementSibling?.textContent).toContain("Compute");
    expect(area.previousElementSibling?.previousElementSibling?.textContent).toContain("Model inputs");
  });

  it("switches its Edit buttons off while a submit is under way", () => {
    review({ disabled: true });
    const off = (el: Element) => el.matches(":disabled");
    expect(off(screen.getByRole("button", { name: "Edit run period" }))).toBe(true);
    expect(off(screen.getByLabelText("Name"))).toBe(true);
  });
});

describe("DraftReviewStep: published results", () => {
  const answered: PublishedAnswerState = {
    status: "answered",
    answer: {
      answered: true,
      reasons: [],
      period: { start: "2001-01-01", end: "2001-12-31" },
      run_id: "WBM_test",
      files: [
        {
          group: "daily",
          variable: null,
          year: 2001,
          key: "k",
          url: "https://s3.example.org/openghm/k.nc",
          size: 3_145_728,
        },
      ],
    },
  };

  it("shows only the submit area when nothing is known or nothing answers", () => {
    review({ publishedAnswer: { status: "none" } });
    expect(screen.getByTestId("submit-area")).toBeTruthy();
    expect(screen.queryByText("This simulation has already been run")).toBeNull();
    expect(screen.queryByRole("link", { name: /^Download / })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows a skeleton, and no submit area, while the results are being looked up", () => {
    review({ publishedAnswer: { status: "loading" } });
    expect(screen.queryByTestId("submit-area")).toBeNull();
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-busy")).toBe("true");
    expect(status.textContent).toContain("Checking whether this is already published");
    expect(screen.queryByText("This simulation has already been run")).toBeNull();
    expect(screen.queryByRole("link", { name: /^Download / })).toBeNull();
  });

  it("replaces the submit card with the results card, and puts the submit area under it", () => {
    review({ publishedAnswer: answered });
    const heading = screen.getByRole("heading", { name: "Published results" });
    const area = screen.getByTestId("submit-area");
    // Below the card, outside the review panel.
    expect(heading.compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(area.closest(".divide-y")).toBeNull();
    expect(screen.getByRole("link", { name: "Download daily 2001" }).getAttribute("href")).toBe(
      "https://s3.example.org/openghm/k.nc"
    );
    expect(screen.getByText("3.0 MB")).toBeTruthy();
    // The summary is still there.
    expect(within(row("Run period")).getByText("2001-03-01 → 2001-06-30")).toBeTruthy();
  });

  it("opens with a warning notice above the summary rows when the draft is answered", () => {
    review({ publishedAnswer: answered });
    const notice = screen.getByRole("status");
    const title = within(notice).getByRole("heading", { name: "This simulation has already been run" });
    expect(notice.getAttribute("aria-labelledby")).toBe(title.id);
    expect(notice.textContent).toContain("no need to run it again");
    expect(notice.textContent).toContain("uses compute time on your allocation");
    expect(notice.className).toContain("text-warning");
    // Above the summary, and above the published files.
    const firstRow = screen.getByText("Run period");
    expect(notice.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      notice.compareDocumentPosition(screen.getByRole("heading", { name: "Published results" })) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("shows no such notice for none, loading or error", () => {
    for (const publishedAnswer of [{ status: "none" }, { status: "loading" }, { status: "error" }] as const) {
      review({ publishedAnswer });
      expect(screen.queryByText("This simulation has already been run")).toBeNull();
      cleanup();
    }
  });

  it("says the years come from the published simulation when the draft starts later than it", () => {
    // LOCAL starts 2001-03-01; the published simulation starts 2001-01-01.
    review({ publishedAnswer: answered });
    expect(screen.getByText(/whose spinup began earlier/)).toBeTruthy();
  });

  it("leaves that out when the draft starts where the published simulation does", () => {
    review({
      publishedAnswer: answered,
      local: { ...LOCAL, parameters: { ...LOCAL.parameters, temporal_range_start: "2001-01-01" } },
    });
    expect(screen.queryByText(/whose spinup began earlier/)).toBeNull();
  });

  it("offers the submit area as usual, with a small note, when the check failed", () => {
    review({ publishedAnswer: { status: "error" } });
    expect(screen.getByTestId("submit-area")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("couldn't check whether this is already published");
    expect(screen.getByRole("status").textContent).toContain("You can still submit it");
    expect(screen.queryByText("This simulation has already been run")).toBeNull();
    expect(screen.queryByRole("link", { name: /^Download / })).toBeNull();
  });
});

describe("DraftReviewStep: output", () => {
  const withOutput = (post_processing: "standard" | "climatology" | null) => ({
    ...LOCAL,
    parameters: { ...LOCAL.parameters, post_processing },
  });

  it("says Off for a draft with no choice on a standard snapshot", () => {
    review();
    expect(within(row("Post-processing")).getByText("Off")).toBeTruthy();
  });

  it("says On when the draft chose it, or has none and the snapshot's own is climatology", () => {
    review({ local: withOutput("climatology") });
    expect(within(row("Post-processing")).getByText("On")).toBeTruthy();
    cleanup();
    review({
      local: withOutput(null),
      ctx: { dataset: fakeDataset({ id: "snap-1", postProcessing: "climatology" }), snapshotState: "found" },
    });
    expect(within(row("Post-processing")).getByText("On")).toBeTruthy();
  });

  it("takes the draft's standard over the snapshot's climatology", () => {
    review({
      local: withOutput("standard"),
      ctx: { dataset: fakeDataset({ id: "snap-1", postProcessing: "climatology" }), snapshotState: "found" },
    });
    expect(within(row("Post-processing")).getByText("Off")).toBeTruthy();
  });

  it("sends Edit to the Post-processing control on Output", () => {
    const { onEditStep } = review();
    fireEvent.click(screen.getByRole("button", { name: "Edit post-processing" }));
    expect(onEditStep).toHaveBeenLastCalledWith("outputs", "postProcessing");
  });
});

describe("DraftReviewStep: the checks", () => {
  const ERROR = {
    rule: "dataset_file_coverage",
    level: "error" as const,
    message: "The dataset precip read by MT_Precip.Primary has no file for 2002-01-01.",
    paths: ["MT_Precip.Primary", "MT_Code_Name.Run_End"],
  };
  const WARN = {
    rule: "irr_outputs_without_irrigation",
    level: "warn" as const,
    message: "Irrigation is off, so WBM drops these irrigation re-use outputs without a word: runoff_irr.",
    paths: ["Output_vars", "Irrigation"],
  };
  const NOTE = {
    rule: "muskingum_note",
    level: "info" as const,
    message: "Muskingum routing suits coarse grids only.",
    paths: ["Routing.method"],
  };
  const ready = (errors = [ERROR], warnings = [WARN, NOTE]) =>
    ({ status: "ready", errors, warnings, filesChecked: true }) as const;

  it("says an error about a date under the run period, and nothing under the other rows", () => {
    review({ checks: ready() });
    const period = row("Run period");
    expect(within(period).getByText(ERROR.message).className).toContain("text-destructive");
    expect(within(row("Output variables")).queryByText(ERROR.message)).toBeNull();
    // said once under the period, though it concerns the end and not the start
    expect(screen.getAllByText(ERROR.message)).toHaveLength(1);
  });

  it("does not say an error that is about no date under the run period", () => {
    review({ checks: ready([{ ...ERROR, paths: ["Output_vars", "Runoff_mask"] }]) });
    expect(screen.queryByText(ERROR.message)).toBeNull();
  });

  it("lists the warnings and the notes under 'Heads up', a note muted", () => {
    review({ checks: ready() });
    const card = screen.getByRole("heading", { name: "Heads up" }).closest("section") as HTMLElement;
    expect(within(card).getByText(WARN.message).closest("li")?.className).toContain("text-warning");
    expect(within(card).getByText(NOTE.message).closest("li")?.className).toContain("text-muted-foreground");
    // the errors are the submit card's
    expect(within(card).queryByText(ERROR.message)).toBeNull();
  });

  it("has no 'Heads up' card when there is nothing to warn about", () => {
    review({ checks: ready([], []) });
    expect(screen.queryByRole("heading", { name: "Heads up" })).toBeNull();
  });

  it("says that it is checking, and keeps the submit area", () => {
    review({ checks: { status: "loading" } });
    expect(screen.getByRole("status").textContent).toContain("Checking that the datasets cover the run");
    expect(screen.getByTestId("submit-area")).toBeTruthy();
  });

  it("says that the check failed and that a submit checks it too", () => {
    review({ checks: { status: "error" } });
    expect(screen.getByRole("status").textContent).toContain("We couldn't check the run against its datasets");
    expect(screen.getByTestId("submit-area")).toBeTruthy();
  });

  it("says nothing when nothing was asked", () => {
    review();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Heads up" })).toBeNull();
  });
});

describe("DraftReviewStep: the estimate of the snapshot's measured run (ADR 0048)", () => {
  const ESTIMATE: ComputeEstimate = {
    cores: 3,
    walltime: "6:45:00",
    walltime_seconds: 24300,
    estimated_seconds: 16200,
    memory_bytes: 7_600_000_000,
    basis: "measured",
    simulated_days: 41,
    reference_days: 41,
    capped: false,
    reference: {},
  };
  const ready = (compute: ComputeEstimate | null): DraftChecksState => ({
    status: "ready",
    errors: [],
    warnings: [],
    filesChecked: true,
    compute,
  });

  it("shows a measured estimate in place of the recommendation", () => {
    review({ checks: ready(ESTIMATE) });
    expect(row("Cores").textContent).toContain("3 · for about 7.6 GB of memory");
    expect(row("Cores").textContent).not.toContain("recommended");
    expect(row("Estimated run time").textContent).toContain(
      "4 h 30 min · measured for this model snapshot" + "Asks SLURM for 6 h 45 min."
    );
    expect(row("Estimated run time").textContent).not.toContain("recommendation");
  });

  it("shows a range with its note when the cache makes the run shorter", () => {
    review({ checks: ready({ ...ESTIMATE, estimated_seconds_again: 9000 }) });
    const text = row("Estimated run time").textContent ?? "";
    expect(text).toContain("2 h 30 min – 4 h 30 min · measured for this model snapshot");
    expect(text).toContain("the shorter time is when the cache already holds this draft's inputs");
    expect(text).toContain("Asks SLURM for 6 h 45 min.");
  });

  it("shows the single time without a shorter one", () => {
    review({ checks: ready({ ...ESTIMATE, estimated_seconds_again: null }) });
    expect(row("Estimated run time").textContent).not.toContain("–");
    expect(row("Estimated run time").textContent).not.toContain("the shorter time");
  });

  it("says a time scaled to the chosen river network", () => {
    review({ checks: ready({ ...ESTIMATE, basis: "scaled_network" }) });
    expect(row("Estimated run time").textContent).toContain("4 h 30 min · scaled to the chosen river network");
  });

  it("says when the chosen river network's cost is not estimated", () => {
    review({ checks: ready({ ...ESTIMATE, basis: "network_not_estimated" }) });
    expect(row("Estimated run time").textContent).toContain("· the chosen river network's cost is not estimated");
  });

  it("says a run cut to one job's limit goes on in more than one job", () => {
    review({ checks: ready({ ...ESTIMATE, capped: true, walltime: "96:00:00", walltime_seconds: 345600 }) });
    expect(row("Estimated run time").textContent).toContain(
      "Asks SLURM for 4 d; the run goes on in more than one job."
    );
  });

  describe("with the spool check's answer (ADR 0049)", () => {
    const WITH_AGAIN = { ...ESTIMATE, estimated_seconds_again: 9000 };
    const answer = (state: "cached" | "partial" | "none" | "unknown"): SpoolCheckState => ({
      status: "ready",
      check: {
        state,
        variant: "192d4da7",
        needed: 730,
        missing: state === "cached" ? 0 : 12,
        years: [2000, 2001],
        checked_at: new Date(2026, 10, 24, 9, 5).toISOString(),
      },
    });
    const time = () => row("Estimated run time").textContent ?? "";

    it("shows the cached run's time alone, with when it was checked", () => {
      review({ checks: ready(WITH_AGAIN), spool: answer("cached") });
      expect(time()).toContain("2 h 30 min · measured for this model snapshot");
      expect(time()).not.toContain("–");
      expect(time()).toContain("This draft's days are in the cache (checked 09:05)");
      expect(time()).not.toContain("the shorter time");
      expect(time()).toContain("Asks SLURM for 6 h 45 min.");
    });

    it("shows the first run's time alone when nothing is cached", () => {
      review({ checks: ready(WITH_AGAIN), spool: answer("none") });
      expect(time()).toContain("4 h 30 min · measured");
      expect(time()).not.toContain("–");
      expect(time()).toContain("The first run of these inputs builds its days");
    });

    it("shows the first run's time alone when part is cached", () => {
      review({ checks: ready(WITH_AGAIN), spool: answer("partial") });
      expect(time()).toContain("4 h 30 min · measured");
      expect(time()).toContain("Part of this draft's days are cached; the first run builds the rest");
    });

    it("keeps the range when the answer is unknown or failed, or there is none", () => {
      for (const spool of [answer("unknown"), { status: "failed" } as SpoolCheckState, { status: "none" } as SpoolCheckState, undefined]) {
        cleanup();
        review({ checks: ready(WITH_AGAIN), spool });
        expect(time()).toContain("2 h 30 min – 4 h 30 min");
        expect(time()).toContain("the shorter time is when the cache already holds this draft's inputs");
        expect(time()).not.toContain("Checking the cache");
      }
    });

    it("keeps the range and says it is checking while the answer is pending", () => {
      review({ checks: ready(WITH_AGAIN), spool: { status: "pending" } });
      expect(time()).toContain("2 h 30 min – 4 h 30 min");
      expect(time()).toContain("Checking the cache…");
      expect(screen.getByTestId("submit-area")).toBeTruthy();
    });
  });

  it("keeps the recommendation's lines without an estimate", () => {
    review({ checks: ready(null), local: { ...LOCAL, slurm: { cores: null } } });
    expect(row("Cores").textContent).toContain("16 · recommended");
    expect(row("Estimated run time").textContent).toContain("· model snapshot's recommendation");
    expect(row("Estimated run time").textContent).not.toContain("Asks SLURM");
  });
});

describe("DraftReviewStep: the region and the climate forcing", () => {
  const READY: ModelParametersState = { status: "ready", tree: fakeDataTree() };

  it("names the region without flow direction, and the climate datasets, each with an Edit to its step", () => {
    const { onEditStep } = review({ modelParameters: READY });
    expect(within(row("Region")).getByText("Wyoming 5 arc-minute")).toBeTruthy();
    const climate = row("Climate forcing");
    expect(climate.textContent).toContain("Precipitation: A precipitation");
    expect(climate.textContent).toContain("Mean daily air temperature: A air temperature");
    fireEvent.click(screen.getByRole("button", { name: "Edit region" }));
    expect(onEditStep).toHaveBeenLastCalledWith("region_period", "custom");
    fireEvent.click(screen.getByRole("button", { name: "Edit climate forcing" }));
    expect(onEditStep).toHaveBeenLastCalledWith("climate", "custom");
  });

  it("names the datasets the draft chose", () => {
    review({
      modelParameters: READY,
      local: {
        ...LOCAL,
        parameters: { ...LOCAL.parameters, custom_params: { Network: NET_GLOBAL, "MT_Precip.Primary": PRECIP_B } },
      },
    });
    expect(within(row("Region")).getByText("Global 5 arc-minute")).toBeTruthy();
    expect(row("Climate forcing").textContent).toContain("Precipitation: B precipitation");
  });

  it("puts the region before the run period, and the climate forcing after it", () => {
    review({ modelParameters: READY });
    const labels = Array.from(document.querySelectorAll("dt")).map((e) => e.textContent);
    expect(labels.indexOf("Region")).toBe(labels.indexOf("Run period") - 1);
    expect(labels.indexOf("Climate forcing")).toBe(labels.indexOf("Run period") + 1);
  });

  it("leaves both out while the parameter tree is not there", () => {
    review();
    expect(screen.queryByText("Region", { selector: "dt" })).toBeNull();
    expect(screen.queryByText("Climate forcing", { selector: "dt" })).toBeNull();
  });
});

describe("DraftReviewStep: the parts that moved here from the Data and Model steps", () => {
  const READY: ModelParametersState = { status: "ready", tree: fakeModelParameters() };

  it("lists the model inputs the run reads in a closed disclosure after the summary", () => {
    review({ modelParameters: READY });
    const disclosure = screen.getByRole("button", { name: /^Model inputs \(/ });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows the run's details from the tree's review group, with no search or filter", () => {
    review({ modelParameters: READY });
    // the draft's Name and Description are the only ones asked for; the init's own are behind a button
    expect(screen.queryByLabelText("Run description")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Show description in the init/i }));
    expect(screen.getByRole("heading", { level: 3, name: "Run details" })).toBeTruthy();
    expect(screen.getByLabelText("Run description")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("writes a run detail into custom_params with the rest of the parameters", () => {
    const { onParametersChange } = review({ modelParameters: READY });
    fireEvent.click(screen.getByRole("button", { name: /Show description in the init/i }));
    fireEvent.change(screen.getByLabelText("Run description"), { target: { value: "Dry year" } });
    expect(onParametersChange).toHaveBeenCalledWith({ ...LOCAL.parameters, custom_params: { Comment: "Dry year" } });
  });

  it("lists a change the tree has no field for, with a Remove that takes it out", () => {
    const { onParametersChange } = review({
      modelParameters: READY,
      local: { ...LOCAL, parameters: { ...LOCAL.parameters, custom_params: { "Nothing.There": "1" } } },
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove Nothing.There" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...LOCAL.parameters, custom_params: null });
  });
});
