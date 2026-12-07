import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { DraftChecks, JobParameters } from "@/lib/jobs/types";

const { draftChecks } = vi.hoisted(() => ({ draftChecks: vi.fn() }));
vi.mock("@/lib/jobs/actions", () => ({ draftChecks }));

import { useDraftChecks } from "./use-draft-checks";

const PARAMS: JobParameters = {
  temporal_range_start: "2000-01-01",
  temporal_range_end: "2002-06-30",
  spatial_domain: null,
  variables: ["discharge"],
  custom_params: null,
};
const CHECKS: DraftChecks = {
  errors: [{ rule: "dataset_file_coverage", level: "error", message: "m", paths: ["MT_Code_Name.Run_End"] }],
  warnings: [{ rule: "muskingum_note", level: "info", message: "n", paths: [] }],
  files_checked: true,
};
const READY = {
  status: "ready",
  errors: CHECKS.errors,
  warnings: CHECKS.warnings,
  filesChecked: true,
  compute: null,
  storage: null,
};

type Props = { parameters: JobParameters; enabled: boolean };
const hook = (initial: Partial<Props> = {}) =>
  renderHook((p: Props) => useDraftChecks({ datasetId: "snap-1", ...p }), {
    initialProps: { parameters: PARAMS, enabled: true, ...initial },
  });

beforeEach(() => {
  draftChecks.mockReset();
  draftChecks.mockResolvedValue({ ok: true, data: CHECKS });
});

describe("useDraftChecks", () => {
  it("carries the caller's run storage from the answer (ADR 0058)", async () => {
    const storage = { used_bytes: 1, exceeds: true };
    draftChecks.mockResolvedValue({ ok: true, data: { ...CHECKS, storage } });
    const { result } = hook();
    await waitFor(() => expect(result.current).toMatchObject({ status: "ready", storage }));
  });

  it("is loading, then ready, and asks with the snapshot and the parameters", async () => {
    const { result } = hook();
    expect(result.current).toEqual({ status: "loading" });
    await waitFor(() => expect(result.current).toEqual(READY));
    expect(draftChecks).toHaveBeenCalledTimes(1);
    expect(draftChecks).toHaveBeenCalledWith("snap-1", PARAMS, null, null);
  });

  it("reports that the files were not read", async () => {
    draftChecks.mockResolvedValue({ ok: true, data: { ...CHECKS, files_checked: false } });
    const { result } = hook();
    await waitFor(() => expect(result.current).toMatchObject({ status: "ready", filesChecked: false }));
  });

  it("asks nothing while it is not enabled, and asks once it is", async () => {
    const { result, rerender } = hook({ enabled: false });
    expect(result.current).toEqual({ status: "none" });
    expect(draftChecks).not.toHaveBeenCalled();
    rerender({ parameters: PARAMS, enabled: true });
    expect(result.current).toEqual({ status: "loading" });
    await waitFor(() => expect(result.current.status).toBe("ready"));
  });

  it("does not ask a draft that has no start or no end", () => {
    expect(hook({ parameters: { ...PARAMS, temporal_range_start: "" } }).result.current).toEqual({ status: "none" });
    expect(hook({ parameters: { ...PARAMS, temporal_range_end: "" } }).result.current).toEqual({ status: "none" });
    expect(draftChecks).not.toHaveBeenCalled();
  });

  it("keeps the answer when Review is left and entered again, and shows it while it is left", async () => {
    const { result, rerender } = hook();
    await waitFor(() => expect(result.current.status).toBe("ready"));
    rerender({ parameters: { ...PARAMS }, enabled: false });
    expect(result.current).toEqual(READY); // Run settings shows it beside the date it concerns
    rerender({ parameters: { ...PARAMS }, enabled: true });
    expect(result.current).toEqual(READY);
    expect(draftChecks).toHaveBeenCalledTimes(1);
  });

  it("forgets the answer for parameters that were edited, and asks again when Review shows", async () => {
    const { result, rerender } = hook();
    await waitFor(() => expect(result.current.status).toBe("ready"));
    const edited = { ...PARAMS, temporal_range_end: "2001-12-31" };
    rerender({ parameters: edited, enabled: false });
    expect(result.current).toEqual({ status: "none" });
    draftChecks.mockResolvedValue({ ok: true, data: { errors: [], warnings: [], files_checked: true } });
    rerender({ parameters: edited, enabled: true });
    expect(result.current).toEqual({ status: "loading" });
    await waitFor(() => expect(result.current).toEqual({ status: "ready", errors: [], warnings: [], filesChecked: true, compute: null, storage: null }));
    expect(draftChecks).toHaveBeenCalledTimes(2);
    expect(draftChecks.mock.calls[1][1].temporal_range_end).toBe("2001-12-31");
  });

  it("asks again when a model parameter changes", async () => {
    const { result, rerender } = hook();
    await waitFor(() => expect(result.current.status).toBe("ready"));
    rerender({ parameters: { ...PARAMS, custom_params: { "Spinup.Start": "1999-01-01" } }, enabled: true });
    expect(result.current).toEqual({ status: "loading" });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(draftChecks).toHaveBeenCalledTimes(2);
  });

  it("drops an answer that arrives after the question changed", async () => {
    let first!: (value: unknown) => void;
    draftChecks.mockReturnValueOnce(new Promise((resolve) => (first = resolve)));
    const { result, rerender } = hook();
    draftChecks.mockResolvedValueOnce({ ok: true, data: { errors: [], warnings: [], files_checked: true } });
    rerender({ parameters: { ...PARAMS, temporal_range_end: "2001-12-31" }, enabled: true });
    await waitFor(() => expect(result.current).toEqual({ status: "ready", errors: [], warnings: [], filesChecked: true, compute: null, storage: null }));
    await act(async () => first({ ok: true, data: CHECKS }));
    expect(result.current).toEqual({ status: "ready", errors: [], warnings: [], filesChecked: true, compute: null, storage: null });
  });

  it("is an error when the check fails, whatever the failure", async () => {
    draftChecks.mockResolvedValue({ ok: false, reason: "error", message: "m", status: 503, code: "init_unavailable" });
    const bad = hook();
    await waitFor(() => expect(bad.result.current).toEqual({ status: "error" }));
    draftChecks.mockResolvedValue({ ok: false, reason: "session_expired" });
    const expired = hook();
    await waitFor(() => expect(expired.result.current).toEqual({ status: "error" }));
    draftChecks.mockRejectedValue(new Error("network"));
    const thrown = hook();
    await waitFor(() => expect(thrown.result.current).toEqual({ status: "error" }));
  });

  it("does not call a draft the backend refuses as invalid a failed check", async () => {
    draftChecks.mockResolvedValue({ ok: false, reason: "error", message: "bad", status: 422 });
    const { result } = hook();
    await waitFor(() => expect(result.current).toEqual({ status: "none" }));
  });

  it("asks a failed check again the next time Review shows", async () => {
    draftChecks.mockResolvedValueOnce({ ok: false, reason: "error", message: "m", status: 502 });
    const { result, rerender } = hook();
    await waitFor(() => expect(result.current).toEqual({ status: "error" }));
    rerender({ parameters: PARAMS, enabled: false });
    rerender({ parameters: PARAMS, enabled: true });
    await waitFor(() => expect(result.current).toEqual(READY));
    expect(draftChecks).toHaveBeenCalledTimes(2);
  });
});

