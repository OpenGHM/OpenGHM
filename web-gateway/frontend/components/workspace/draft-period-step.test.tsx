import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { JobParameters } from "@/lib/jobs/types";

import { DraftPeriodStep } from "@/components/workspace/draft-period-step";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { fakeDataset, fakeModelParameters, fakeStepTree } from "@/lib/workspace/fixtures";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

afterEach(cleanup);

// 2001-01-01 .. 2001-12-31, one file per year.
const dataset = fakeDataset({ runStartAlignment: "year" });
const FOUND: DraftContext = { dataset, snapshotState: "found" };
const NO_SNAPSHOT: DraftContext = { dataset: null, snapshotState: "unavailable" };
const TREE: ModelParametersState = { status: "ready", tree: fakeStepTree() };

const PARAMETERS: JobParameters = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge", "runoff", "streamAge"],
  custom_params: null,
};

function step(props: Partial<React.ComponentProps<typeof DraftPeriodStep>> = {}) {
  const onParametersChange = vi.fn();
  const view = render(
    <DraftPeriodStep
      datasetId="snap-1"
      datasetTitle="Kept title"
      ctx={FOUND}
      parameters={PARAMETERS}
      serverErrors={{}}
      startRefusal={null}
      onParametersChange={onParametersChange}
      {...props}
    />
  );
  return { onParametersChange, ...view };
}

const start = () => screen.getByLabelText("Start") as HTMLInputElement;
const end = () => screen.getByLabelText("End") as HTMLInputElement;

