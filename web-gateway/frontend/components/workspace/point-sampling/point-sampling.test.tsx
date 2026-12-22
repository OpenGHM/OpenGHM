import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { OutputInventory } from "@/lib/repository/output";
import type { PointSampling, PointSamplingResult } from "@/lib/point-sampling/types";

const api = vi.hoisted(() => ({
  listPointSamplings: vi.fn(),
  startPointSampling: vi.fn(),
  cancelPointSampling: vi.fn(),
  deletePointSampling: vi.fn(),
  fetchPointSamplingLog: vi.fn(),
  fetchPointSamplingResult: vi.fn(),
}));
vi.mock("@/lib/point-sampling/api", () => api);

const live = vi.hoisted(() => ({ value: { status: "COMPLETED", view: { files: "present" } } as { status: string; view: { files: string | null } } }));
vi.mock("@/components/workspace/live-job-provider", () => ({ useLiveJobContext: () => live.value }));

const inventory: OutputInventory = {
  grid: { bounds: { west: -180, south: -90, east: 180, north: 90 }, cellSize: 0.5 },
  resolutions: { daily: { years: [2001], first: "2001-01-01", last: "2001-12-31" } },
  variables: [
    { name: "runoff", longName: "Runoff", units: "mm/d", resolutions: { daily: { years: [2001] } } },
    { name: "discharge", longName: "Discharge", units: "m3/s", resolutions: { daily: { years: [2001] } } },
  ],
};
const inv = vi.hoisted(() => ({ state: { data: null as unknown, dataUrl: null, loading: false, problem: null as null | { kind: string; message: string } } }));
vi.mock("@/components/output/use-output-json", () => ({ useOutputJson: (url: string | null) => (url ? inv.state : { data: null, dataUrl: null, loading: false, problem: null }) }));

import { PointSamplingPanel, PointSamplingSection } from "@/components/workspace/point-sampling/point-sampling-section";

const sampling = (over: Partial<PointSampling> = {}): PointSampling => ({
  id: "20261215-abcd1234",
  job_id: "job-1",
  state: "sampling",
  variable: "runoff_d",
  start_date: "2001-01-01",
  end_date: "2001-12-31",
  snap_km: 5,
  points: [{ id: "p1", lon: -105.5, lat: 40 }],
  slurm_job_id: "123",
  cancel_requested: false,
  cores: 1,
  walltime: "00:30:00",
  created_at: "2026-12-15T10:00:00Z",
  submitted_at: "2026-12-15T10:00:05Z",
  finished_at: null,
  result: null,
  ...over,
});

const doneResult = {
  headline: "Sampled 2 of 3 points. 1 was outside the river network.",
  lines: [],
  exit_code: 0,
  counts: { asked: 3, ok: 2, outside: 1 },
  seconds: 12,
  points: [
    { id: "p1", lon: -105.5, lat: 40, status: "ok" as const, snap_lon: -105.25, snap_lat: 40.25, snap_km: 3.1 },
    { id: "p2", lon: 10, lat: 20, status: "outside" as const, snap_lon: null, snap_lat: null, snap_km: null },
    { id: "p3", lon: 11, lat: 21, status: "no_data" as const, snap_lon: 11, snap_lat: 21, snap_km: 0 },
  ],
};
const resultBody: PointSamplingResult = {
  id: "20261215-abcd1234",
  variable: "runoff_d",
  start_date: "2001-01-01",
  end_date: "2001-01-03",
  dates: ["2001-01-01", "2001-01-02", "2001-01-03"],
  series: { p1: [1, null, 3], p3: [null, null, null] },
  points: doneResult.points,
};

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => {
  live.value = { status: "COMPLETED", view: { files: "present" } };
  inv.state = { data: inventory, dataUrl: null, loading: false, problem: null };
  api.listPointSamplings.mockResolvedValue({ ok: true, data: { items: [], total: 0 } });
  api.fetchPointSamplingLog.mockResolvedValue({ ok: true, data: { exists: true, data: "log line", offset: 0, next_offset: 8, size: 8, eof: true } });
  api.fetchPointSamplingResult.mockResolvedValue({ ok: true, data: resultBody });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the section", () => {
  it("shows for a completed run with its files", async () => {
    render(<PointSamplingSection jobId="job-1" pollMs={10} />);
    expect(screen.getByRole("heading", { name: "Point sampling" })).toBeTruthy();
    await screen.findByText("No point samplings yet");
  });

  it.each(["DRAFT", "PENDING", "SUBMITTED", "RUNNING", "COMPLETING", "FAILED", "CANCELLED"])("is absent for a %s run", (status) => {
    live.value = { status, view: { files: "present" } };
    const { container } = render(<PointSamplingSection jobId="job-1" />);
    expect(container.innerHTML).toBe("");
    expect(api.listPointSamplings).not.toHaveBeenCalled();
  });

  it("is absent when the run's files are gone, and in a preview", () => {
    live.value = { status: "COMPLETED", view: { files: "purged" } };
    expect(render(<PointSamplingSection jobId="job-1" />).container.innerHTML).toBe("");
    cleanup();
    live.value = { status: "COMPLETED", view: { files: "present" } };
    expect(render(<PointSamplingSection jobId="job-1" preview />).container.innerHTML).toBe("");
  });

  it("says how it differs from the nearest-cell series", async () => {
    render(<PointSamplingSection jobId="job-1" />);
    await screen.findByText("No point samplings yet");
    expect(screen.getByText(/nearest cell/)).toBeTruthy();
    expect(screen.getByText(/river network/)).toBeTruthy();
  });
});

