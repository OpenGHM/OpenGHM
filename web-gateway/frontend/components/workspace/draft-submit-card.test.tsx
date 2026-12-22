import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ActionResult, ComputeEstimate, Job } from "@/lib/jobs/types";

vi.mock("next/navigation", () => ({ usePathname: () => "/workspace/job-1" }));
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetById: vi.fn(async () => null), fetchModelInputById: vi.fn(async () => null) }));

import { DraftSubmitCard } from "@/components/workspace/draft-submit-card";
import type { SubmitProblem } from "@/lib/workspace/draft-state";
import type { FlushResult } from "@/lib/workspace/use-draft-saver";
import { FORK_PRECIP_INIT, fakeDraft, fakeForkTree, fakeModelParameters, fakeSwitchOnTree } from "@/lib/workspace/fixtures";

// What the server holds after the flush: not what the page's props said.
const SAVED = fakeDraft("DRAFT", {
  id: "job-1",
  dataset_title: "Saved snapshot title",
  parameters: {
    temporal_range_start: "2001-03-01",
    temporal_range_end: "2001-06-30",
    spatial_domain: null,
    variables: ["discharge", "runoff"],
    custom_params: null,
  },
  slurm_config: { cores: 8 },
});
const SUBMITTED = fakeDraft("PENDING", { id: "job-1" });
const RECOMMENDED = { cores: 16, walltime: "15:00" };

const flush = vi.fn<() => Promise<FlushResult>>();
const suspend = vi.fn();
const submit = vi.fn<(jobId: string) => Promise<ActionResult<Job>>>();
const onSubmitted = vi.fn();
const onFix = vi.fn();
const onSubmitFailed = vi.fn();
const onSubmittingChange = vi.fn();
/** The order the effects happened in. */
let calls: string[] = [];

