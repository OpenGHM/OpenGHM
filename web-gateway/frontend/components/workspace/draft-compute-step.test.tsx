import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SettingsPageProvider } from "@/components/workspace/draft-step-heading";
import { DraftComputeStep } from "@/components/workspace/draft-compute-step";
import type { ComputeEstimate } from "@/lib/jobs/types";
import { fromJob, type DraftLocal } from "@/lib/workspace/draft-state";
import { fakeDataset, fakeDraft } from "@/lib/workspace/fixtures";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { SpoolCheckState } from "@/lib/workspace/use-spool-check";

afterEach(cleanup);

const dataset = fakeDataset({ id: "snap-1" });

const LOCAL: DraftLocal = fromJob(
  fakeDraft("DRAFT", {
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

function compute(props: Partial<React.ComponentProps<typeof DraftComputeStep>> = {}) {
  const onSlurmChange = vi.fn();
  render(
    <DraftComputeStep
      ctx={{ dataset, snapshotState: "found" }}
      local={LOCAL}
      recommended={dataset.simulation.recommendedCompute}
      checks={{ status: "none" }}
      onSlurmChange={onSlurmChange}
      {...props}
    />
  );
  return { onSlurmChange };
}

/** The tile of the figures whose label is `label`. */
const tile = (label: string) => screen.getByText(label, { selector: "p" }).parentElement as HTMLElement;
const chip = (name: string | RegExp) => screen.getByRole("button", { name });

describe("DraftComputeStep: cores", () => {
  const cores = () => screen.getByLabelText("Cores") as HTMLInputElement;

  it("has a focusable heading for the page to move focus to", () => {
    render(
      <SettingsPageProvider value>
        <DraftComputeStep
          ctx={{ dataset, snapshotState: "found" }}
          local={LOCAL}
          recommended={null}
          checks={{ status: "none" }}
          onSlurmChange={() => {}}
        />
      </SettingsPageProvider>
    );
    const heading = screen.getByRole("heading", { level: 2, name: "Compute" });
    expect(heading.id).toBe("draft-step-review-heading");
    expect(heading.getAttribute("tabindex")).toBe("-1");
  });

  it("has the cores the draft asks for, a stepper and quick choices with the recommendation, then the figures", () => {
    compute();
    expect(cores().value).toBe("8");
    expect(cores().getAttribute("data-draft-field")).toBe("cores");
    expect(chip("16 · recommended").getAttribute("aria-pressed")).toBe("false");
    expect(chip("8").getAttribute("aria-pressed")).toBe("true");
    for (const n of ["2", "4"]) expect(chip(n).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("group", { name: "Quick choices" })).toBeTruthy();
    const estimate = tile("Estimated time");
    expect(cores().compareDocumentPosition(estimate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The walltime is not the user's: no field for it.
    expect(screen.queryByLabelText(/Walltime/i)).toBeNull();
  });

  it("shows the recommendation as the placeholder of an empty field, and nothing when there is none", () => {
    compute({ local: { ...LOCAL, slurm: { cores: null } } });
    expect(cores().value).toBe("");
    expect(cores().getAttribute("placeholder")).toBe("16");
    expect(chip("16 · recommended").getAttribute("aria-pressed")).toBe("true");
    cleanup();
    compute({ recommended: null, local: { ...LOCAL, slurm: { cores: null } } });
    expect(screen.queryByText(/· recommended/)).toBeNull();
    expect(chip("8").getAttribute("aria-pressed")).toBe("false");
  });

  it("steps the cores by one, from the recommendation when none is set, and not below 1", () => {
    const { onSlurmChange } = compute();
    fireEvent.click(screen.getByRole("button", { name: "More cores" }));
    expect(onSlurmChange).toHaveBeenLastCalledWith({ cores: 9 });
    fireEvent.click(screen.getByRole("button", { name: "Fewer cores" }));
    expect(onSlurmChange).toHaveBeenLastCalledWith({ cores: 7 });
    cleanup();
    const again = compute({ local: { ...LOCAL, slurm: { cores: null } } });
    fireEvent.click(screen.getByRole("button", { name: "Fewer cores" }));
    expect(again.onSlurmChange).toHaveBeenLastCalledWith({ cores: 15 });
    cleanup();
    compute({ local: { ...LOCAL, slurm: { cores: 1 } } });
    expect((screen.getByRole("button", { name: "Fewer cores" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sets the cores from a quick choice, and the recommended one leaves them empty", () => {
    const { onSlurmChange } = compute();
    fireEvent.click(chip("4"));
    expect(onSlurmChange).toHaveBeenLastCalledWith({ cores: 4 });
    fireEvent.click(chip("16 · recommended"));
    expect(onSlurmChange).toHaveBeenLastCalledWith({ cores: null });
  });

  it("offers the recommendation once when it is one of the other quick choices", () => {
    compute({ recommended: { cores: 4, walltime: "15:00" } });
    expect(screen.getAllByRole("button", { name: /^4/ })).toHaveLength(1);
    expect(chip("4 · recommended")).toBeTruthy();
  });

  it("passes cores on", () => {
    const { onSlurmChange } = compute();
    fireEvent.change(cores(), { target: { value: "4" } });
    expect(onSlurmChange).toHaveBeenCalledWith({ cores: 4 });
    fireEvent.change(cores(), { target: { value: "" } });
    expect(onSlurmChange).toHaveBeenLastCalledWith({ cores: null });
  });

  it("keeps a refused value's message under the field, from the checks and from the server", () => {
    compute({ local: { ...LOCAL, slurm: { cores: 0 } } });
    expect(screen.getByText("Use a whole number from 1 to 128.")).toBeTruthy();
    expect(cores().getAttribute("aria-invalid")).toBe("true");
    cleanup();
    compute({ serverErrors: { cores: "Too many cores." } });
    expect(cores().getAttribute("aria-describedby")!.split(" ")).toContain(screen.getByText("Too many cores.").id);
  });

  it("warns next to the field when the cores are below the recommendation, and is not an error", () => {
    compute({ recommended: { cores: 64, walltime: "15:00" }, local: { ...LOCAL, slurm: { cores: 1 } } });
    expect(screen.getAllByText(/1 core is below the recommended 64/).length).toBeGreaterThan(0);
    expect(cores().getAttribute("aria-invalid")).not.toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Why?" }));
    expect(screen.getByText(/On Anvil's shared partition each core brings about/)).toBeTruthy();
  });

  it("says the low-cores warning once, in the warning colour, and only then", () => {
    const BIG = { cores: 64, walltime: "15:00" };
    compute({ recommended: BIG, local: { ...LOCAL, slurm: { cores: 1 } } });
    const note = screen.getByText(/1 core is below the recommended 64: the simulation may run out of memory\./);
    expect(note.closest("div")?.className).toContain("text-warning");
    for (const cores of [64, null]) {
      cleanup();
      compute({ recommended: BIG, local: { ...LOCAL, slurm: { cores } } });
      expect(screen.queryByText(/below the recommended/)).toBeNull();
    }
    cleanup();
    compute({ recommended: null, local: { ...LOCAL, slurm: { cores: 1 } } });
    expect(screen.queryByText(/below the recommended/)).toBeNull();
  });

  it("says nothing about the time or about jobs, however long the reference simulation took", () => {
    compute({ recommended: { cores: 16, walltime: "111:30:00" } });
    expect(screen.queryByText(/\d+ jobs/)).toBeNull();
    expect(screen.queryByText(/limit for one job|reference simulation took/)).toBeNull();
  });

  it("shows a short placeholder and says why when no run can be sized yet", () => {
    compute({ recommended: null, local: { ...LOCAL, slurm: { cores: null } } });
    expect(cores().placeholder).toBe("Auto");
    expect(screen.getByText(/Chosen for you once the run can be sized/)).toBeTruthy();
    expect(tile("Estimated time").textContent).toContain("Not known");
    expect(tile("Estimated time").textContent).toContain("This snapshot has no recommended run time on record.");
  });

  it("says a code draft's time waits for the river network and the run period", () => {
    compute({
      recommended: null,
      ctx: { dataset: null, snapshotState: "found", code: { name: "WBM", version: "26.10.0", title: "WBM 26.10.0", variables: [] } },
      local: { ...LOCAL, slurm: { cores: null } },
    });
    expect(tile("Estimated time").textContent).toContain("Estimated once the river network and the run period are chosen.");
  });

  it("switches off while a submit is under way", () => {
    compute({ disabled: true });
    expect(cores().matches(":disabled")).toBe(true);
  });
});

describe("DraftComputeStep: the estimate from the recommendation", () => {
  it("shows the compute it will ask for, and where an unset value comes from", () => {
    compute();
    expect(tile("Estimated time").textContent).toContain("15 minModel snapshot's recommendation");
    expect(tile("Time limit").textContent).toContain("37 min 30 sHow long SLURM lets the job run: the estimate plus 50% and 15 minutes to fetch and check the inputs, set by the gateway.At most 96 h a job and 2 weeks in all: a longer run goes on in a next job.");
    expect(tile("Time limit").textContent).not.toContain("more than one job");
    expect(screen.queryByText("Input cache")).toBeNull();
    expect(chip("16 · recommended").getAttribute("aria-pressed")).toBe("false");
    cleanup();
    compute({ local: { ...LOCAL, slurm: { cores: null } } });
    expect(chip("16 · recommended").getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the estimate of a run longer than one job whole, not cut to a job's limit, and never as jobs", () => {
    compute({ local: { ...LOCAL, slurm: { cores: null } }, recommended: { cores: 16, walltime: "111:30:00" } });
    expect(tile("Estimated time").textContent).toContain("4 d 15 hModel snapshot's recommendation");
    expect(tile("Estimated time").textContent).not.toMatch(/limit for one job|\d+ jobs/);
    expect(tile("Time limit").textContent).toContain("4 dCapped at 96 h a job: the estimate plus 50% and 15 minutes to fetch and check the inputs is longer.The run goes on in next jobs, up to 2 weeks in all.");
    expect(tile("Time limit").textContent).not.toContain("How long SLURM lets the job run");
  });

  it("adds the post-processing time to the estimate of a climatology choice, and says so", () => {
    const recommended = { cores: 16, walltime: "15:00", postProcessingWalltime: "1:00:00" };
    const local = (post_processing: "standard" | "climatology") => ({
      ...LOCAL,
      parameters: { ...LOCAL.parameters, post_processing },
      slurm: { cores: null },
    });
    compute({ local: local("climatology"), recommended });
    expect(tile("Estimated time").textContent).toContain("1 h 15 minModel snapshot's recommendation + post-processing");
    cleanup();
    compute({ local: local("standard"), recommended });
    expect(tile("Estimated time").textContent).toContain("15 minModel snapshot's recommendation");
    expect(tile("Estimated time").textContent).not.toContain("post-processing");
  });

  it("still shows the cores of a draft whose snapshot is gone, and no figures it cannot know", () => {
    compute({ ctx: { dataset: null, snapshotState: "gone" }, recommended: null });
    expect((screen.getByLabelText("Cores") as HTMLInputElement).value).toBe("8");
    expect(tile("Estimated time").textContent).toContain("Not known");
    expect(screen.queryByText("Time limit")).toBeNull();
  });

  it("says what is the gateway's, and that a longer run continues in the next job", () => {
    compute();
    expect(screen.getByText("Account and partition are the gateway's. A run longer than one job continues in the next one.")).toBeTruthy();
  });
});

describe("DraftComputeStep: the checks", () => {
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
  const ERROR = {
    rule: "dataset_file_coverage",
    level: "error" as const,
    message: "The dataset precip read by MT_Precip.Primary has no file for 2002-01-01.",
    paths: ["MT_Precip.Primary", "MT_Code_Name.Run_End"],
  };
  const ready = (errors = [ERROR], warnings = [WARN, NOTE]) =>
    ({ status: "ready", errors, warnings, filesChecked: true }) as const;

  it("lists the warnings and the notes under 'Heads up', a note muted, and not the errors", () => {
    compute({ checks: ready() });
    const card = screen.getByRole("heading", { name: "Heads up" }).closest("section") as HTMLElement;
    expect(within(card).getByText(WARN.message).closest("li")?.className).toContain("text-warning");
    expect(within(card).getByText(NOTE.message).closest("li")?.className).toContain("text-muted-foreground");
    expect(screen.queryByText(ERROR.message)).toBeNull();
  });

  it("has no 'Heads up' card when there is nothing to warn about", () => {
    compute({ checks: ready([], []) });
    expect(screen.queryByRole("heading", { name: "Heads up" })).toBeNull();
  });

  it("says that it is checking", () => {
    compute({ checks: { status: "loading" } });
    expect(screen.getByRole("status").textContent).toContain("Checking that the datasets cover the run");
  });

  it("says that the check failed and that a submit checks it too", () => {
    compute({ checks: { status: "error" } });
    expect(screen.getByRole("status").textContent).toContain("We couldn't check the run against its datasets");
  });

  it("says nothing when nothing was asked", () => {
    compute();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Heads up" })).toBeNull();
  });
});

describe("DraftComputeStep: the estimate of the snapshot's measured run (ADR 0048)", () => {
  const ESTIMATE: ComputeEstimate = {
    cores: 3,
    walltime: "8:06:00",
    walltime_seconds: 29160,
    estimated_seconds: 16200,
    memory_bytes: 7_600_000_000,
    basis: "measured",
    simulated_days: 41,
    reference_days: 41,
    capped: false,
    reference: {},
  };
  const ready = (estimate: ComputeEstimate | null): DraftChecksState => ({
    status: "ready",
    errors: [],
    warnings: [],
    filesChecked: true,
    compute: estimate,
  });

  it("shows a measured estimate in place of the recommendation", () => {
    compute({ checks: ready(ESTIMATE) });
    expect(tile("Estimated time").textContent).toContain("4 h 30 minMeasured for this model snapshot");
    expect(tile("Estimated time").textContent).not.toContain("recommendation");
    expect(tile("Time limit").textContent).toContain("8 h 6 minHow long SLURM lets the job run: the estimate plus 80% and 15 minutes to fetch and check the inputs, set by the gateway.");
  });

  it("says a code basis' limit the same way", () => {
    compute({ checks: ready({ ...ESTIMATE, basis: "cells" }) });
    expect(tile("Time limit").textContent).toContain("the estimate plus 80% and 15 minutes to fetch and check the inputs");
    cleanup();
    compute({ checks: ready({ ...ESTIMATE, basis: "cells", capped: true }) });
    expect(tile("Time limit").textContent).toContain("and 15 minutes to fetch and check the inputs is longer");
  });

  it("draws the memory the run needs against what the cores give, from the estimate", () => {
    compute({ checks: ready(ESTIMATE), local: { ...LOCAL, slurm: { cores: 3 } } });
    expect(screen.getByRole("img", { name: "The run needs about 7.6 GB; 3 cores give 5.7 GB" })).toBeTruthy();
    expect(screen.getByText("7.6 GB needed of 5.7 GB")).toBeTruthy();
    expect(screen.getByText("Given by 3 cores (1.9 GB each)")).toBeTruthy();
  });

  it("draws no memory without an estimate", () => {
    compute({ checks: ready(null) });
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText("Memory")).toBeNull();
  });

  it("shows a range with its note when the cache makes the run shorter", () => {
    compute({ checks: ready({ ...ESTIMATE, estimated_seconds_again: 9000 }) });
    const text = tile("Estimated time").textContent ?? "";
    expect(text).toContain("2 h 30 min – 4 h 30 minMeasured for this model snapshot");
    expect(text).toContain("the shorter time is when the cache already holds this draft's inputs");
    expect(tile("Time limit").textContent).toContain("8 h 6 min");
  });

  it("says the limit is lower when the inputs are cached at submit, only when a shorter time exists", () => {
    compute({ checks: ready({ ...ESTIMATE, estimated_seconds_again: 9000 }) });
    expect(tile("Time limit").textContent).toContain("If the inputs are cached when you submit, the limit is lower");
    cleanup();
    compute({ checks: ready({ ...ESTIMATE, estimated_seconds_again: null }) });
    expect(tile("Time limit").textContent).not.toContain("cached when you submit");
  });

  it("does not show the snapshot's own cores while the checks are still being asked", () => {
    compute({ checks: { status: "loading" }, local: { ...LOCAL, slurm: { cores: null } } });
    const cores = screen.getByLabelText("Cores") as HTMLInputElement;
    expect(cores.getAttribute("placeholder")).toBe("…");
    expect(screen.queryByText(/· recommended/)).toBeNull();
    expect(screen.getByText(/Sizing the run…/)).toBeTruthy();
    cleanup();
    compute({ checks: ready(ESTIMATE), local: { ...LOCAL, slurm: { cores: null } } });
    expect((screen.getByLabelText("Cores") as HTMLInputElement).getAttribute("placeholder")).toBe("3");
  });

  it("says more cores add memory, and none past 8 add speed, beside the memory bar", () => {
    compute({ checks: ready(ESTIMATE) });
    expect(screen.getByText(/More cores add memory\. WBM uses at most 8 threads, so cores past 8 do not speed it up/)).toBeTruthy();
  });

  it("shows the single time without a shorter one", () => {
    compute({ checks: ready({ ...ESTIMATE, estimated_seconds_again: null }) });
    expect(tile("Estimated time").textContent).not.toContain("–");
    expect(tile("Estimated time").textContent).not.toContain("the shorter time");
  });

  it("says a time scaled to the chosen river network", () => {
    compute({ checks: ready({ ...ESTIMATE, basis: "scaled_network" }) });
    expect(tile("Estimated time").textContent).toContain("4 h 30 minRaised for a larger river network, never below the snapshot's measured run");
  });

  it("says when the chosen river network's cost is not estimated", () => {
    compute({ checks: ready({ ...ESTIMATE, basis: "network_not_estimated" }) });
    expect(tile("Estimated time").textContent).toContain("The chosen river network's cost is not estimated");
  });

  it("says plainly that a run over the two-week limit is over it, and what to change", () => {
    compute({ local: { ...LOCAL, slurm: { cores: null } }, recommended: { cores: 16, walltime: "400:00:00" } });
    const text = tile("Time limit").textContent ?? "";
    expect(text).toContain("The run is over the 2 weeks limit. Shorten the period or lower the spin-up loops.");
    expect(text).not.toContain("goes on in next jobs");
    cleanup();
    compute({ checks: ready({ ...ESTIMATE, capped: true, estimated_seconds: 20 * 86400, walltime: "96:00:00", walltime_seconds: 345600 }) });
    expect(tile("Time limit").textContent).toContain("Shorten the period or lower the spin-up loops.");
    cleanup();
    // within two weeks, a longer run still goes on in a next job
    compute({ checks: ready({ ...ESTIMATE, capped: true, estimated_seconds: 9 * 86400, walltime: "96:00:00", walltime_seconds: 345600 }) });
    expect(tile("Time limit").textContent).toContain("goes on in next jobs");
  });

  it("says a run cut to one job's limit goes on in more than one job", () => {
    compute({ checks: ready({ ...ESTIMATE, capped: true, walltime: "96:00:00", walltime_seconds: 345600 }) });
    expect(tile("Time limit").textContent).toContain("4 dCapped at 96 h a job: the estimate plus 80% and 15 minutes to fetch and check the inputs is longer.The run goes on in next jobs, up to 2 weeks in all.");
    cleanup();
    // ADR 0037: the limit is said as a time, never as a number of jobs
    compute({ checks: ready({ ...ESTIMATE, capped: true, estimated_seconds: 9 * 86400, walltime: "96:00:00", walltime_seconds: 345600 }) });
    expect(tile("Time limit").textContent).not.toMatch(/about \d/);
  });

  it("agrees with itself: the stepper, the memory bar and its legend all use the estimate's cores, not the snapshot's", () => {
    // The snapshot recommends 16 for its own run; this draft's run needs 3 (the estimate), which is what is asked.
    compute({ checks: ready(ESTIMATE), local: { ...LOCAL, slurm: { cores: null } } });
    const cores = screen.getByLabelText("Cores") as HTMLInputElement;
    expect(cores.placeholder).toBe(String(ESTIMATE.cores));
    expect(chip(`${ESTIMATE.cores} · recommended`).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "16 · recommended" })).toBeNull();
    expect(screen.getByText(new RegExp(`Given by ${ESTIMATE.cores} cores`))).toBeTruthy();
  });

  it("keeps the draft's own cores when they are above what the estimate needs", () => {
    compute({ checks: ready({ ...ESTIMATE, cores: 20 }), local: { ...LOCAL, slurm: { cores: 20 } } });
    expect((screen.getByLabelText("Cores") as HTMLInputElement).value).toBe("20");
    expect(screen.getByText("Given by 20 cores (1.9 GB each)")).toBeTruthy();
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
    const time = () => tile("Estimated time").textContent ?? "";
    const cache = () => tile("Input cache").textContent ?? "";

    it("shows the cached run's time alone, with when it was checked", () => {
      compute({ checks: ready(WITH_AGAIN), spool: answer("cached") });
      expect(time()).toContain("2 h 30 minMeasured for this model snapshot");
      expect(time()).not.toContain("–");
      expect(cache()).toContain("CachedThis draft's days are in the cache (checked 09:05)");
      expect(tile("Input cache").querySelector(".text-success")?.textContent).toBe("Cached");
      expect(time()).not.toContain("the shorter time");
    });

    it("shows the first run's time alone when nothing is cached", () => {
      compute({ checks: ready(WITH_AGAIN), spool: answer("none") });
      expect(time()).toContain("4 h 30 minMeasured");
      expect(time()).not.toContain("–");
      expect(cache()).toContain("Not cachedThe first run of these inputs builds its days");
    });

    it("shows the first run's time alone when part is cached", () => {
      compute({ checks: ready(WITH_AGAIN), spool: answer("partial") });
      expect(time()).toContain("4 h 30 minMeasured");
      expect(cache()).toContain("Partly cachedPart of this draft's days are cached; the first run builds the rest");
    });

    it("says the cache could not be checked when the answer is unknown or failed, instead of the static note", () => {
      for (const spool of [answer("unknown"), { status: "failed" } as SpoolCheckState]) {
        cleanup();
        compute({ checks: ready(WITH_AGAIN), spool });
        expect(time()).toContain("2 h 30 min – 4 h 30 min");
        expect(time()).not.toContain("the shorter time is when the cache already holds this draft's inputs");
        expect(screen.getByText("Input cache")).toBeTruthy();
        expect(screen.getByText("Not checked")).toBeTruthy();
        expect(screen.getByText(/Could not check Anvil's input cache now/)).toBeTruthy();
        expect(screen.queryByText(/the limit is lower/)).toBeNull();
      }
    });

    it("keeps the range when there is no answer because none was asked", () => {
      for (const spool of [{ status: "none" } as SpoolCheckState, undefined]) {
        cleanup();
        compute({ checks: ready(WITH_AGAIN), spool });
        expect(time()).toContain("2 h 30 min – 4 h 30 min");
        expect(time()).toContain("the shorter time is when the cache already holds this draft's inputs");
        expect(screen.queryByText("Input cache")).toBeNull();
      }
    });

    it("keeps the range and says it is checking while the answer is pending", () => {
      compute({ checks: ready(WITH_AGAIN), spool: { status: "pending" } });
      expect(time()).toContain("2 h 30 min – 4 h 30 min");
      expect(cache()).toContain("Checking…");
    });
  });

  it("keeps the recommendation's lines without an estimate", () => {
    compute({ checks: ready(null), local: { ...LOCAL, slurm: { cores: null } } });
    expect(chip("16 · recommended").getAttribute("aria-pressed")).toBe("true");
    expect(tile("Estimated time").textContent).toContain("Model snapshot's recommendation");
    expect(screen.queryByText("Input cache")).toBeNull();
  });
});