describe("a run whose code cannot be sampled", () => {
  const reason = "Point sampling needs a simulation made with WBM 26.10.0 or later; this one used WBM 22.1.1.";
  const unsupported = { ok: false, reason };

  it("says why and offers no way to start one", async () => {
    api.listPointSamplings.mockResolvedValue({ ok: true, data: { items: [], total: 0, supported: unsupported } });
    render(<PointSamplingPanel jobId="job-1" pollMs={10} />);
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /New point sampling/ })).toBeNull();
    expect(screen.queryByText("No point samplings yet")).toBeNull();
  });

  it("still lists the samplings it has", async () => {
    api.listPointSamplings.mockResolvedValue({
      ok: true,
      data: { items: [sampling({ state: "done", result: doneResult })], total: 1, supported: unsupported },
    });
    render(<PointSamplingPanel jobId="job-1" pollMs={10} />);
    expect(await screen.findByText(reason)).toBeTruthy();
    expect(await screen.findByText("Runoff (mm/d), daily")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /New point sampling/ })).toBeNull();
  });

  it("is as before when supported", async () => {
    api.listPointSamplings.mockResolvedValue({ ok: true, data: { items: [], total: 0, supported: { ok: true, reason: null } } });
    render(<PointSamplingPanel jobId="job-1" pollMs={10} />);
    expect(await screen.findByRole("button", { name: /New point sampling/ })).toBeTruthy();
  });
});