beforeEach(() => {
  calls = [];
  flush.mockImplementation(async () => {
    calls.push("flush");
    return { ok: true, job: SAVED, withheld: [] };
  });
  suspend.mockImplementation(() => void calls.push("suspend"));
  submit.mockImplementation(async () => {
    calls.push("submit");
    return { ok: true, data: SUBMITTED };
  });
  onSubmittingChange.mockImplementation((on: boolean) => void calls.push(`submitting:${on}`));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function card(props: Partial<React.ComponentProps<typeof DraftSubmitCard>> = {}) {
  return render(
    <DraftSubmitCard
      jobId="job-1"
      problems={[]}
      onFix={onFix}
      lastSubmitError={null}
      recommended={RECOMMENDED}
      flush={flush}
      suspend={suspend}
      submit={submit}
      onSubmitted={onSubmitted}
      onSubmitFailed={onSubmitFailed}
      onSubmittingChange={onSubmittingChange}
      {...props}
    />
  );
}

const submitButton = () => screen.getByRole("button", { name: "Run simulation" }) as HTMLButtonElement;
const dialog = () => screen.getByRole("alertdialog");
const confirmButton = () => within(dialog()).getByRole("button", { name: "Run simulation" });

/** Click Submit and wait for the confirmation. */
async function openDialog() {
  fireEvent.click(submitButton());
  await screen.findByRole("alertdialog");
}

describe("DraftSubmitCard: in the Run panel", () => {
  it("is not a card of its own, with the button the full width of the panel", () => {
    card({ panel: true });
    expect(screen.queryByRole("heading", { name: "Submit" })).toBeNull();
    expect(submitButton().className).toContain("w-full");
    expect(submitButton().className).not.toContain("sm:w-auto");
    expect(screen.queryByText(/Submitting saves your changes first/)).toBeNull();
  });

  it("is the same card as a rerun of published results, still the width of the panel", () => {
    card({ panel: true, rerun: true });
    const run = screen.getByRole("button", { name: "Run simulation" });
    expect(run.className).toContain("w-full");
    expect(run.className).not.toContain("sm:w-auto");
    expect(screen.queryByText(/Already published/)).toBeNull();
  });

  it("still lists what is in the way, with the way to fix each", () => {
    const problems: SubmitProblem[] = [{ field: "start", step: "region_period", message: "Choose a start date that exists." }];
    card({ panel: true, problems });
    expect(submitButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Fix start date" }));
    expect(onFix).toHaveBeenCalledWith("region_period", "start");
  });
});

describe("DraftSubmitCard: a problem of the whole draft that one section mends", () => {
  it("has a Fix link to that section though it names no field", () => {
    const problems: SubmitProblem[] = [
      { step: "when", fix: true, label: "Run period", message: "Over the 2-week limit. Shorten the period or lower the spin-up loops." },
    ];
    card({ problems });
    fireEvent.click(screen.getByRole("button", { name: "Fix run period" }));
    expect(onFix).toHaveBeenCalledWith("when", undefined);
  });

  it("has no Fix link for a problem that names neither a field nor a fix", () => {
    card({ problems: [{ step: "review", message: "Still saving your changes." }] });
    expect(screen.queryByRole("button", { name: /^Fix/ })).toBeNull();
  });
});

describe("DraftSubmitCard: a problem with its own label", () => {
  it("names the run period, not the start date, when both dates are one problem", () => {
    const problems: SubmitProblem[] = [
      { field: "start", step: "region_period", message: "Choose a start and an end date that exist.", label: "Run period" },
    ];
    card({ problems });
    expect(screen.getByText("Fix this to submit:")).toBeTruthy();
    expect(screen.getByRole("listitem").textContent).toContain("Run period: Choose a start and an end date that exist.");
    fireEvent.click(screen.getByRole("button", { name: "Fix run period" }));
    expect(onFix).toHaveBeenCalledWith("region_period", "start");
  });
});

describe("DraftSubmitCard: what it says", () => {
  it("says Submit saves the changes first", () => {
    card();
    expect(screen.getByText(/Submitting saves your changes first/)).toBeTruthy();
    expect(submitButton().disabled).toBe(false);
  });

  it("is off while something is in the way, lists it, and takes you to the field", () => {
    const problems: SubmitProblem[] = [
      { step: "review", message: "You are not permitted to run simulations yet." },
      { field: "start", step: "region_period", message: "Choose a start date that exists." },
    ];
    card({ problems });
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByText("Fix these 2 things to submit:")).toBeTruthy();
    expect(submitButton().getAttribute("aria-describedby")).toBeTruthy();
    fireEvent.click(submitButton());
    expect(flush).not.toHaveBeenCalled();

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    // A problem of the whole draft has no field to go to.
    expect(items[0].textContent).toContain("You are not permitted to run simulations yet.");
    expect(within(items[0]).queryByRole("button")).toBeNull();
    expect(items[1].textContent).toContain("Start date: Choose a start date that exists.");
    fireEvent.click(within(items[1]).getByRole("button", { name: "Fix start date" }));
    expect(onFix).toHaveBeenCalledWith("region_period", "start");
  });

  it("lists nothing when nothing is in the way", () => {
    card();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText(/to submit:/)).toBeNull();
  });

  it("uses the singular for one thing", () => {
    card({ problems: [{ step: "review", message: "x" }] });
    expect(screen.getByText("Fix this to submit:")).toBeTruthy();
  });

  it("shows why the last submit did not reach Anvil, until this page tries again", async () => {
    card({ lastSubmitError: { code: "anvil_unreachable", message: "Anvil could not be reached.", at: "2026-10-01T00:00:00Z" } });
    expect(screen.getByRole("alert").textContent).toContain(
      "The last submit didn't go through: Anvil could not be reached."
    );

    submit.mockResolvedValueOnce({ ok: false, reason: "error", message: "sbatch said no", code: "sbatch_rejected" });
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("sbatch said no"));
    expect(screen.getByRole("alert").textContent).not.toContain("Anvil could not be reached");
  });
});

