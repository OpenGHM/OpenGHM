import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { JobStatus, JobStatusResponse } from "@/lib/jobs/types";

const { pollJobStatus, refresh, push, duplicateDraft } = vi.hoisted(() => ({
  pollJobStatus: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  duplicateDraft: vi.fn(),
}));
// The site header reads the session, which these tests have no provider for.
vi.mock("@/components/landing/header", () => ({ Header: () => null }));
vi.mock("@/lib/jobs/actions", () => ({
  pollJobStatus,
  cancelJob: vi.fn(),
  deleteDraft: vi.fn(),
  deriveDraft: vi.fn(),
  duplicateDraft,
  submitDraft: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh }),
  usePathname: () => "/workspace/x",
}));

import { JobHeader } from "@/components/workspace/job-header";
import { JobAccessProvider, type JobAccess } from "@/components/workspace/job-access";
import { LiveJobProvider } from "@/components/workspace/live-job-provider";
import { fakeDraft, previewDraftJob } from "@/lib/workspace/fixtures";

// Radix's popper and focus code read browser APIs jsdom does not have.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  pollJobStatus.mockReset();
  refresh.mockReset();
  push.mockReset();
  duplicateDraft.mockReset();
});
afterEach(() => {
  cleanup();
  document.body.style.pointerEvents = "";
});

function renderHeader(
  key: string,
  { preview = true, access }: { preview?: boolean; access?: JobAccess } = {}
) {
  const job = previewDraftJob(key);
  const Access = ({ children }: { children: React.ReactNode }) =>
    access ? <JobAccessProvider access={access}>{children}</JobAccessProvider> : <>{children}</>;
  return render(
    <Access>
    <LiveJobProvider
      jobId={job.id}
      initialStatus={job.status}
      initialData={{
        cancel_requested_at: job.cancel_requested_at,
        work_dir: job.work_dir,
        files: job.files,
      }}
      preview={preview}
    >
      <JobHeader job={job} preview={preview} />
    </LiveJobProvider>
    </Access>
  );
}

const button = (name: string) => screen.queryByRole("button", { name });
/** A button-styled link: it only opens the new-snapshot draft wizard, so it is a link. */
const startLink = (name: string) => screen.queryByRole("link", { name });