describe("the list", () => {
  it("shows a skeleton, then the samplings with their state and labels", async () => {
    let resolve!: (v: unknown) => void;
    api.listPointSamplings.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    render(<PointSamplingPanel jobId="job-1" pollMs={10} />);
    expect(screen.getByRole("status", { name: "Loading point samplings" })).toBeTruthy();
    resolve({ ok: true, data: { items: [sampling({ state: "done", result: doneResult }), sampling({ id: "x", state: "failed" })], total: 2 } });
    expect(await screen.findAllByText("Runoff (mm/d), daily")).toHaveLength(2);
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getAllByText(/1 point · Snaps within 5 km/)).toHaveLength(2);
  });

  it("shows the empty state with the action, which opens the drawer", async () => {
    render(<PointSamplingPanel jobId="job-1" pollMs={10} />);
    fireEvent.click(await screen.findByRole("button", { name: "New point sampling" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("says when the list cannot be read and tries again", async () => {
    api.listPointSamplings.mockResolvedValueOnce({ ok: false, reason: "error", message: "boom", status: 503, code: "anvil_unreachable" });
    render(<PointSamplingPanel jobId="job-1" pollMs={10} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be reached/);
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await screen.findByText("No point samplings yet");
  });

  it("polls while one is sampling, shows the change in place, and stops when none is", async () => {
    api.listPointSamplings
      .mockResolvedValueOnce({ ok: true, data: { items: [sampling()], total: 1 } })
      .mockResolvedValue({ ok: true, data: { items: [sampling({ state: "done", result: doneResult })], total: 1 } });
    render(<PointSamplingPanel jobId="job-1" pollMs={10} />);
    expect(await screen.findByText("Sampling")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Done")).toBeTruthy());
    const calls = api.listPointSamplings.mock.calls.length;
    await new Promise((r) => setTimeout(r, 60));
    expect(api.listPointSamplings.mock.calls.length).toBe(calls);
  });

  it("does not poll when nothing is going", async () => {
    api.listPointSamplings.mockResolvedValue({ ok: true, data: { items: [sampling({ state: "done", result: doneResult })], total: 1 } });
    render(<PointSamplingPanel jobId="job-1" pollMs={10} />);
    await screen.findByText("Done");
    await new Promise((r) => setTimeout(r, 50));
    expect(api.listPointSamplings).toHaveBeenCalledTimes(1);
  });

  it("cancels a sampling that is going from its row", async () => {
    api.listPointSamplings.mockResolvedValue({ ok: true, data: { items: [sampling()], total: 1 } });
    api.cancelPointSampling.mockResolvedValue({ ok: true, data: sampling({ cancel_requested: true }) });
    render(<PointSamplingPanel jobId="job-1" pollMs={1000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Cancel the/ }));
    await screen.findByText("Cancelling");
    expect(api.cancelPointSampling).toHaveBeenCalledWith("job-1", "20261215-abcd1234");
  });

  it("deletes a finished one after a confirmation, and says why a delete failed", async () => {
    api.listPointSamplings.mockResolvedValue({ ok: true, data: { items: [sampling({ state: "done", result: doneResult })], total: 1 } });
    api.deletePointSampling.mockResolvedValueOnce({ ok: false, reason: "error", status: 409, code: "point_sampling_active", message: "raw" });
    render(<PointSamplingPanel jobId="job-1" pollMs={1000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Delete the/ }));
    expect(api.deletePointSampling).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Cancel it before deleting/);
    api.deletePointSampling.mockResolvedValueOnce({ ok: true, data: null });
    fireEvent.click(screen.getByRole("button", { name: /^Delete the/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByText("No point samplings yet");
  });
});

describe("an opened sampling", () => {
  const open = async (s: PointSampling) => {
    api.listPointSamplings.mockResolvedValue({ ok: true, data: { items: [s], total: 1 } });
    render(<PointSamplingPanel jobId="job-1" pollMs={1000} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Open the/ }));
  };

  it("shows the live log and Cancel while sampling", async () => {
    await open(sampling());
    expect(await screen.findByText(/waiting for Anvil or running/)).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText("Live log of the point sampling").textContent).toContain("log line"));
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("shows the headline and the last lines of a failure", async () => {
    await open(sampling({ state: "failed", result: { ...doneResult, headline: "The request was refused.", lines: ["line one", "line two"], counts: null, points: [] } }));
    expect(await screen.findByText("The request was refused.")).toBeTruthy();
    expect(screen.getByText(/line one/).textContent).toContain("line two");
  });

  it("shows the points in words, the chart with the first points, and the downloads", async () => {
    await open(sampling({ state: "done", result: doneResult }));
    // said once: the headline carries the counts
    const headline = await screen.findByText(/Sampled 2 of 3 points\. 1 was outside the river network\./);
    expect(headline.textContent).not.toMatch(/on the network, 1 outside/);
    expect(screen.getByText("On the network")).toBeTruthy();
    expect(screen.getByText("Outside the model domain or river network (no series)")).toBeTruthy();
    expect(screen.getByText("No data")).toBeTruthy();
    // an outside point has no checkbox; the two with a series are ticked
    await waitFor(() => expect(screen.getByRole("img", { name: /2 points, 3 values each/ })).toBeTruthy());
    expect(screen.queryByRole("checkbox", { name: "Show p2 in the chart" })).toBeNull();
    expect((screen.getByRole("checkbox", { name: "Show p1 in the chart" }) as HTMLElement).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("checkbox", { name: "Show p3 in the chart" }));
    await waitFor(() => expect(screen.getByRole("img", { name: /1 point, 3 values each/ })).toBeTruthy());
    for (const f of ["series.csv", "points.csv", "result.json"]) expect(screen.getByRole("button", { name: f })).toBeTruthy();
    expect(screen.getByText("tools/point_sampling/20261215-abcd1234/")).toBeTruthy();
    expect(screen.getByText("3.1 km")).toBeTruthy();
    await waitFor(() => expect(api.fetchPointSamplingResult).toHaveBeenCalled());
  });

  it("shows a busy state on the download button that was clicked until the answer arrives", async () => {
    await open(sampling({ state: "done", result: doneResult }));
    let release: (r: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (release = resolve))));
    const button = await screen.findByRole("button", { name: "series.csv" });
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
    expect(screen.getByRole("button", { name: "points.csv" }).getAttribute("aria-busy")).toBe("false");
    release(new Response("{}", { status: 502 }));
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("false"));
    vi.unstubAllGlobals();
  });

  it("tells a failed download beside the Download buttons, not at the top of the page", async () => {
    await open(sampling({ state: "done", result: doneResult }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 502 })));
    const button = await screen.findByRole("button", { name: "series.csv" });
    fireEvent.click(button);
    const alert = await screen.findByRole("alert");
    expect(alert.parentElement?.contains(button)).toBe(true);
    vi.unstubAllGlobals();
  });

  it("says why a result could not be read and still lists the points", async () => {
    api.fetchPointSamplingResult.mockResolvedValue({ ok: false, reason: "error", status: 413, code: "result_too_large", message: "raw" });
    await open(sampling({ state: "done", result: doneResult }));
    expect((await screen.findByText(/too large to show/)).textContent).toMatch(/series.csv/);
    expect(screen.getByText("No data")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy());
  });

  it("goes back to the list", async () => {
    await open(sampling({ state: "failed", result: { ...doneResult, headline: "Failed.", counts: null } }));
    fireEvent.click(await screen.findByRole("button", { name: /All point samplings/ }));
    expect(await screen.findAllByText("Runoff (mm/d), daily")).toBeTruthy();
  });
});

