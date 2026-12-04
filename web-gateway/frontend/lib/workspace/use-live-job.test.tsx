import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { JobStatus, JobStatusResponse, PublishRecord } from "@/lib/jobs/types";
import { fakePublish } from "@/lib/workspace/fixtures";

const pollJobStatus = vi.fn();
const refresh = vi.fn();
vi.mock("@/lib/jobs/actions", () => ({
  pollJobStatus: (...args: unknown[]) => pollJobStatus(...args),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));

import { useLiveJob } from "@/lib/workspace/use-live-job";

const answer = (status: JobStatus, live: JobStatusResponse["live"] = null): JobStatusResponse => ({
  job_id: "j1",
  sim_id: "sim-1",
  status,
  slurm_job_id: "123",
  submitted_at: "2026-09-30T12:00:00Z",
  started_at: null,
  completed_at: null,
  status_reason: null,
  work_dir: null,
  slurm_state: null,
  slurm_exit_code: null,
  slurm_start: null,
  slurm_end: null,
  failure: null,
  cancel_requested_at: null,
  cancel_requested_by_email: null,
  files: null,
  output: null,
  files_expire_at: null,
  files_expired_at: null,
  retention_hold: false,
  storage_bytes: null,
  storage_files: null,
  live,
});

const ok = (status: JobStatus) => ({ ok: true as const, data: answer(status) });
const transient = (status = 502) => ({ ok: false as const, reason: "error" as const, message: "x", status });

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  pollJobStatus.mockReset();
  refresh.mockReset();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
});
afterEach(() => {
  vi.useRealTimers();
});

const mount = (status: JobStatus = "PENDING", disabled = false) =>
  renderHook(() => useLiveJob("j1", status, undefined, { disabled }));

