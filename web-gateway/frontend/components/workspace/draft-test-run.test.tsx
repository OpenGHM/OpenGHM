import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ActionResult, Job, JobLogChunk, TestRunRecord } from "@/lib/jobs/types";
import { DraftTestRun } from "@/components/workspace/draft-test-run";
import type { FlushResult } from "@/lib/workspace/use-draft-saver";
import { fakeDraft } from "@/lib/workspace/fixtures";

const record = (over: Partial<TestRunRecord> = {}): TestRunRecord => ({
  state: "testing",
  sim_id: "sim-20261205-aaaaaa",
  attempts: 1,
  slurm_job_id: "123",
  cores: 4,
  walltime: "00:30:00",
  submitted_at: "2026-12-05T10:00:00Z",
  finished_at: null,
  draft_updated_at: "2026-12-05T09:59:00Z",
  result: null,
  submitted_by: "owner",
  ...over,
});
const withTest = (test_run: TestRunRecord): Job => ({ ...fakeDraft("DRAFT", { id: "job-1" }), test_run });

const button = () => screen.getByRole("button", { name: /^test run$/i }) as HTMLButtonElement;

const flush = vi.fn<() => Promise<FlushResult>>();
const start = vi.fn<(id: string) => Promise<ActionResult<Job>>>();
const cancel = vi.fn<(id: string) => Promise<ActionResult<Job>>>();
const poll = vi.fn<(id: string) => Promise<ActionResult<Job>>>();
const readLog = vi.fn<(id: string, stream: "stdout" | "stderr", o?: number, l?: number) => Promise<ActionResult<JobLogChunk>>>();

beforeEach(() => {
  flush.mockResolvedValue({ ok: true, job: fakeDraft("DRAFT", { id: "job-1" }), withheld: [] });
  start.mockResolvedValue({ ok: true, data: withTest(record()) });
  cancel.mockResolvedValue({ ok: true, data: withTest(record({ state: "testing" })) });
  poll.mockResolvedValue({ ok: true, data: withTest(record()) });
  readLog.mockResolvedValue({
    ok: true,
    data: { job_id: "job-1", stream: "stdout", exists: true, data: "line", offset: 0, next_offset: 4, size: 4, eof: true },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function card(props: Partial<React.ComponentProps<typeof DraftTestRun>> = {}) {
  return render(
    <DraftTestRun
      jobId="job-1"
      initial={null}
      savedAt="2026-12-05T09:59:00Z"
      blocked={false}
      flush={flush}
      start={start}
      cancel={cancel}
      poll={poll}
      readLog={readLog}
      pollMs={10}
      {...props}
    />
  );
}

describe("DraftTestRun", () => {
  it("explains the test in one line and has a Test run button", () => {
    card();
    expect(button().disabled).toBe(false);
    expect(
      screen.getByText(/Runs one time step to check the setup starts\. Takes a few minutes and writes no output\./)
    ).toBeTruthy();
  });

  it("saves first, then starts the test, and shows that it is going", async () => {
    const order: string[] = [];
    flush.mockImplementation(async () => {
      order.push("flush");
      return { ok: true, job: fakeDraft("DRAFT", { id: "job-1" }), withheld: [] };
    });
    start.mockImplementation(async () => {
      order.push("start");
      return { ok: true, data: withTest(record()) };
    });
    card();
    fireEvent.click(screen.getByRole("button", { name: /^test run$/i }));
    expect(await screen.findByText(/waiting for Anvil or running/i)).toBeTruthy();
    expect(order).toEqual(["flush", "start"]);
    expect(button().disabled).toBe(true);
  });

  it("starts nothing when the save did not go through", async () => {
    flush.mockResolvedValue({ ok: false });
    card();
    fireEvent.click(screen.getByRole("button", { name: /^test run$/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be saved/i);
    expect(start).not.toHaveBeenCalled();
  });

  it("shows the backend's refusal in plain words", async () => {
    start.mockResolvedValue({
      ok: false,
      reason: "error",
      code: "cross_rules_failed",
      message: "This draft would stop when it runs, so it was not sent: Runoff needs a river network.",
    });
    card();
    fireEvent.click(screen.getByRole("button", { name: /^test run$/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Runoff needs a river network/);
  });

  it("is off while the draft has problems, and for a draft that is not stored", () => {
    const { rerender } = card({ blocked: true });
    expect(button().disabled).toBe(true);
    rerender(
      <DraftTestRun jobId="" initial={null} savedAt={null} blocked={false} unsaved flush={flush} start={start}
        cancel={cancel} poll={poll} readLog={readLog} />
    );
    expect(button().disabled).toBe(true);
    expect(screen.getByText(/Save the draft first/)).toBeTruthy();
  });

  it("follows a running test to its result", async () => {
    poll.mockResolvedValue({
      ok: true,
      data: withTest(
        record({
          state: "passed",
          finished_at: "2026-12-05T10:03:00Z",
          result: { headline: "WBM started and ran one time step, so this setup starts.", lines: [], exit_code: 0 },
        })
      ),
    });
    card({ initial: record() });
    expect(await screen.findByText(/WBM started and ran one time step/)).toBeTruthy();
    expect(screen.queryByText(/waiting for Anvil or running/i)).toBeNull();
  });

  it("shows WBM's last lines for a failure", async () => {
    card({
      initial: record({
        state: "failed",
        finished_at: "2026-12-05T10:03:00Z",
        result: {
          headline: "WBM stopped with an error.",
          lines: ["Date 1999-01-01 does not exist in \"merra2_t2m_d\" dataset"],
          exit_code: 2,
        },
      }),
    });
    expect(screen.getByText("WBM stopped with an error.")).toBeTruthy();
    expect(screen.getByText(/does not exist in "merra2_t2m_d" dataset/)).toBeTruthy();
  });

  it("says when the draft has changed since the test", () => {
    card({
      initial: record({ state: "passed", finished_at: "2026-12-05T10:03:00Z", result: { headline: "ok", lines: [], exit_code: 0 } }),
      savedAt: "2026-12-05T10:30:00Z",
    });
    expect(screen.getByText(/The draft has changed since/)).toBeTruthy();
  });

  it("does not say so when the saved draft is the one that was tested", () => {
    card({
      initial: record({ state: "passed", finished_at: "2026-12-05T10:03:00Z", result: { headline: "ok", lines: [], exit_code: 0 } }),
    });
    expect(screen.queryByText(/The draft has changed since/)).toBeNull();
  });

  it("cancels a test that is going", async () => {
    cancel.mockResolvedValue({ ok: true, data: withTest(record({ state: "cancelled", finished_at: "2026-12-05T10:01:00Z" })) });
    card({ initial: record() });
    fireEvent.click(screen.getByRole("button", { name: /cancel the test run/i }));
    expect(await screen.findByText("The test run was cancelled.")).toBeTruthy();
    expect(cancel).toHaveBeenCalledWith("job-1");
  });

  it("reads the log when it is opened", async () => {
    card({ initial: record() });
    fireEvent.click(screen.getByText("Log"));
    await waitFor(() => expect(readLog).toHaveBeenCalledWith("job-1", "stdout", undefined, expect.any(Number)));
    expect((await screen.findByText(/line/)).textContent).toContain("line");
  });
});