describe("the new point sampling drawer", () => {
  const openDrawer = async () => {
    render(<PointSamplingPanel jobId="job-1" pollMs={1000} />);
    fireEvent.click(await screen.findByRole("button", { name: "New point sampling" }));
    return screen.findByRole("dialog");
  };

  it("offers the run's variables with labels, and defaults the period to the run's", async () => {
    const dialog = await openDrawer();
    const select = within(dialog).getByLabelText("Variable") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["runoff_d", "discharge_d"]);
    expect([...select.options].map((o) => o.textContent)).toContain("Discharge (m3/s), daily");
    expect((within(dialog).getByLabelText("First day") as HTMLInputElement).value).toBe("2001-01-01");
    expect((within(dialog).getByLabelText("Last day") as HTMLInputElement).value).toBe("2001-12-31");
    expect((within(dialog).getByLabelText(/Snap distance/) as HTMLInputElement).value).toBe("0");
  });

  it("falls back to a text input when the inventory cannot be read", async () => {
    inv.state = { data: null, dataUrl: null, loading: false, problem: { kind: "error", message: "Anvil could not be reached to read the output." } };
    const dialog = await openDrawer();
    expect(within(dialog).getByText(/Anvil could not be reached to read the output/)).toBeTruthy();
    expect((within(dialog).getByLabelText("Variable") as HTMLInputElement).tagName).toBe("INPUT");
  });

  it("names each problem beside its field after Start, and sends nothing", async () => {
    const dialog = await openDrawer();
    fireEvent.click(within(dialog).getByRole("button", { name: "Start point sampling" }));
    expect(within(dialog).getAllByRole("alert")[0].textContent).toMatch(/fixing/);
    expect(within(dialog).getByText("Add at least one point.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("ID of point 1"), { target: { value: "bad id" } });
    fireEvent.change(within(dialog).getByLabelText("Longitude of point 1"), { target: { value: "200" } });
    fireEvent.change(within(dialog).getByLabelText("Latitude of point 1"), { target: { value: "10" } });
    expect(within(dialog).getByText(/may use only letters/)).toBeTruthy();
    expect(within(dialog).getByText(/between -180 and 180/)).toBeTruthy();
    expect(api.startPointSampling).not.toHaveBeenCalled();
  });

  it("adds pasted points, reports bad lines by number and adds nothing then", async () => {
    const dialog = await openDrawer();
    fireEvent.click(within(dialog).getByRole("button", { name: "Paste from a table" }));
    fireEvent.change(within(dialog).getByLabelText(/One point per line/), { target: { value: "id,lon,lat\na,1,2\nb,300,2\nc,x,y" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add to the table" }));
    expect(within(dialog).getByText(/Line 3: Longitude must be between/)).toBeTruthy();
    expect(within(dialog).getByText(/Line 4: Longitude must be a number/)).toBeTruthy();
    expect(within(dialog).getByLabelText("ID of point 1")).toHaveProperty("value", "");
    fireEvent.change(within(dialog).getByLabelText(/One point per line/), { target: { value: "id,lon,lat\na,1,2\nb,3,4" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add to the table" }));
    expect((within(dialog).getByLabelText("ID of point 1") as HTMLInputElement).value).toBe("a");
    expect((within(dialog).getByLabelText("Latitude of point 2") as HTMLInputElement).value).toBe("4");
  });

  it("refuses a pasted id that is already in the table, naming it", async () => {
    const dialog = await openDrawer();
    fireEvent.change(within(dialog).getByLabelText("ID of point 1"), { target: { value: "Gauge" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Paste from a table" }));
    fireEvent.change(within(dialog).getByLabelText(/One point per line/), { target: { value: "gauge,1,2" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add to the table" }));
    expect(within(dialog).getByText('Line 1: the ID "gauge" is already in the table.')).toBeTruthy();
  });

  it("adds and removes rows", async () => {
    const dialog = await openDrawer();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add point" }));
    expect(within(dialog).getByLabelText("ID of point 2")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove point 2" }));
    expect(within(dialog).queryByLabelText("ID of point 2")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove point 1" }));
    expect(within(dialog).getByLabelText("ID of point 1")).toBeTruthy();
  });

  const fillOne = (dialog: HTMLElement) => {
    fireEvent.change(within(dialog).getByLabelText("ID of point 1"), { target: { value: "p1" } });
    fireEvent.change(within(dialog).getByLabelText("Longitude of point 1"), { target: { value: "-105.5" } });
    fireEvent.change(within(dialog).getByLabelText("Latitude of point 1"), { target: { value: "40" } });
  };

  it("sends the request, shows a pending state, then the new sampling opened", async () => {
    let resolve!: (v: unknown) => void;
    api.startPointSampling.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const dialog = await openDrawer();
    fillOne(dialog);
    fireEvent.change(within(dialog).getByLabelText(/Snap distance/), { target: { value: "5" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Start point sampling" }));
    expect(within(dialog).getByRole("button", { name: /Starting/ })).toHaveProperty("disabled", true);
    expect(api.startPointSampling).toHaveBeenCalledWith("job-1", {
      variable: "runoff_d",
      start_date: "2001-01-01",
      end_date: "2001-12-31",
      snap_km: 5,
      points: [{ id: "p1", lon: -105.5, lat: 40 }],
    });
    resolve({ ok: true, data: sampling() });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText(/waiting for Anvil or running/)).toBeTruthy();
  });

  it("keeps the drawer open and says a limit with its numbers", async () => {
    api.startPointSampling.mockResolvedValueOnce({
      ok: false,
      reason: "error",
      status: 429,
      code: "point_sampling_limit",
      message: "You already have 2 point samplings going. Wait for one to finish.",
    });
    const dialog = await openDrawer();
    fillOne(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Start point sampling" }));
    await waitFor(() => expect(within(dialog).getByText(/You already have 2 point samplings going/)).toBeTruthy());
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("closes without sending on Cancel", async () => {
    const dialog = await openDrawer();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.startPointSampling).not.toHaveBeenCalled();
  });
});