describe("useLiveJob", () => {
  it("polls at once, then every 5 s while the job is not over", async () => {
    pollJobStatus.mockResolvedValue(ok("RUNNING"));
    const { result } = mount("RUNNING");
    await advance(0);
    expect(pollJobStatus).toHaveBeenCalledTimes(1);
    expect(result.current.lastSuccessAt).not.toBeNull();
    await advance(4_999);
    expect(pollJobStatus).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(pollJobStatus).toHaveBeenCalledTimes(2);
    await advance(5_000);
    expect(pollJobStatus).toHaveBeenCalledTimes(3);
  });

  it("does not poll a job that is over, or a disabled one", async () => {
    mount("COMPLETED");
    mount("RUNNING", true);
    await advance(30_000);
    expect(pollJobStatus).not.toHaveBeenCalled();
  });

  it("backs off 5, 10, 20, 40, 60 s after failures, and resets on a good answer", async () => {
    pollJobStatus.mockResolvedValue(transient());
    const { result } = mount("RUNNING");
    await advance(0);
    expect(result.current.lastError).toBe("Couldn't reach Anvil");
    expect(result.current.retryInSeconds).toBe(5);

    for (const [wait, calls] of [
      [5_000, 2],
      [10_000, 3],
      [20_000, 4],
      [40_000, 5],
      [60_000, 6],
      [60_000, 7],
    ] as const) {
      await advance(wait - 1);
      expect(pollJobStatus).toHaveBeenCalledTimes(calls - 1);
      await advance(1);
      expect(pollJobStatus).toHaveBeenCalledTimes(calls);
    }

    pollJobStatus.mockResolvedValue(ok("RUNNING"));
    await advance(60_000);
    expect(result.current.lastError).toBeNull();
    expect(result.current.retryInSeconds).toBeNull();
    const calls = pollJobStatus.mock.calls.length;
    await advance(5_000);
    expect(pollJobStatus).toHaveBeenCalledTimes(calls + 1);
  });

  it("counts the retry down each second and retries at once on demand", async () => {
    pollJobStatus.mockResolvedValue(transient());
    const { result } = mount("RUNNING");
    await advance(0);
    await advance(5_000); // second failure: next wait is 10 s
    expect(result.current.retryInSeconds).toBe(10);
    await advance(3_000);
    expect(result.current.retryInSeconds).toBe(7);
    pollJobStatus.mockResolvedValue(ok("RUNNING"));
    const before = pollJobStatus.mock.calls.length;
    await act(async () => result.current.refresh());
    expect(pollJobStatus).toHaveBeenCalledTimes(before + 1);
    expect(result.current.lastError).toBeNull();
  });

  it("stops at a terminal status, and asks Next for the page again once", async () => {
    pollJobStatus.mockResolvedValueOnce(ok("RUNNING")).mockResolvedValue(ok("COMPLETED"));
    const { result } = mount("PENDING");
    await advance(0);
    expect(refresh).toHaveBeenCalledTimes(1); // PENDING -> RUNNING
    await advance(5_000);
    expect(refresh).toHaveBeenCalledTimes(2); // RUNNING -> COMPLETED
    expect(result.current.polling).toBe(false);
    await advance(60_000);
    expect(pollJobStatus).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("does not refresh the page while the status is unchanged", async () => {
    pollJobStatus.mockResolvedValue(ok("PENDING"));
    mount("PENDING");
    await advance(0);
    await advance(10_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("stops on a 401 and on a 404", async () => {
    pollJobStatus.mockResolvedValue({ ok: false, reason: "session_expired" });
    const expired = mount("RUNNING");
    await advance(0);
    expect(expired.result.current.sessionExpired).toBe(true);
    await advance(60_000);
    expect(pollJobStatus).toHaveBeenCalledTimes(1);

    pollJobStatus.mockReset();
    pollJobStatus.mockResolvedValue({ ok: false, reason: "not_found" });
    const gone = mount("RUNNING");
    await advance(0);
    expect(gone.result.current.polling).toBe(false);
    await advance(60_000);
    expect(pollJobStatus).toHaveBeenCalledTimes(1);
  });

  it("says the snapshot draft is gone on a 404, and a manual refresh asks nothing more", async () => {
    pollJobStatus.mockResolvedValue({ ok: false, reason: "not_found" });
    const { result } = mount("RUNNING");
    expect(result.current.gone).toBe(false);
    await advance(0);
    expect(result.current.gone).toBe(true);
    expect(result.current.sessionExpired).toBe(false);
    expect(result.current.lastError).toBeNull();
    act(() => result.current.refresh());
    await advance(0);
    expect(pollJobStatus).toHaveBeenCalledTimes(1);
  });

  it("does not say gone for a 401 or a transient failure", async () => {
    pollJobStatus.mockResolvedValue({ ok: false, reason: "session_expired" });
    const expired = mount("RUNNING");
    await advance(0);
    expect(expired.result.current.gone).toBe(false);

    pollJobStatus.mockReset();
    pollJobStatus.mockResolvedValue(transient(502));
    const flaky = mount("RUNNING");
    await advance(0);
    expect(flaky.result.current.gone).toBe(false);
  });

  it("asks nothing while the tab is hidden, and polls at once when it is shown", async () => {
    pollJobStatus.mockResolvedValue(ok("RUNNING"));
    mount("RUNNING");
    await advance(0);
    expect(pollJobStatus).toHaveBeenCalledTimes(1);

    act(() => setVisibility("hidden"));
    await advance(120_000);
    expect(pollJobStatus).toHaveBeenCalledTimes(1);

    act(() => setVisibility("visible"));
    await advance(0);
    expect(pollJobStatus).toHaveBeenCalledTimes(2);
    await advance(5_000);
    expect(pollJobStatus).toHaveBeenCalledTimes(3);
  });

  it("does not poll on show once the job is over", async () => {
    pollJobStatus.mockResolvedValue(ok("COMPLETED"));
    mount("RUNNING");
    await advance(0);
    act(() => setVisibility("hidden"));
    act(() => setVisibility("visible"));
    await advance(10_000);
    expect(pollJobStatus).toHaveBeenCalledTimes(1);
  });

  it("takes the cancel route's answer through apply() and keeps the live answer", async () => {
    const live = {
      checked_at: "2026-09-30T12:00:46Z",
      queue_reason: "Priority",
      estimated_start: null,
      time_limit_seconds: 1380,
      progress: null,
    };
    pollJobStatus.mockResolvedValue({ ok: true, data: answer("PENDING", live) });
    const { result } = mount("PENDING");
    await advance(0);
    expect(result.current.live).toEqual(live);

    const cancelled = { ...answer("PENDING"), cancel_requested_at: "2026-09-30T12:01:00Z" };
    delete (cancelled as { live?: unknown }).live;
    act(() => result.current.apply(cancelled));
    expect(result.current.cancelling).toBe(true);
    expect(result.current.live).toEqual(live);
  });

  it("keeps the live answer when the cancel route answers with live: null", async () => {
    const live = {
      checked_at: "2026-09-30T12:00:46Z",
      queue_reason: "Priority",
      estimated_start: null,
      time_limit_seconds: 1380,
      progress: null,
    };
    pollJobStatus.mockResolvedValueOnce({ ok: true, data: answer("PENDING", live) });
    pollJobStatus.mockResolvedValue({ ok: true, data: answer("PENDING", null) });
    const { result } = mount("PENDING");
    await advance(0);
    expect(result.current.live).toEqual(live);

    act(() =>
      result.current.apply({ ...answer("PENDING", null), cancel_requested_at: "2026-09-30T12:01:00Z" })
    );
    expect(result.current.cancelling).toBe(true);
    expect(result.current.live).toEqual(live);

    // A poll's explicit null still replaces it.
    await advance(5_000);
    expect(result.current.live).toBeNull();
  });

  describe("while a draft is being published", () => {
    const done = (publish: PublishRecord) => ({ ok: true as const, data: { ...answer("COMPLETED"), publish } });
    const mountPublishing = (publish: PublishRecord | null = fakePublish("publishing")) =>
      renderHook(() => useLiveJob("j1", "COMPLETED", { publish }));

    it("keeps polling after the run has ended, and stops when the publish has", async () => {
      pollJobStatus
        .mockResolvedValueOnce(done(fakePublish("publishing")))
        .mockResolvedValueOnce(done(fakePublish("publishing")))
        .mockResolvedValue(done(fakePublish("published")));
      const { result } = mountPublishing();
      expect(result.current.polling).toBe(true);
      await advance(0);
      await advance(5_000);
      await advance(5_000);
      expect(pollJobStatus).toHaveBeenCalledTimes(3);
      expect(result.current.view.publish?.state).toBe("published");
      expect(result.current.polling).toBe(false);
      await advance(60_000);
      expect(pollJobStatus).toHaveBeenCalledTimes(3);
      // The status never changed, so the page is not asked for again.
      expect(refresh).not.toHaveBeenCalled();
    });

    it("stops on a failed publish too", async () => {
      pollJobStatus.mockResolvedValue(done(fakePublish("publish_job_failed")));
      const { result } = mountPublishing();
      await advance(0);
      expect(result.current.view.publish?.failure?.cause).toBe("publish_job_failed");
      expect(result.current.polling).toBe(false);
      await advance(30_000);
      expect(pollJobStatus).toHaveBeenCalledTimes(1);
    });

    it("does not poll a completed draft that is published, failed, or never published", async () => {
      renderHook(() => useLiveJob("j1", "COMPLETED", { publish: fakePublish("published") }));
      renderHook(() => useLiveJob("j1", "COMPLETED", { publish: fakePublish("publish_setup") }));
      renderHook(() => useLiveJob("j1", "COMPLETED"));
      await advance(30_000);
      expect(pollJobStatus).not.toHaveBeenCalled();
    });

    it("does not poll in the preview, whatever the publish says", async () => {
      renderHook(() => useLiveJob("j1", "COMPLETED", { publish: fakePublish("publishing") }, { disabled: true }));
      await advance(30_000);
      expect(pollJobStatus).not.toHaveBeenCalled();
    });

    it("starts following when applyPublish gives it a publishing record, and shows the record at once", async () => {
      pollJobStatus.mockResolvedValue(done(fakePublish("published")));
      const { result } = renderHook(() => useLiveJob("j1", "COMPLETED"));
      await advance(30_000);
      expect(pollJobStatus).not.toHaveBeenCalled();

      act(() => result.current.applyPublish(fakePublish("publishing")));
      expect(result.current.view.publish?.state).toBe("publishing");
      expect(result.current.polling).toBe(true);
      await advance(5_000);
      expect(pollJobStatus).toHaveBeenCalledTimes(1);
      expect(result.current.view.publish?.state).toBe("published");
      expect(result.current.polling).toBe(false);
    });

    it("answers a manual refresh after polling stopped, and goes on if the publish is under way", async () => {
      pollJobStatus.mockResolvedValue(done(fakePublish("publishing", { slurm_job_id: "777" })));
      const { result } = mountPublishing(fakePublish("publish_job_failed"));
      await advance(30_000);
      expect(pollJobStatus).not.toHaveBeenCalled();

      act(() => result.current.refresh());
      await advance(0);
      expect(pollJobStatus).toHaveBeenCalledTimes(1);
      expect(result.current.view.publish?.slurm_job_id).toBe("777");
      expect(result.current.polling).toBe(true);
      await advance(5_000);
      expect(pollJobStatus).toHaveBeenCalledTimes(2);
    });

    it("does not retry a refresh that failed once the job is over", async () => {
      pollJobStatus.mockResolvedValue(transient());
      const { result } = mountPublishing(fakePublish("published"));
      act(() => result.current.refresh());
      await advance(0);
      expect(result.current.lastError).toBe("Couldn't reach Anvil");
      await advance(120_000);
      expect(pollJobStatus).toHaveBeenCalledTimes(1);
    });

    it("keeps backing off after a failed poll, as for a run", async () => {
      pollJobStatus.mockResolvedValue(transient());
      const { result } = mountPublishing();
      await advance(0);
      expect(result.current.lastError).toBe("Couldn't reach Anvil");
      pollJobStatus.mockResolvedValue(done(fakePublish("published")));
      await advance(5_000);
      expect(result.current.lastError).toBeNull();
      expect(result.current.polling).toBe(false);
    });
  });
});