describe("the header", () => {
  it("has no actions while the job is active: Cancel is in the status summary", () => {
    for (const key of ["pending", "submitted", "running", "completing", "cancelling"]) {
      renderHeader(key);
      expect(button("Cancel simulation")).toBeNull();
      expect(button("Duplicate")).toBeNull();
      expect(startLink("New from this model snapshot")).toBeNull();
      expect(button("Delete snapshot draft")).toBeNull();
      cleanup();
    }
  });

  it.each(["completed", "failed:timeout", "cancelled:user"])(
    "shows New from this model snapshot (a link to the new-snapshot draft wizard) and Delete, once %s",
    (key) => {
      renderHeader(key);
      expect(startLink("New from this model snapshot")).not.toBeNull();
      expect(button("Delete snapshot draft")).not.toBeNull();
      expect(screen.queryByRole("menu")).toBeNull();
      expect(button("Cancel simulation")).toBeNull();
    }
  );

  it.each(["completed", "failed:timeout", "cancelled:user"])(
    "does not repeat the retry the status summary has, once %s",
    (key) => {
      renderHeader(key);
      expect(button("Try again with these settings")).toBeNull();
    }
  );

  it("offers Duplicate in the header of a completed job, which has no copy action in its summary", () => {
    renderHeader("completed");
    const duplicate = button("Duplicate");
    expect(duplicate).not.toBeNull();
    expect(duplicate?.getAttribute("data-variant")).toBe("on-dark");
    expect(button("Try again with these settings")).toBeNull();
  });

  it.each(["failed:timeout", "failed:wbm_error", "cancelled:user"])(
    "leaves the copy action of a job that is %s to its status summary: no Duplicate in the header",
    (key) => {
      renderHeader(key);
      expect(button("Duplicate")).toBeNull();
    }
  );

  it("copies the snapshot draft into a new draft when Duplicate is pressed", async () => {
    duplicateDraft.mockResolvedValue({ ok: true, data: fakeDraft("DRAFT", { id: "copy-1" }) });
    renderHeader("completed");
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workspace/copy-1?step=region_period"));
    expect(duplicateDraft).toHaveBeenCalledWith(previewDraftJob("completed").id);
  });

  it("titles the page with the snapshot draft's name, with the status beside it", () => {
    renderHeader("running");
    // No name of its own: the snapshot's short title and the run period, not the run id.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("WBM simulation as tutorial: [Global] · 2001");
    expect(screen.getByText("Running")).toBeTruthy();
  });

  it("leaves what the job is based on, its run id and its Slurm job to the Run details card", () => {
    const job = previewDraftJob("completed", { overrides: { about: { name: "My CONUS run" } } });
    render(
      <LiveJobProvider jobId={job.id} initialStatus={job.status} initialData={{}} preview>
        <JobHeader job={job} preview />
      </LiveJobProvider>
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("My CONUS run");
    expect(screen.queryByText(new RegExp(job.sim_id))).toBeNull();
    expect(screen.queryByText(/Slurm #/)).toBeNull();
    expect(screen.queryByRole("link", { name: /Based on/ })).toBeNull();
    // The one link besides the breadcrumb's and "New from this model snapshot".
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual([
      "Snapshot drafts",
      "New from this model snapshot",
    ]);
  });

  it("is the navy band, like the repository's, with its actions drawn for it", () => {
    const { container } = renderHeader("completed");
    expect((container.firstElementChild as HTMLElement).className).toContain("bg-hero");
    // The status sits on a white pill, so its colour stays readable.
    expect(screen.getByText("Completed").parentElement?.className).toContain("bg-white");
    const del = screen.getByRole("button", { name: "Delete snapshot draft" });
    expect(del.className).toContain("text-hero-error");
    expect(screen.getByRole("link", { name: "New from this model snapshot" }).getAttribute("data-variant")).toBe("on-dark");
  });

  it("shows the title of the snapshot it is based on as a plain line under the name, with the status pill above the name", () => {
    renderHeader("completed");
    const job = previewDraftJob("completed");
    const title = screen.getByRole("heading", { level: 1 });
    expect(screen.getByText(job.dataset_title).tagName).toBe("P");
    expect(screen.getByText(job.dataset_title).getAttribute("href")).toBeNull();
    // The pill comes before the name, a dot in its colour inside it.
    const pill = screen.getByText("Completed");
    expect(pill.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pill.querySelector(".bg-current")).not.toBeNull();
    expect(pill.className).toContain("bg-status-completed/10");
  });

  it("sets an auto id in mono and a name its owner gave in the page's own face", () => {
    const noTitle = previewDraftJob("completed", { overrides: { dataset_title: "" } });
    render(
      <LiveJobProvider jobId={noTitle.id} initialStatus={noTitle.status} initialData={{}} preview>
        <JobHeader job={noTitle} preview />
      </LiveJobProvider>
    );
    expect(screen.getByRole("heading", { level: 1 }).firstElementChild?.className).toContain("font-mono");
    cleanup();
    const job = previewDraftJob("completed", { overrides: { about: { name: "My CONUS run" } } });
    render(
      <LiveJobProvider jobId={job.id} initialStatus={job.status} initialData={{}} preview>
        <JobHeader job={job} preview />
      </LiveJobProvider>
    );
    expect(screen.getByRole("heading", { level: 1 }).firstElementChild?.className).not.toContain("font-mono");
  });

  it("has the breadcrumb in the header", () => {
    renderHeader("completed");
    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(nav.querySelector("a")?.getAttribute("href")).toBe("/workspace");
    expect(screen.queryByText("Back to snapshot drafts")).toBeNull();
  });

  it("keeps the breadcrumb's current page to one line, the whole name being the page's title", () => {
    renderHeader("completed");
    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    const current = nav.querySelector("[aria-current='page']")!;
    expect(current.className).toContain("truncate");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(current.textContent);
  });
});

function answer(status: JobStatus): JobStatusResponse {
  const job = previewDraftJob("running");
  return {
    job_id: job.id,
    sim_id: job.sim_id,
    status,
    slurm_job_id: job.slurm_job_id,
    submitted_at: job.submitted_at,
    started_at: job.started_at,
    completed_at: new Date().toISOString(),
    status_reason: null,
    work_dir: job.work_dir,
    slurm_state: null,
    slurm_exit_code: null,
    slurm_start: null,
    slurm_end: null,
    failure: null,
    cancel_requested_at: null,
    cancel_requested_by_email: null,
    files: "present",
    output: null,
    files_expire_at: null,
    files_expired_at: null,
    retention_hold: false,
    storage_bytes: null,
    storage_files: null,
    live: null,
  };
}

describe("when the status moves on", () => {
  it("gains its buttons and announces the new status, without a reload", async () => {
    pollJobStatus.mockResolvedValue({ ok: true, data: answer("CANCELLED") });
    renderHeader("running", { preview: false });

    // First render: no buttons, and nothing announced.
    expect(button("Delete snapshot draft")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");

    await waitFor(() => expect(button("Delete snapshot draft")).not.toBeNull());
    expect(screen.getByRole("status").textContent).toBe("Status: Cancelled");
    // The page itself is asked for again, so the verdict follows.
    expect(refresh).toHaveBeenCalled();
  });

  it("is the only live region for status", () => {
    const { container } = renderHeader("running");
    expect(container.querySelectorAll('[aria-live], [role="status"]')).toHaveLength(1);
  });
});

describe("the Delete button", () => {
  it("opens the delete dialog, and leaves the page usable and focus on the button when it closes", async () => {
    renderHeader("failed:timeout");
    const trigger = screen.getByRole("button", { name: "Delete snapshot draft" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(await screen.findByText("Delete this snapshot draft?")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByText("Delete this snapshot draft?")).toBeNull());

    expect(document.body.style.pointerEvents).not.toBe("none");
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe("the actions on a phone", () => {
  beforeAll(() => {
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.releasePointerCapture ??= () => {};
    Element.prototype.scrollIntoView ??= () => {};
  });

  const openMenu = () => {
    fireEvent.pointerDown(screen.getByRole("button", { name: "More actions" }), { button: 0, ctrlKey: false });
    return screen.getByRole("menu");
  };

  it("has one More actions button, for below sm, next to the buttons that are for sm and up", () => {
    renderHeader("completed");
    expect(screen.getByRole("button", { name: "More actions" }).closest("div")?.className).toContain("sm:hidden");
    expect(button("Delete snapshot draft")?.closest("div")?.className).toContain("hidden");
    expect(button("Delete snapshot draft")?.closest("div")?.className).toContain("sm:flex");
  });

  it.each(["pending", "running", "cancelling"])("has none while the job is %s", (key) => {
    renderHeader(key);
    expect(button("More actions")).toBeNull();
  });

  it("holds Duplicate, New from this model snapshot and Delete, with Delete in the destructive colour", () => {
    renderHeader("completed");
    const menu = openMenu();
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
    expect(items.map((i) => i.textContent)).toEqual(["Duplicate", "New from this model snapshot", "Delete snapshot draft"]);
    expect(items[2].getAttribute("data-variant")).toBe("destructive");
    expect(items[1].getAttribute("href")).toBe(
      `/workspace/new/${previewDraftJob("completed").dataset_id}?step=region_period`
    );
  });

  it("leaves Duplicate out where the status summary has the copy action", () => {
    renderHeader("failed:timeout");
    const menu = openMenu();
    expect(Array.from(menu.querySelectorAll('[role="menuitem"]')).map((i) => i.textContent)).toEqual([
      "New from this model snapshot",
      "Delete snapshot draft",
    ]);
  });

  it("copies the snapshot draft, as the Duplicate button does", async () => {
    duplicateDraft.mockResolvedValue({ ok: true, data: fakeDraft("DRAFT", { id: "copy-2" }) });
    renderHeader("completed");
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/workspace/copy-2?step=region_period"));
    expect(duplicateDraft).toHaveBeenCalledWith(previewDraftJob("completed").id);
  });

  it("opens the same delete confirmation, which keeps the page usable and returns focus to the menu button", async () => {
    renderHeader("completed");
    const trigger = screen.getByRole("button", { name: "More actions" });
    trigger.focus();
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete snapshot draft" }));
    expect(await screen.findByText("Delete this snapshot draft?")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByText("Delete this snapshot draft?")).toBeNull());
    expect(document.body.style.pointerEvents).not.toBe("none");
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe("the header for someone who does not own the job (staff or an administrator)", () => {
  it("offers neither Duplicate nor Delete, which the backend refuses with a 404, but still the link to start a new snapshot", () => {
    renderHeader("completed", { access: { owner: false, publisher: false } });
    expect(button("Duplicate")).toBeNull();
    expect(button("Delete snapshot draft")).toBeNull();
    expect(startLink("New from this model snapshot")).not.toBeNull();
  });
});
