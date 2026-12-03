import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { RunPanel } from "@/components/workspace/run-panel";
import type { PublishedAnswer } from "@/lib/jobs/types";
import type { RunFigures } from "@/lib/workspace/run-figures";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { PublishedAnswerState } from "@/lib/workspace/use-published-answer";

afterEach(cleanup);

const FIGURES: RunFigures = { cores: 1, recommended: true, time: "9 min 15 s", slurm: "13 min 52 s", cache: "Cached" };
const READY: DraftChecksState = { status: "ready", errors: [], warnings: [], filesChecked: true, compute: null };
const PARAMETERS = {
  temporal_range_start: "2000-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge"],
  custom_params: null,
};
const ANSWER: PublishedAnswer = {
  answered: true,
  reasons: [],
  period: { start: "2000-01-01", end: "2001-12-31" },
  run_id: "WBM_test",
  files: [{ group: "daily", year: 2000, variable: null, size: 100, url: "https://example.org/a.nc" } as PublishedAnswer["files"][number]],
};

function panel(props: Partial<React.ComponentProps<typeof RunPanel>> = {}) {
  const handlers = {
    onNameChange: vi.fn(),
    onDescriptionChange: vi.fn(),
    onShowChanges: vi.fn(),
    onChangeCores: vi.fn(),
  };
  render(
    <RunPanel
      blockers={0}
      checks={READY}
      figures={FIGURES}
      changes={2}
      fromCode={false}
      publishedAnswer={{ status: "none" }}
      parameters={PARAMETERS}
      submitCard={<div data-testid="submit-card">submit here</div>}
      saveButton={<button type="button">Save draft</button>}
      saveStatus={<span>Saved</span>}
      name="My run"
      description=""
      {...handlers}
      {...props}
    />
  );
  return handlers;
}

const row = (label: string) => screen.getByText(label, { selector: "dt" }).parentElement as HTMLElement;

describe("RunPanel: whether it can run", () => {
  it("is a region named Run", () => {
    panel();
    expect(screen.getByRole("region", { name: "Run" })).toBeTruthy();
  });

  it("says Ready to run, and that every check passes, when nothing is in the way", () => {
    panel();
    expect(screen.getByText("Ready to run")).toBeTruthy();
    expect(screen.getByText("Every check passes.")).toBeTruthy();
  });

  it("counts what is in the way, and says it is below", () => {
    panel({ blockers: 3 });
    expect(screen.getByText("Not ready to run")).toBeTruthy();
    expect(screen.getByText("3 things to fix, below.")).toBeTruthy();
    cleanup();
    panel({ blockers: 1 });
    expect(screen.getByText("One thing to fix, below.")).toBeTruthy();
  });

  it("says it is checking while the checks are asked, but not when something is already wrong", () => {
    panel({ checks: { status: "loading" } });
    expect(screen.getByText("Checking the run")).toBeTruthy();
    cleanup();
    panel({ checks: { status: "loading" }, blockers: 1 });
    expect(screen.getByText("Not ready to run")).toBeTruthy();
  });

  it("says when the datasets could not be checked, which does not hold the run back", () => {
    panel({ checks: { status: "error" } });
    expect(screen.getByText("Ready to run")).toBeTruthy();
    expect(screen.getByText(/could not be checked here; the submit checks them too/)).toBeTruthy();
  });

  it("holds the submit card it is given", () => {
    panel();
    expect(screen.getByTestId("submit-card")).toBeTruthy();
  });
});

describe("RunPanel: the figures", () => {
  it("lists the changes, the cores, the estimated time, SLURM's time and the cache", () => {
    panel();
    expect(within(row("Changes")).getByRole("button", { name: "2 from the snapshot" })).toBeTruthy();
    expect(row("Cores").textContent).toBe("Cores1 · recommended");
    expect(row("Estimated time").textContent).toBe("Estimated time9 min 15 s");
    expect(row("SLURM asks for").textContent).toBe("SLURM asks for13 min 52 s");
    expect(row("Input cache").textContent).toBe("Input cacheCached");
  });

  it("leaves out SLURM's time and the cache when they are not known", () => {
    panel({ figures: { ...FIGURES, slurm: null, cache: null, recommended: false, cores: null } });
    expect(screen.queryByText("SLURM asks for")).toBeNull();
    expect(screen.queryByText("Input cache")).toBeNull();
    expect(row("Cores").textContent).toBe("CoresNot known");
  });

  it("says None for no changes, and 'set' for a draft from a WBM code version", () => {
    panel({ changes: 0 });
    expect(row("Changes").textContent).toBe("ChangesNone");
    cleanup();
    panel({ changes: 4, fromCode: true });
    expect(within(row("Changes")).getByRole("button", { name: "4 set" })).toBeTruthy();
  });

  it("opens the Changes tab from the count, and takes you to the cores from Change cores", () => {
    const { onShowChanges, onChangeCores } = panel();
    fireEvent.click(screen.getByRole("button", { name: "2 from the snapshot" }));
    expect(onShowChanges).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Change cores" }));
    expect(onChangeCores).toHaveBeenCalledTimes(1);
  });
});

describe("RunPanel: published results", () => {
  const answered: PublishedAnswerState = { status: "answered", answer: ANSWER };

  it("puts the notice and the compact card before the submit card when the snapshot already has the results", () => {
    panel({ publishedAnswer: answered });
    const notice = screen.getByRole("heading", { name: "This simulation has already been run" });
    const card = screen.getByRole("heading", { name: "Published results" });
    const submit = screen.getByTestId("submit-card");
    expect(notice.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // compact: the files are behind Show files
    expect(screen.queryAllByRole("link", { name: /Download/ })).toHaveLength(0);
    expect(screen.getByRole("button", { name: /Show files/ })).toBeTruthy();
  });

  it("shows a skeleton and no submit card while the results are looked up", () => {
    panel({ publishedAnswer: { status: "loading" } });
    expect(screen.getByText("Checking whether this is already published…")).toBeTruthy();
    expect(screen.queryByTestId("submit-card")).toBeNull();
  });

  it("says the lookup failed and still offers the submit card", () => {
    panel({ publishedAnswer: { status: "error" } });
    expect(screen.getByText(/couldn't check whether this is already published/)).toBeTruthy();
    expect(screen.getByTestId("submit-card")).toBeTruthy();
  });

  it("shows no notice for none", () => {
    panel();
    expect(screen.queryByText("This simulation has already been run")).toBeNull();
  });
});

describe("RunPanel: saving and the name", () => {
  it("has the save status and the Save button", () => {
    panel();
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save draft" })).toBeTruthy();
  });

  it("has the Name and Description of the draft, and reports what is typed", () => {
    const { onNameChange, onDescriptionChange } = panel();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
    expect(onNameChange).toHaveBeenCalledWith("Renamed");
    fireEvent.change(screen.getByLabelText(/Description/), { target: { value: "Why" } });
    expect(onDescriptionChange).toHaveBeenCalledWith("Why");
  });

  it("switches the changes link, Change cores and the name off while a submit is under way", () => {
    panel({ disabled: true });
    expect(screen.getByRole("button", { name: "Change cores" }).matches(":disabled")).toBe(true);
    expect(screen.getByLabelText("Name").matches(":disabled")).toBe(true);
  });
});