describe("DraftSubmitCard: cores below the recommended count", () => {
  const warning = /This model snapshot recommends 64 cores/;
  const withCores = (cores: number | null) => ({
    ...SAVED,
    slurm_config: { cores },
  });

  it("is in the confirmation, which still lets the person submit", async () => {
    flush.mockResolvedValue({ ok: true, job: withCores(1), withheld: [] });
    card({ recommended: { cores: 64, walltime: "15:00" } });
    expect(screen.queryByText(warning)).toBeNull(); // not before the dialog
    await openDialog();
    const note = within(dialog()).getByText(warning);
    expect(note.textContent).toContain("and 1 core only about 1.9 GB:");
    expect(note.closest("dd")?.previousElementSibling?.textContent).toBe("Cores");
    expect((confirmButton() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirmButton());
    await waitFor(() => expect(submit).toHaveBeenCalledWith("job-1"));
  });

  it.each([64, null])("is not in the confirmation for cores %s", async (cores) => {
    flush.mockResolvedValue({ ok: true, job: withCores(cores), withheld: [] });
    card({ recommended: { cores: 64, walltime: "15:00" } });
    await openDialog();
    expect(within(dialog()).queryByText(warning)).toBeNull();
  });

  it("is not in the confirmation without a recommendation", async () => {
    flush.mockResolvedValue({ ok: true, job: withCores(1), withheld: [] });
    card({ recommended: null });
    await openDialog();
    expect(within(dialog()).queryByText(/snapshot recommends/)).toBeNull();
  });
});

describe("DraftSubmitCard: the model inputs of a draft with no snapshot", () => {
  it("lists them in the confirmation, as the draft's own choice", async () => {
    const scratch = {
      ...SAVED,
      dataset_id: null,
      basis: { kind: "code", code_name: "wbm", version: "26.10.0-r1" },
      model_input_ids: ["input-a"],
    } as unknown as Job;
    flush.mockResolvedValue({ ok: true, job: scratch, withheld: [] });
    card();
    await openDialog();
    const row = within(dialog()).getByText("Model inputs").closest("div");
    expect(row?.textContent).toContain("Chosen for this draft");
  });
});

describe("DraftSubmitCard: the stale error", () => {
  const STALE = {
    code: "sbatch_rejected",
    message: "QOSMaxWallDurationPerJobLimit",
    at: "2026-10-02T00:00:00Z",
  };
  const stale = () => screen.queryByText(/QOSMaxWallDurationPerJobLimit/);

  it("hides the last submit's error while this one is in flight", async () => {
    submit.mockReturnValueOnce(new Promise(() => {}));
    card({ lastSubmitError: STALE });
    expect(stale()).toBeTruthy();
    await openDialog();
    expect(stale()).toBeTruthy();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(within(dialog()).getByText("Submitting…")).toBeTruthy());
    expect(stale()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows nothing but Submitted once it went through, even if the stale error is still passed in", async () => {
    card({ lastSubmitError: STALE });
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSubmitted).toHaveBeenCalled());
    expect(stale()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Submitted — opening the simulation page…");
    expect(screen.queryByRole("button", { name: "Run simulation" })).toBeNull();
    expect(screen.queryByText(/Submitting saves your changes first/)).toBeNull();
  });

  it("shows a new failure's own message and not the old one", async () => {
    submit.mockResolvedValueOnce({ ok: false, reason: "error", message: "new reason", code: "sbatch_rejected" });
    card({ lastSubmitError: STALE });
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSubmitFailed).toHaveBeenCalled());
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain("new reason");
    expect(stale()).toBeNull();
  });

  it("does not bring the old error back after a failure that has no message of its own", async () => {
    submit.mockResolvedValueOnce({ ok: false, reason: "session_expired" });
    card({ lastSubmitError: STALE });
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSubmitFailed).toHaveBeenCalled());
    expect(stale()).toBeNull();
  });
});

describe("DraftSubmitCard: after it went through", () => {
  it("shows a spinner and the opening message, and nothing else", async () => {
    card();
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Submitted — opening the simulation page…");
    expect(status.querySelector("svg.animate-spin, svg[class*='animate-spin']")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("offers a plain link to the simulation page when the wizard says the page did not follow", async () => {
    const view = card();
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSubmitted).toHaveBeenCalled());
    view.rerender(
      <DraftSubmitCard
        jobId="job-1"
        problems={[]}
        onFix={onFix}
        lastSubmitError={null}
        recommended={RECOMMENDED}
        flush={flush}
        suspend={suspend}
        submit={submit}
        onSubmitted={onSubmitted}
        openJobHref="/workspace/job-1"
      />
    );
    expect(screen.getByRole("status").textContent).toContain("The submit went through but this page did not update.");
    const link = screen.getByRole("link", { name: "Open the simulation page" });
    expect(link.getAttribute("href")).toBe("/workspace/job-1");
    expect(screen.queryByText(/opening the simulation page…/)).toBeNull();
  });
});

describe("DraftSubmitCard: long refusals", () => {
  const LONG =
    "Anvil refused the requested run time: it is over the limit for one job (96 h). Shorten the run period. SLURM said: QOSMaxWallDurationPerJobLimit sbatch: error: Batch job submission failed: Job violates accounting/QOS policy (job submit limit, user's size and/or time limits). Your draft is unchanged.";

  it("wraps the stored reason of the last submit instead of overflowing", () => {
    card({ lastSubmitError: { code: "sbatch_rejected", message: LONG, at: "2026-10-02T00:00:00Z" } });
    const text = screen.getByText(/The last submit didn't go through: Anvil refused the requested run time/);
    expect(text.textContent).toContain("QOSMaxWallDurationPerJobLimit");
    expect(text.className).toContain("break-words");
    expect(text.className).toContain("min-w-0");
  });

  it("shows the backend's sentence for a refusal it has no wording for as it is", async () => {
    const message = "Anvil is not configured for this gateway.";
    submit.mockResolvedValueOnce({ ok: false, reason: "error", message, code: "anvil_not_configured" });
    card();
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(message));
  });
});

describe("DraftSubmitCard: a run over the limit for one simulation", () => {
  it("shows the backend's sentence for run_over_limit as it is", async () => {
    const message =
      "This simulation is estimated to take about 18 d 18 h (the reference run), over the 2-week limit for one simulation.";
    submit.mockResolvedValueOnce({ ok: false, reason: "error", message, code: "run_over_limit" });
    card();
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(message));
  });
});