describe("useDraftChecks, for a draft from a WBM code version", () => {
  const MISSING = {
    errors: [
      { rule: "required_input", level: "error", message: "Choose a precipitation dataset: WBM cannot run without one.", paths: ["MT_Precip.Primary"] },
      { rule: "required_input", level: "error", message: "Choose a soil available water capacity dataset: WBM cannot run without one.", paths: ["soilAWCapacity"] },
      { rule: "run_period_required", level: "error", message: "Choose the run's start date.", paths: ["MT_Code_Name.Run_Start"] },
    ],
    warnings: [],
    files_checked: true,
  };
  const BLANK: JobParameters = { ...PARAMS, temporal_range_start: "", temporal_range_end: "", custom_params: null };
  const codeHook = (isTyped?: (path: string) => boolean) =>
    renderHook((p: { parameters: JobParameters }) => useDraftChecks({ datasetId: "code:wbm:26.10.0", enabled: true, code: true, isTyped, ...p }), {
      initialProps: { parameters: BLANK },
    });
  const errorsOf = (state: unknown) => (state as { errors: { paths: string[] }[] }).errors.map((e) => e.paths[0]);

  beforeEach(() => {
    draftChecks.mockResolvedValue({ ok: true, data: MISSING });
  });

  it("drops a row's missing message the moment its value is set, before the answer to the new question arrives", async () => {
    const { result, rerender } = codeHook(() => false);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    draftChecks.mockReturnValue(new Promise(() => {})); // the new answer never comes in this test
    rerender({ parameters: { ...BLANK, custom_params: { "MT_Precip.Primary": "/wbm/data/p.init" } } });
    expect(errorsOf(result.current)).toEqual(["soilAWCapacity", "MT_Code_Name.Run_Start"]);
    rerender({ parameters: { ...BLANK, temporal_range_start: "2000-01-01", temporal_range_end: "2001-12-31", custom_params: { "MT_Precip.Primary": "/p.init" } } });
    expect(errorsOf(result.current)).toEqual(["soilAWCapacity"]);
  });

  it("asks at once for a discrete choice", async () => {
    const { result, rerender } = codeHook(() => false);
    await waitFor(() => expect(result.current.status).toBe("ready"));
    rerender({ parameters: { ...BLANK, custom_params: { "MT_Precip.Primary": "/p.init" } } });
    await waitFor(() => expect(draftChecks).toHaveBeenCalledTimes(2), { timeout: 200 });
  });

  it("waits for a pause after a typed value, and asks once", async () => {
    const { result, rerender } = codeHook((path) => path === "wbmParam.alpha");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    rerender({ parameters: { ...BLANK, custom_params: { "wbmParam.alpha": "1" } } });
    rerender({ parameters: { ...BLANK, custom_params: { "wbmParam.alpha": "12" } } });
    await new Promise((r) => setTimeout(r, 200));
    expect(draftChecks).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(draftChecks).toHaveBeenCalledTimes(2), { timeout: 1500 });
    expect(draftChecks.mock.calls[1][1].custom_params).toEqual({ "wbmParam.alpha": "12" });
  });
});