describe("the draft period step: dates", () => {
  it("has a focusable heading for the wizard to move focus to", () => {
    step();
    const heading = screen.getByRole("heading", { level: 2, name: "Period & spin-up" });
    expect(heading.id).toBe("draft-step-period-heading");
    expect(heading.getAttribute("tabindex")).toBe("-1");
  });

  it("bounds the dates by the snapshot's coverage and states the rule", () => {
    step();
    expect(start().min).toBe("2001-01-01");
    expect(start().max).toBe("2001-12-31");
    expect(end().min).toBe("2001-01-01");
    // The limits are said once, in one line under the two dates.
    expect(screen.getByText("Start on January 1 · Coverage 2001-01-01 → 2001-12-31")).toBeTruthy();
    expect(screen.queryByText(/one file per year/)).toBeNull();
    expect(start().getAttribute("aria-invalid")).toBeNull();
    expect(start().getAttribute("aria-describedby")).toBe(end().getAttribute("aria-describedby"));
  });

  it("passes an edited date on, and nothing else of the parameters", () => {
    const { onParametersChange } = step();
    fireEvent.change(end(), { target: { value: "2001-06-30" } });
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, temporal_range_end: "2001-06-30" });
  });

  it("flags a start the rule forbids and offers the fix", () => {
    const { onParametersChange } = step({
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-15" },
    });
    expect(start().getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById(start().getAttribute("aria-describedby")!.split(" ")[1]);
    expect(error?.textContent).toContain("Start on January 1.");
    fireEvent.click(screen.getByRole("button", { name: "Use 2001-01-01" }));
    expect(onParametersChange).toHaveBeenCalledWith({
      ...PARAMETERS,
      temporal_range_start: "2001-01-01",
      temporal_range_end: "2001-12-31",
    });
  });

  it("shows the server's refusal of a start once, with the fix as a button", () => {
    // No snapshot to check against: only the server could refuse it.
    const message = "This model's runs start on January 1. Start on 2001-01-01 instead.";
    step({
      ctx: NO_SNAPSHOT,
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-15" },
      startRefusal: { message, suggestion: "2001-01-01" },
      serverErrors: { start: message },
    });
    expect(start().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("This model's runs start on January 1.")).toBeTruthy();
    expect(screen.queryAllByText(/Start on 2001-01-01 instead/)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Use 2001-01-01" })).toBeTruthy();
  });

  it("keeps a refusal's text whole when it does not end with the suggestion", () => {
    step({
      ctx: NO_SNAPSHOT,
      startRefusal: { message: "Not a valid start.", suggestion: null },
    });
    expect(screen.getByText("Not a valid start.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  });

  it("offers no fix when no allowed start is inside the coverage", () => {
    const narrow = fakeDataset({
      runStartAlignment: "year",
      simulation: {
        ...dataset.simulation,
        temporalCoverage: { start: "2001-03-01", end: "2001-12-31" },
      },
    });
    step({
      ctx: { dataset: narrow, snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2001-05-01" },
    });
    expect(start().getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  });

  it("says it could not check a model whose rule is unknown, and flags nothing", () => {
    step({
      ctx: { dataset: fakeDataset({ runStartAlignment: null }), snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-01" },
    });
    expect(screen.getByText(/Couldn.t read the model.s date rules just now/)).toBeTruthy();
    expect(start().getAttribute("aria-invalid")).toBeNull();
  });

  it("says nothing about a model with no rule", () => {
    step({
      ctx: { dataset: fakeDataset({ runStartAlignment: "none" }), snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2001-03-01" },
    });
    expect(screen.queryByText(/Couldn.t read the model/)).toBeNull();
    expect(screen.queryByText(/Start on/)).toBeNull();
    expect(start().getAttribute("aria-invalid")).toBeNull();
  });

  it("flags an end the snapshot's multi-year aggregation cannot run with, on the End field", () => {
    // 2000-01-01 .. 2001-12-31, aggregating from 2001: the simulation that failed on Anvil.
    const aggregated = fakeDataset({
      runStartAlignment: "year",
      aggregationStartYear: 2001,
      simulation: {
        ...dataset.simulation,
        temporalCoverage: { start: "2000-01-01", end: "2001-12-31" },
      },
    });
    step({
      ctx: { dataset: aggregated, snapshotState: "found" },
      parameters: { ...PARAMETERS, temporal_range_start: "2000-01-01", temporal_range_end: "2000-12-31" },
    });
    expect(end().getAttribute("aria-invalid")).toBe("true");
    // Red under the field, short; the line under the dates says the limit once.
    const message = document.getElementById(end().getAttribute("aria-describedby")!.split(" ")[1])?.textContent;
    expect(message).toBe("End on 2001-12-31.");
    expect(screen.getByText("Start on January 1 · End on 2001-12-31 · Coverage 2000-01-01 → 2001-12-31")).toBeTruthy();
    expect(screen.queryByText(/allowed:/)).toBeNull();
    expect(start().getAttribute("aria-invalid")).toBeNull();
  });

  it("flags a start after the aggregation's year on the Start field, and clears for valid dates", () => {
    const aggregated = fakeDataset({
      runStartAlignment: "year",
      aggregationStartYear: 2001,
      simulation: {
        ...dataset.simulation,
        temporalCoverage: { start: "2000-01-01", end: "2003-12-31" },
      },
    });
    const ctx: DraftContext = { dataset: aggregated, snapshotState: "found" };
    const { unmount } = step({
      ctx,
      parameters: { ...PARAMETERS, temporal_range_start: "2002-01-01", temporal_range_end: "2003-12-31" },
    });
    expect(start().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Start no later than 2001-12-31.")).toBeTruthy();
    unmount();
    step({
      ctx,
      parameters: { ...PARAMETERS, temporal_range_start: "2001-01-01", temporal_range_end: "2003-12-31" },
    });
    expect(start().getAttribute("aria-invalid")).toBeNull();
    expect(end().getAttribute("aria-invalid")).toBeNull();
  });

  it("says a date that does not exist and an end before the start", () => {
    step({ parameters: { ...PARAMETERS, temporal_range_start: "", temporal_range_end: "2000-01-01" } });
    expect(screen.getByText("Choose a start date that exists.")).toBeTruthy();
    expect(start().getAttribute("aria-invalid")).toBe("true");
    const { unmount } = step({ parameters: { ...PARAMETERS, temporal_range_end: "2000-12-31" } });
    expect(screen.getByText("The end date is before the start date.")).toBeTruthy();
    unmount();
  });

  it("shows what the server said about a date it refused for another reason", () => {
    step({ serverErrors: { start: "Start is not a date.", end: "End is too late." } });
    expect(screen.getByText("Start is not a date.")).toBeTruthy();
    expect(screen.getByText("End is too late.")).toBeTruthy();
    expect(end().getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(end().getAttribute("aria-describedby")!.split(" ")[1])?.textContent).toBe(
      "End is too late."
    );
  });
});


describe("the draft period step: what the draft is based on", () => {
  it("is one small card: map, the snapshot's title, one line of facts, and a link", () => {
    step();
    // The title is the headline, whole in the page, cut to two lines by CSS, and on hover.
    const name = screen.getByText("Fake Snapshot");
    expect(name.getAttribute("title")).toBe("Fake Snapshot");
    expect(name.className).toContain("line-clamp-2");
    expect(screen.getByRole("img", { name: /^Coverage: north 10°/ })).toBeTruthy();
    expect(
      screen.getByText((_, el) => el?.tagName === "P" && /^WBM 23\.9\.0 · 2001 · 0\.5°$/.test(el.textContent ?? ""))
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: /View in repository/ }).getAttribute("href")).toBe("/repository/snap-1");
  });

  it("does not list the model inputs: that is for the Data step", () => {
    step();
    expect(screen.queryByText(/Model inputs?: /)).toBeNull();
    expect(screen.queryByText(/checking/)).toBeNull();
  });

  it("says a snapshot that left the repository is gone, and keeps its title", () => {
    step({ ctx: { dataset: null, snapshotState: "gone" } });
    expect(screen.getByText("Kept title")).toBeTruthy();
    expect(screen.getByText(/no longer in the repository/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /View in repository/ })).toBeNull();
  });

  it("says it could not load a snapshot it could not fetch, and links to it", () => {
    step({ ctx: NO_SNAPSHOT });
    expect(screen.getByText(/couldn't load this model snapshot/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /View in repository/ })).toBeTruthy();
  });
});


describe("the draft period step: without a snapshot", () => {
  it("sets no min or max, and says why", () => {
    step({ ctx: NO_SNAPSHOT });
    expect(start().min).toBe("");
    expect(start().max).toBe("");
    expect(end().max).toBe("");
    expect(screen.getByText(/isn't available, so the dates aren't checked/)).toBeTruthy();
  });
});


describe("the draft period step: the parts, in order", () => {
  it("opens with the basis card, then the run period and the spin-up", () => {
    step({ modelParameters: TREE });
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Run period", "Spin-up"]);
    // The basis card is the step's first thing, and carries the Help button; the step's own title stays for a screen reader.
    const heading = screen.getByRole("heading", { level: 2, name: "Period & spin-up" });
    expect(heading.closest("div")?.className).toContain("sr-only");
    expect(screen.getByText("Fake Snapshot")).toBeTruthy();
  });

  it("has no name, no region, no datasets and no cores: they are on other steps", () => {
    step({ modelParameters: TREE });
    for (const label of ["Name", "Cores"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Region" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Climate forcing" })).toBeNull();
  });
});

describe("the draft period step: the spin-up", () => {
  const loops = () => screen.getByLabelText("Spin-up loops") as HTMLInputElement;

  it("shows the tree's own spin-up fields, with the snapshot's values", () => {
    step({ modelParameters: TREE });
    const section = screen.getByRole("heading", { level: 3, name: "Spin-up" }).closest("section")!;
    expect(within(section).getByLabelText("Spin-up loops")).toBeTruthy();
    expect(loops().value).toBe("0");
    expect((screen.getByLabelText("Spin-up start") as HTMLInputElement).value).toBe("2001-01-01");
    expect(screen.getByLabelText("Spin-up end")).toBeTruthy();
    // Save_Vars is offered because this tree has it.
    expect(screen.getByLabelText("Save spin-up aggregates")).toBeTruthy();
  });

  it("offers Save_Vars only where the tree has it", () => {
    const tree = fakeStepTree();
    const run = tree.groups[0];
    if (run.kind !== "group") throw new Error("run group");
    const spinup = run.children.find((n) => n.kind === "group")!;
    if (spinup.kind !== "group") throw new Error("spin-up group");
    spinup.children = spinup.children.filter((n) => n.kind !== "field" || n.path !== "Spinup.Save_Vars");
    step({ modelParameters: { status: "ready", tree } });
    expect(screen.queryByLabelText("Save spin-up aggregates")).toBeNull();
    expect(loops()).toBeTruthy();
  });

  it("writes the same custom_params keys as the tree does, whole with the rest of the parameters", () => {
    const { onParametersChange } = step({ modelParameters: TREE });
    fireEvent.change(loops(), { target: { value: "2" } });
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } });
    fireEvent.change(screen.getByLabelText("Spin-up start"), { target: { value: "1990-01-01" } });
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Spinup.Start": "1990-01-01" } });
    fireEvent.change(screen.getByLabelText("Spin-up end"), { target: { value: "1995-12-31" } });
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Spinup.End": "1995-12-31" } });
    fireEvent.change(screen.getByLabelText("Save spin-up aggregates"), { target: { value: "1" } });
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Spinup.Save_Vars": "1" } });
  });

  it("drops a key whose value is the snapshot's, and resets one the draft changed", () => {
    const first = step({ modelParameters: TREE, parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } } });
    expect(loops().value).toBe("2");
    fireEvent.click(screen.getByRole("button", { name: "Reset Spin-up loops" }));
    expect(first.onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: null });
    first.unmount();
    const second = step({ modelParameters: TREE, parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } } });
    fireEvent.change(loops(), { target: { value: "0" } });
    expect(second.onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: null });
  });

  it("keeps the other custom parameters when a spin-up key is written", () => {
    const { onParametersChange } = step({
      modelParameters: TREE,
      parameters: { ...PARAMETERS, custom_params: { "wbmParam.alpha": "7" } },
    });
    fireEvent.change(loops(), { target: { value: "3" } });
    expect(onParametersChange).toHaveBeenCalledWith({
      ...PARAMETERS,
      custom_params: { "wbmParam.alpha": "7", "Spinup.Loops": "3" },
    });
  });

  it("shows the backend's message at the field, and is marked for an Edit link to focus", () => {
    step({
      modelParameters: TREE,
      parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "x" } },
      customErrors: { "Spinup.Loops": "Enter a whole number." },
    });
    expect(screen.getByText("Enter a whole number.")).toBeTruthy();
    expect(loops().getAttribute("aria-invalid")).toBe("true");
    expect(loops().closest("[data-draft-field]")?.getAttribute("data-draft-field")).toBe("custom");
  });

  it("is a skeleton while the tree loads, with the dates already there", () => {
    step({ modelParameters: { status: "loading" } });
    expect(screen.getByText("Loading the spin-up settings…")).toBeTruthy();
    expect(start()).toBeTruthy();
  });

  it("says so, with a retry on an error, when the tree could not be read; the dates still work", () => {
    const retry = vi.fn();
    const { onParametersChange } = step({
      modelParameters: { status: "error", message: "Could not load." },
      onRetryModelParameters: retry,
    });
    expect(screen.getByText("Could not load.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    fireEvent.change(end(), { target: { value: "2001-06-30" } });
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, temporal_range_end: "2001-06-30" });
  });

  it("says a snapshot whose init could not be read has no spin-up to show", () => {
    step({ modelParameters: { status: "unavailable" } });
    expect(screen.getByText(/spin-up settings can't be shown right now/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("draws nothing for it when no tree was given, or the tree has no spin-up", () => {
    step();
    expect(screen.queryByRole("heading", { name: "Spin-up" })).toBeNull();
    cleanup();
    step({ modelParameters: { status: "ready", tree: fakeModelParameters() } });
    // The fixture's old shape has the spin-up fields loose in Run: no spin-up group, no section.
    expect(screen.queryByRole("heading", { name: "Spin-up" })).toBeNull();
  });

  it("switches its controls off while a submit is under way", () => {
    step({ disabled: true, modelParameters: TREE });
    expect(loops().matches(":disabled")).toBe(true);
    expect(start().matches(":disabled")).toBe(true);
    expect(end().matches(":disabled")).toBe(true);
  });
});
