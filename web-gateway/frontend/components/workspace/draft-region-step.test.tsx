import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { JobParameters } from "@/lib/jobs/types";

import { DraftRegionStep } from "@/components/workspace/draft-region-step";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { fakeDataset, fakeParamField } from "@/lib/workspace/fixtures";
import type { ModelParameters, ParamGroup } from "@/lib/workspace/model-parameters";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

afterEach(cleanup);

// 2001-01-01 .. 2001-12-31, one file per year.
const dataset = fakeDataset({ runStartAlignment: "year" });
const FOUND: DraftContext = { dataset, snapshotState: "found" };
const NO_SNAPSHOT: DraftContext = { dataset: null, snapshotState: "unavailable" };

/** The `region_period` group as the backend serves it: the run period's group (its calendar; the dates are drawn
 *  above it) and the spin-up group (loops, start, end, and Save_Vars, which a 23.9.0 snapshot has). */
function regionTree(saveVars = true): ModelParameters {
  const spinup: ParamGroup = {
    kind: "group",
    key: "spinup",
    label: "Spin-up",
    doc: null,
    tier: "basic",
    children: [
      fakeParamField("Spinup.Loops", { key: "loops", label: "Spin-up loops", type: "int", current: "0", default: 0, min: 0 }),
      fakeParamField("Spinup.Start", { key: "start", label: "Spin-up start", type: "date", current: "2001-01-01", show_if: "loops > 0" }),
      fakeParamField("Spinup.End", { key: "end", label: "Spin-up end", type: "date", current: null, show_if: "loops > 0" }),
      ...(saveVars
        ? [
            fakeParamField("Spinup.Save_Vars", {
              key: "save_vars",
              label: "Save spin-up aggregates",
              type: "enum",
              tier: "advanced",
              current: null,
              default: 0,
              options: [
                { value: "0", label: "0" },
                { value: "1", label: "1" },
                { value: "2", label: "2" },
              ],
            }),
          ]
        : []),
    ],
  };
  return {
    code_version: "23.9.0",
    groups: [
      {
        kind: "group",
        key: "region_period",
        label: "Region and period",
        doc: null,
        tier: "basic",
        children: [
          {
            kind: "group",
            key: "period",
            label: "Run period",
            doc: null,
            tier: "basic",
            children: [
              fakeParamField("MT_Code_Name.Calendar", { key: "calendar", label: "Calendar", type: "enum", tier: "advanced", current: "standard" }),
            ],
          },
          spinup,
        ],
      },
    ],
  };
}
const TREE: ModelParametersState = { status: "ready", tree: regionTree() };

const PARAMETERS: JobParameters = {
  temporal_range_start: "2001-01-01",
  temporal_range_end: "2001-12-31",
  spatial_domain: null,
  variables: ["discharge", "runoff", "streamAge"],
  custom_params: null,
};

