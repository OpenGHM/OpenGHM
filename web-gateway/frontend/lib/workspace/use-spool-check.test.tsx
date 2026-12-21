import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { JobParameters, SpoolCheck } from "@/lib/jobs/types";

const { spoolCheck } = vi.hoisted(() => ({ spoolCheck: vi.fn() }));
vi.mock("@/lib/jobs/actions", () => ({ spoolCheck }));

import { spoolForDisplay } from "@/lib/jobs/compute";
import { useSpoolCheck } from "./use-spool-check";

const PARAMS: JobParameters = {
  temporal_range_start: "2000-01-01",
  temporal_range_end: "2000-01-31",
  spatial_domain: null,
  variables: ["discharge"],
  custom_params: null,
};
const CHECK: SpoolCheck = { state: "cached", variant: "v", needed: 1, missing: 0, years: [2000, 2000], checked_at: "2026-11-24T10:00:00Z" };

type Props = { parameters: JobParameters; enabled: boolean };
const hook = (initial: Partial<Props> = {}) =>
  renderHook((p: Props) => useSpoolCheck({ datasetId: "snap-1", ...p }), {
    initialProps: { parameters: PARAMS, enabled: true, ...initial },
  });

beforeEach(() => {
  spoolCheck.mockReset();
  spoolCheck.mockResolvedValue({ ok: true, data: CHECK });
});

describe("useSpoolCheck", () => {
  it("is pending, then ready, asking once with the snapshot, the parameters and the list", async () => {
    const { result, rerender } = hook();
    expect(result.current).toEqual({ status: "pending" });
    await waitFor(() => expect(result.current).toEqual({ status: "ready", check: CHECK }));
    rerender({ parameters: { ...PARAMS }, enabled: true }); // another object, the same draft
    expect(spoolCheck).toHaveBeenCalledTimes(1);
    expect(spoolCheck).toHaveBeenCalledWith("snap-1", PARAMS, null);
  });

  it("asks nothing while disabled", () => {
    const { result } = hook({ enabled: false });
    expect(result.current).toEqual({ status: "none" });
    expect(spoolCheck).not.toHaveBeenCalled();
  });

  it("asks again for another draft, and drops an answer that arrives after the draft changed", async () => {
    let release: (v: unknown) => void = () => {};
    spoolCheck.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const { result, rerender } = hook();
    rerender({ parameters: { ...PARAMS, temporal_range_end: "2000-02-29" }, enabled: true });
    release({ ok: true, data: { ...CHECK, state: "none" } });
    await waitFor(() => expect(result.current).toEqual({ status: "ready", check: CHECK }));
    expect(spoolCheck).toHaveBeenCalledTimes(2);
  });

  it("is failed when the request fails or throws, and spoolForDisplay reads that as unavailable", async () => {
    spoolCheck.mockResolvedValueOnce({ ok: false, reason: "error", status: 429 });
    const first = hook();
    await waitFor(() => expect(first.result.current).toEqual({ status: "failed" }));
    spoolCheck.mockRejectedValueOnce(new Error("boom"));
    const second = hook();
    await waitFor(() => expect(second.result.current).toEqual({ status: "failed" }));
    expect(spoolForDisplay(first.result.current)).toBe("unavailable");
    expect(spoolForDisplay({ status: "pending" })).toBe("pending");
    expect(spoolForDisplay({ status: "ready", check: CHECK })).toBe(CHECK);
    expect(spoolForDisplay(undefined)).toBeNull();
  });
});