describe("DraftSubmitCard: submitting", () => {
  it("saves first, confirms with what is saved, and submits only on Confirm", async () => {
    card();
    fireEvent.click(submitButton());
    await screen.findByRole("alertdialog");

    expect(calls).toEqual(["flush"]);
    expect(submit).not.toHaveBeenCalled();
    // The summary is built from the job the flush returned.
    const text = dialog().textContent ?? "";
    expect(text).toContain("Saved snapshot title");
    expect(text).toContain("2001-03-01 to 2001-06-30");
    expect(text).toContain("discharge, runoff");
    expect(text).toContain("8");
    expect(text).toContain("Estimated run time");
    expect(text).toContain("15 min");
    expect(onSubmittingChange).not.toHaveBeenCalled();

    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(SUBMITTED));
    // Saving is stopped before the request, and the page told to lock.
    expect(calls).toEqual(["flush", "suspend", "submitting:true", "submit"]);
    expect(submit).toHaveBeenCalledWith("job-1");
    expect(onSubmitFailed).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("Submitted — opening the simulation page…");
  });

  it("says where a field comes from the snapshot's recommendation", async () => {
    flush.mockResolvedValue({
      ok: true,
      job: { ...SAVED, slurm_config: { cores: null } },
      withheld: [],
    });
    card();
    await openDialog();
    expect(dialog().textContent).toContain("model snapshot's recommendation");
    expect(dialog().textContent).toContain("15 min");
  });

  it("shows the estimated run time of a run longer than one job whole, without a job count", async () => {
    flush.mockResolvedValue({
      ok: true,
      job: { ...SAVED, slurm_config: { cores: null } },
      withheld: [],
    });
    card({ recommended: { cores: 16, walltime: "111:30:00" } });
    await openDialog();
    // 111 h 30 min, as recommended: no headroom.
    expect(dialog().textContent).toContain("Estimated run time4 d 15 h");
    expect(dialog().textContent).not.toMatch(/limit for one job|\d+ jobs/);
  });

  it("includes the post-processing time in the estimate of a climatology run", async () => {
    flush.mockResolvedValue({
      ok: true,
      job: {
        ...SAVED,
        parameters: { ...SAVED.parameters, post_processing: "climatology" as const },
        slurm_config: { cores: null },
      },
      withheld: [],
    });
    card({ recommended: { cores: 16, walltime: "15:00", postProcessingWalltime: "1:00:00" } });
    await openDialog();
    expect(dialog().textContent).toContain("1 h 15 min");
    expect(dialog().textContent).toContain("model snapshot's recommendation + post-processing");
    expect(dialog().textContent).not.toContain("50%");
  });

  it("does nothing more on Cancel: no submit, nothing stopped, Submit available again", async () => {
    card();
    await openDialog();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(submit).not.toHaveBeenCalled();
    expect(suspend).not.toHaveBeenCalled();
    expect(onSubmittingChange).not.toHaveBeenCalled();
    expect(submitButton().disabled).toBe(false);
  });

  it("stops when the save failed: no dialog, no submit, and says why", async () => {
    flush.mockResolvedValue({ ok: false });
    card();
    fireEvent.click(submitButton());
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByRole("alert").textContent).toContain("latest changes could not be saved");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(submit).not.toHaveBeenCalled();
    expect(submitButton().disabled).toBe(false);
  });

  it("stops when the save threw", async () => {
    flush.mockRejectedValue(new Error("boom"));
    card();
    fireEvent.click(submitButton());
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });

  it("stops when a value was left out of the save, and names it", async () => {
    flush.mockResolvedValue({ ok: true, job: SAVED, withheld: ["start", "postProcessing"] });
    card();
    fireEvent.click(submitButton());
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByRole("alert").textContent).toContain("Start date, Post-processing");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });

  it("ignores a second click while it is saving", async () => {
    let release: (r: FlushResult) => void = () => {};
    flush.mockReturnValue(new Promise((resolve) => (release = resolve)));
    card();
    fireEvent.click(submitButton());
    expect(screen.getByRole("button", { name: "Saving…" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Saving…" }));
    expect(flush).toHaveBeenCalledTimes(1);
    release({ ok: true, job: SAVED, withheld: [] });
    await screen.findByRole("alertdialog");
  });
});

describe("DraftSubmitCard: a submit that does not go through", () => {
  async function confirmWith(result: ActionResult<Job> | Error) {
    if (result instanceof Error) submit.mockRejectedValueOnce(result);
    else submit.mockResolvedValueOnce(result);
    card();
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSubmitFailed).toHaveBeenCalled());
  }

  it("words a refusal, closes the dialog, unlocks the page and tells the wizard to load the draft again", async () => {
    await confirmWith({ ok: false, reason: "error", message: "raw", code: "active_job_limit" });
    expect(screen.getByRole("alert").textContent).toContain("You already have the most active simulations you can have");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(calls).toEqual(["flush", "suspend", "submitting:true", "submitting:false"]);
    expect(onSubmitted).not.toHaveBeenCalled();
  });

  it("shows the session banner for an expired session", async () => {
    await confirmWith({ ok: false, reason: "session_expired" });
    expect(screen.getByText("Your session has expired.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says a snapshot draft that is gone is gone", async () => {
    await confirmWith({ ok: false, reason: "not_found" });
    expect(screen.getByRole("alert").textContent).toContain("This snapshot draft no longer exists.");
  });

  it("says when the request itself failed and that Snapshot drafts should be checked", async () => {
    await confirmWith(new Error("timeout of 60000ms exceeded"));
    const text = screen.getByRole("alert").textContent ?? "";
    expect(text).toContain("Could not confirm the submit. Check the Snapshot drafts list before trying again.");
    expect(text).toContain("Check the Snapshot drafts list");
    // The exception's own text is for the console, not for the person.
    expect(text).not.toContain("60000ms");
  });

  it("checks the server after a lost answer, and takes the success path when the job is no longer a draft", async () => {
    const checkSubmitted = vi.fn().mockResolvedValue(SUBMITTED);
    submit.mockRejectedValueOnce(new Error("timeout of 60000ms exceeded"));
    card({ checkSubmitted });
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(SUBMITTED));
    expect(checkSubmitted).toHaveBeenCalledWith("job-1");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Submitted — opening the simulation page…");
    // Never unlocked, never told the submit failed.
    expect(onSubmitFailed).not.toHaveBeenCalled();
    expect(calls).toEqual(["flush", "suspend", "submitting:true"]);
  });

  it("shows the message first, and keeps it when the check says the job is still a draft", async () => {
    let answer: (job: Job | null) => void = () => {};
    const checkSubmitted = vi.fn(() => new Promise<Job | null>((resolve) => (answer = resolve)));
    submit.mockRejectedValueOnce(new Error("timeout"));
    card({ checkSubmitted });
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(checkSubmitted).toHaveBeenCalled());
    expect(screen.getByRole("alert").textContent).toContain("Could not confirm the submit. Check the Snapshot drafts list before trying again.");
    expect(submitButton().disabled).toBe(true);
    answer(null);
    await waitFor(() => expect(onSubmitFailed).toHaveBeenCalled());
    expect(screen.getByRole("alert").textContent).toContain("Could not confirm the submit");
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(submitButton().disabled).toBe(false);
  });

  it("treats a check that itself throws as a draft that is still a draft", async () => {
    const checkSubmitted = vi.fn().mockRejectedValue(new Error("down"));
    submit.mockRejectedValueOnce(new Error("timeout"));
    card({ checkSubmitted });
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSubmitFailed).toHaveBeenCalled());
    expect(onSubmitted).not.toHaveBeenCalled();
  });

  it("shows the unreachable-backend sentence, in place of the stored reason of an earlier submit", async () => {
    submit.mockResolvedValueOnce({
      ok: false,
      reason: "error",
      message: "The gateway's server could not be reached. Nothing was changed; try again in a minute.",
      code: "backend_unreachable",
    });
    card({ lastSubmitError: { code: "sbatch_rejected", message: "Anvil said no.", at: "2026-10-06T10:00:00Z" } });
    expect(screen.getByRole("alert").textContent).toContain("The last submit didn't go through");
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSubmitFailed).toHaveBeenCalled());
    const text = screen.getByRole("alert").textContent ?? "";
    expect(text).toContain("The gateway's server could not be reached. Nothing was changed");
    expect(text).not.toContain("Anvil said no");
  });

  it("never closes the confirmation and shows nothing: an empty message still says something", async () => {
    await confirmWith({ ok: false, reason: "error", message: "" });
    expect((screen.getByRole("alert").textContent ?? "").trim().length).toBeGreaterThan(0);
  });

  it("checks the server after a timeout the action reports as data, and takes the success path if the job went out", async () => {
    const checkSubmitted = vi.fn().mockResolvedValue(SUBMITTED);
    submit.mockResolvedValueOnce({
      ok: false,
      reason: "error",
      message: "No answer yet; it may still have gone through. Reload the page to check.",
      code: "backend_timeout",
    });
    card({ checkSubmitted });
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(SUBMITTED));
    expect(checkSubmitted).toHaveBeenCalledWith("job-1");
    expect(onSubmitFailed).not.toHaveBeenCalled();
  });

  it("does not check after a refusal: the backend answered", async () => {
    const checkSubmitted = vi.fn();
    submit.mockResolvedValueOnce({ ok: false, reason: "error", message: "no", code: "sbatch_rejected" });
    card({ checkSubmitted });
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onSubmitFailed).toHaveBeenCalled());
    expect(checkSubmitted).not.toHaveBeenCalled();
  });

  it("keeps the dialog open and Cancel off while the submit is in flight", async () => {
    let answer: (r: ActionResult<Job>) => void = () => {};
    submit.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    card();
    await openDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(within(dialog()).getByText("Submitting…")).toBeTruthy());
    expect((within(dialog()).getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    answer({ ok: true, data: SUBMITTED });
    await waitFor(() => expect(onSubmitted).toHaveBeenCalled());
  });
});