function step(props: Partial<React.ComponentProps<typeof DraftRegionStep>> = {}) {
  const onParametersChange = vi.fn();
  const view = render(
    <DraftRegionStep
      datasetId="snap-1"
      datasetTitle="Kept title"
      modelInputIds={null}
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

describe("the draft region step: dates", () => {
  it("has a focusable heading for the wizard to move focus to", () => {
    step();
    const heading = screen.getByRole("heading", { level: 2, name: "Region and period" });
    expect(heading.id).toBe("draft-step-region_period-heading");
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


describe("the draft region step: what the draft is based on", () => {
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

  it("does not list the model inputs: that is for Review", () => {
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


describe("the draft region step: without a snapshot", () => {
  it("sets no min or max, and says why", () => {
    step({ ctx: NO_SNAPSHOT });
    expect(start().min).toBe("");
    expect(start().max).toBe("");
    expect(end().max).toBe("");
    expect(screen.getByText(/isn't available, so the dates aren't checked/)).toBeTruthy();
  });
});


describe("the draft region step: the parts, in order", () => {
  it("opens with the basis card, then the run period and the spin-up", () => {
    step({ modelParameters: TREE });
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Run period", "Spin-up"]);
    // the dates are the lead of the tree's period group, so they sit in that card
    const period = screen.getByRole("heading", { level: 3, name: "Run period" }).closest("section")!;
    expect(within(period).getByLabelText("Start")).toBeTruthy();
    // The basis card is the step's first thing, and carries the Help button; the step's own title stays for a screen reader.
    const heading = screen.getByRole("heading", { level: 2, name: "Region and period" });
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

describe("the draft region step: the spin-up", () => {
  const loops = () => screen.getByLabelText("Spin-up loops") as HTMLInputElement;

  it("shows the tree's own spin-up fields, with the snapshot's values", () => {
    step({ modelParameters: TREE });
    const section = screen.getByRole("heading", { level: 3, name: "Spin-up" }).closest("section")!;
    expect(within(section).getByLabelText("Spin-up loops")).toBeTruthy();
    expect(loops().value).toBe("0");
    // the dates apply only while there are loops (the tree's `show_if: loops > 0`): not laid out for none
    expect(screen.queryByLabelText("Spin-up start")).toBeNull();
    expect(screen.queryByLabelText("Spin-up end")).toBeNull();
    // Save_Vars is advanced: it shows with Show advanced, because this tree has it.
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByLabelText("Save spin-up aggregates")).toBeTruthy();
  });

  it("lays out the spin-up dates once the draft has loops, with the snapshot's start", () => {
    step({ modelParameters: TREE, parameters: { ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } } });
    expect((screen.getByLabelText("Spin-up start") as HTMLInputElement).value).toBe("2001-01-01");
    expect(screen.getByLabelText("Spin-up end")).toBeTruthy();
  });

  it("offers Save_Vars only where the tree has it", () => {
    step({ modelParameters: { status: "ready", tree: regionTree(false) } });
    expect(screen.queryByLabelText("Save spin-up aggregates")).toBeNull();
    expect(loops()).toBeTruthy();
  });

  it("writes the same custom_params keys as the tree does, whole with the rest of the parameters", () => {
    const { onParametersChange } = step({ modelParameters: TREE });
    fireEvent.change(loops(), { target: { value: "2" } });
    expect(onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } });
    cleanup();
    const withLoops = { ...PARAMETERS, custom_params: { "Spinup.Loops": "2" } };
    const again = step({ modelParameters: TREE, parameters: withLoops });
    fireEvent.change(screen.getByLabelText("Spin-up start"), { target: { value: "1990-01-01" } });
    expect(again.onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Spinup.Loops": "2", "Spinup.Start": "1990-01-01" } });
    fireEvent.change(screen.getByLabelText("Spin-up end"), { target: { value: "1995-12-31" } });
    expect(again.onParametersChange).toHaveBeenLastCalledWith({ ...PARAMETERS, custom_params: { "Spinup.Loops": "2", "Spinup.End": "1995-12-31" } });
    fireEvent.click(screen.getByRole("switch")); // Show advanced
    fireEvent.change(screen.getByLabelText("Save spin-up aggregates"), { target: { value: "1" } });
    expect(again.onParametersChange).toHaveBeenLastCalledWith({
      ...PARAMETERS,
      custom_params: { "Spinup.Loops": "2", "Spinup.Save_Vars": "1" },
    });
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
    expect(screen.getByText("Loading the parameters…")).toBeTruthy();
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
    expect(screen.getByText(/parameters can't be shown right now/)).toBeTruthy();
    expect(start()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("draws nothing for it when no tree was given, or the tree has no spin-up", () => {
    step();
    expect(screen.queryByRole("heading", { name: "Spin-up" })).toBeNull();
    cleanup();
    step({ modelParameters: { status: "ready", tree: { code_version: "23.9.0", groups: [] } } });
    // A tree with no region_period group: no spin-up section, and the dates still stand alone.
    expect(screen.queryByRole("heading", { name: "Spin-up" })).toBeNull();
    expect(start()).toBeTruthy();
  });

  it("switches its controls off while a submit is under way", () => {
    step({ disabled: true, modelParameters: TREE });
    expect(loops().matches(":disabled")).toBe(true);
    expect(start().matches(":disabled")).toBe(true);
    expect(end().matches(":disabled")).toBe(true);
  });
});

describe("the draft region step: what a submit refuses", () => {
  const subset = { north: 5, south: -5, east: 5, west: -5 };

  it("shows nothing about a spatial subset a draft does not have", () => {
    step({ modelParameters: TREE });
    expect(screen.queryByText(/spatial subset/i)).toBeNull();
    expect(screen.queryByText(/Settings that can't run yet/)).toBeNull();
  });

  it("removes a stored spatial subset", () => {
    const { onParametersChange } = step({ modelParameters: TREE, parameters: { ...PARAMETERS, spatial_domain: subset } });
    expect(screen.getByText(/remove it to submit/)).toBeTruthy();
    expect(screen.getByText("N5 S-5 E5 W-5")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onParametersChange).toHaveBeenCalledWith({ ...PARAMETERS, spatial_domain: null });
  });

  it("comes after the tree's cards, and shows what the server said about the subset", () => {
    step({
      modelParameters: TREE,
      parameters: { ...PARAMETERS, spatial_domain: subset },
      serverErrors: { spatial: "Not supported." },
    });
    const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(titles.at(-1)).toBe("Settings that can't run yet");
    expect(screen.getByText("Not supported.")).toBeTruthy();
  });
});