describe("DraftSubmitCard: a rerun of published results", () => {
  const run = () => screen.getByRole("button", { name: "Run simulation" }) as HTMLButtonElement;
  const askDialog = () => screen.getByRole("alertdialog");
  const anywayButton = () => within(askDialog()).getByRole("button", { name: "Run anyway" });

  it("offers a primary Run simulation under the warning line, and no Submit section heading", () => {
    card({ rerun: true });
    expect(screen.queryByRole("heading", { name: "Submit" })).toBeNull();
    expect(run().getAttribute("data-variant")).toBe("default");
    expect(screen.getByText(/Already published. Running it again repeats a published result and uses compute time./).parentElement?.className).toContain("text-warning");
  });

  it("opens the nothing-changed dialog first, saving and creating nothing", async () => {
    card({ rerun: true, unchanged: true, snapshotHref: "/repository/snap-1" });
    fireEvent.click(run());
    await screen.findByRole("alertdialog");
    expect(within(askDialog()).getByRole("heading", { name: "Nothing has changed" })).toBeTruthy();
    expect(askDialog().textContent).toContain("The results would be the same as the published snapshot. Do you still want to run the simulation?");
    expect(calls).toEqual([]);
    expect(flush).not.toHaveBeenCalled();
  });

  it("says the results are already published when the draft has changes", async () => {
    card({ rerun: true, unchanged: false });
    fireEvent.click(run());
    await screen.findByRole("alertdialog");
    expect(within(askDialog()).getByRole("heading", { name: "These results are already published" })).toBeTruthy();
    const text = askDialog().textContent ?? "";
    expect(text).toContain("already cover these settings");
    expect(text).toContain("uses compute time on your allocation");
  });

  it("Run anyway saves, then submits at once, with no second confirmation", async () => {
    card({ rerun: true, unchanged: true });
    fireEvent.click(run());
    await screen.findByRole("alertdialog");
    fireEvent.click(anywayButton());
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(SUBMITTED));
    expect(submit).toHaveBeenCalledWith("job-1");
    expect(calls).toEqual(["flush", "suspend", "submitting:true", "submit"]);
    expect(screen.queryByRole("heading", { name: "Run it again anyway?" })).toBeNull();
  });

  it("a failed save never submits, and stops with the reason", async () => {
    flush.mockResolvedValueOnce({ ok: false });
    card({ rerun: true });
    fireEvent.click(run());
    await screen.findByRole("alertdialog");
    fireEvent.click(anywayButton());
    await screen.findByText(/nothing was submitted/);
    expect(submit).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Cancel closes it, calls nothing, and returns focus to Run simulation", async () => {
    card({ rerun: true });
    run().focus();
    fireEvent.click(run());
    await screen.findByRole("alertdialog");
    fireEvent.click(within(askDialog()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(flush).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(run()));
  });

  it("Escape cancels like Cancel", async () => {
    card({ rerun: true });
    fireEvent.click(run());
    const d = await screen.findByRole("alertdialog");
    fireEvent.keyDown(d, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(flush).not.toHaveBeenCalled();
  });

  it("is a labelled, described alertdialog", async () => {
    card({ rerun: true, unchanged: true });
    fireEvent.click(run());
    const d = await screen.findByRole("alertdialog", { name: "Nothing has changed" });
    expect(d.getAttribute("aria-describedby")).toBeTruthy();
  });

  it("links Open the snapshot to the snapshot's page", async () => {
    card({ rerun: true, snapshotHref: "/repository/snap-1" });
    fireEvent.click(run());
    await screen.findByRole("alertdialog");
    expect(within(askDialog()).getByRole("link", { name: "Open the snapshot" }).getAttribute("href")).toBe("/repository/snap-1");
  });

  it("has no Open the snapshot link when there is no snapshot page", async () => {
    card({ rerun: true, snapshotHref: null });
    fireEvent.click(run());
    await screen.findByRole("alertdialog");
    expect(within(askDialog()).queryByRole("link", { name: "Open the snapshot" })).toBeNull();
  });

  it("is off, with the reason listed, while something stands in the way", () => {
    card({ rerun: true, problems: [{ step: "outputs", field: "variables", message: "Pick a variable." }] });
    expect(run().disabled).toBe(true);
    expect(screen.getByText(/Pick a variable/)).toBeTruthy();
  });

  it("keeps the ordinary card's words when it is not a rerun", async () => {
    card();
    await openDialog();
    expect(within(dialog()).getByRole("heading", { name: "Submit this snapshot draft to Anvil?" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run anyway" })).toBeNull();
  });
});

describe("DraftSubmitCard: the Post-processing row of the confirmation", () => {
  const withOutput = (post_processing?: "standard" | "climatology" | null) =>
    fakeDraft("DRAFT", {
      ...SAVED,
      parameters: { ...SAVED.parameters, ...(post_processing === undefined ? {} : { post_processing }) },
    });

  const outputRow = () => within(dialog()).getByText("Post-processing").nextElementSibling?.textContent;

  it("shows the draft's own choice", async () => {
    flush.mockResolvedValueOnce({ ok: true, job: withOutput("climatology"), withheld: [] });
    card();
    await openDialog();
    expect(outputRow()).toBe("On");
  });

  it("shows standard when the draft chose standard, whatever the snapshot has", async () => {
    flush.mockResolvedValueOnce({ ok: true, job: withOutput("standard"), withheld: [] });
    card({ snapshotOutput: "climatology" });
    await openDialog();
    expect(outputRow()).toBe("Off");
  });

  it("shows the snapshot's own output when the draft has no choice", async () => {
    flush.mockResolvedValueOnce({ ok: true, job: withOutput(null), withheld: [] });
    card({ snapshotOutput: "climatology" });
    await openDialog();
    expect(outputRow()).toBe("On");
  });

  it("is standard for a draft and a snapshot that say nothing", async () => {
    card();
    await openDialog();
    expect(outputRow()).toBe("Off");
  });
});

describe("DraftSubmitCard: the changed model parameters", () => {
  const withChanges = (custom_params: Record<string, string> | null): Job => ({
    ...SAVED,
    parameters: { ...SAVED.parameters, custom_params },
  });
  const CHANGED = { "wbmParam.maxRffStorage": "500", Glaciers: "", "wbmParam.Infiltration": "HBV" };

  it("lists each change with its name and a readable value once the tree is known", async () => {
    flush.mockResolvedValue({ ok: true, job: withChanges(CHANGED), withheld: [] });
    card({ modelParameters: { status: "ready", tree: fakeModelParameters() } });
    await openDialog();
    // grouped as the settings page groups them, not as one "Model parameters" lump: a row for each section
    const titles = Array.from(dialog().querySelectorAll("dt")).map((dt) => dt.textContent);
    expect(titles).toEqual([
      "Model Snapshot",
      "Run period",
      "Output variables (2)",
      "Post-processing",
      "Land surface and soil",
      "Processes",
      "Cores",
      "Estimated run time",
    ]);
    const rowOf = (title: string) => within(dialog()).getByText(title).closest("div") as HTMLElement;
    expect(within(rowOf("Land surface and soil")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Infiltration method· HBVwbmParam.Infiltration",
      "Runoff storage limit· 500 mmwbmParam.maxRffStorage",
    ]);
    expect(within(rowOf("Processes")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Runoff from Glaciated Areas· switched offGlaciers",
    ]);
  });

  it("says a module switched on without a value of its own", async () => {
    const switchedOn = {
      "Glaciers.glMelt": "/wbm/data_init/glaciers/discharge_m.init",
      "Glaciers.glArea": "/wbm/data_init/glaciers/area_1km.init",
    };
    flush.mockResolvedValue({ ok: true, job: withChanges(switchedOn), withheld: [] });
    card({ modelParameters: { status: "ready", tree: fakeSwitchOnTree() } });
    await openDialog();
    const row = within(dialog()).getByText("Processes").closest("div") as HTMLElement;
    expect(within(row).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Runoff from Glaciated Areas· switched onGlaciers",
      "Glacier area fraction· Glacier area fraction, 1 kmGlaciers.glArea= /wbm/data_init/glaciers/area_1km.init",
      "Glacier melt discharge· Glacier discharge, monthlyGlaciers.glMelt= /wbm/data_init/glaciers/discharge_m.init",
    ]);
  });

  it("lists a dataset the run copies as a copy of the original with what it sets", async () => {
    const job: Job = {
      ...SAVED,
      parameters: {
        ...SAVED.parameters,
        custom_params: null,
        forks: [{ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "95040" } }],
      },
    };
    flush.mockResolvedValue({ ok: true, job, withheld: [] });
    card({ modelParameters: { status: "ready", tree: fakeForkTree() } });
    await openDialog();
    const row = within(dialog()).getByText("Climate").closest("div") as HTMLElement;
    expect(within(row).getByText("1 changed")).toBeTruthy();
    expect(within(row).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Primary dataset· copy of merra2_prectotcorr_d.init, Var_Scale 95040MT_Precip.Primary= /wbm/data/climate/precip/merra2_prectotcorr_d.init",
    ]);
  });

  it("lists the keys alone while the tree is not there", async () => {
    flush.mockResolvedValue({ ok: true, job: withChanges(CHANGED), withheld: [] });
    card({ modelParameters: { status: "loading" } });
    await openDialog();
    const row = within(dialog()).getByText("Model parameters").closest("div") as HTMLElement;
    expect(within(row).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Glaciers = ''",
      "wbmParam.Infiltration = HBV",
      "wbmParam.maxRffStorage = 500",
    ]);
  });

  it.each([null, {}])("has no row when custom_params is %j", async (custom) => {
    flush.mockResolvedValue({ ok: true, job: withChanges(custom), withheld: [] });
    card({ modelParameters: { status: "ready", tree: fakeModelParameters() } });
    await openDialog();
    expect(within(dialog()).queryByText("Model parameters")).toBeNull();
  });
});

describe("DraftSubmitCard: the estimate of the snapshot's measured run (ADR 0048)", () => {
  const ESTIMATE: ComputeEstimate = {
    cores: 3,
    walltime: "6:45:00",
    walltime_seconds: 24300,
    estimated_seconds: 16200,
    memory_bytes: 7_600_000_000,
    basis: "scaled_network",
    simulated_days: 41,
    reference_days: 41,
    capped: true,
    reference: {},
  };

  it("replaces the recommendation's lines in the confirmation", async () => {
    flush.mockResolvedValue({ ok: true, job: SAVED, withheld: [] });
    card({ estimate: ESTIMATE });
    await openDialog();
    const text = dialog().textContent ?? "";
    expect(text).toContain("3 (for about 7.6 GB of memory)");
    expect(text).toContain("4 h 30 min (raised for a larger river network, never below the snapshot's measured run)");
    expect(text).toContain("Asks SLURM for 6 h 45 min; the run goes on in more than one job.");
    expect(text).not.toContain("model snapshot's recommendation");
  });

  it("shows the run time as a range when the cache makes it shorter", async () => {
    flush.mockResolvedValue({ ok: true, job: SAVED, withheld: [] });
    card({ estimate: { ...ESTIMATE, estimated_seconds_again: 9000 } });
    await openDialog();
    const text = dialog().textContent ?? "";
    expect(text).toContain("2 h 30 min – 4 h 30 min (raised for a larger river network, never below the snapshot's measured run)");
    expect(text).toContain("Asks SLURM for 6 h 45 min; the run goes on in more than one job.");
  });
});
