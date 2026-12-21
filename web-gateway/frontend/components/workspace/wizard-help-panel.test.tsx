import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DraftOutputStep } from "@/components/workspace/draft-output-step";
import { DraftRegionStep } from "@/components/workspace/draft-region-step";
import { DraftTreeStep } from "@/components/workspace/draft-tree-step";
import { DraftComputeStep } from "@/components/workspace/draft-compute-step";
import { DraftNameSection } from "@/components/workspace/draft-name-section";
import { DraftSection } from "@/components/workspace/draft-section";
import { WizardHelpProvider } from "@/components/workspace/wizard-help-context";
import { WizardHelpButton, WizardHelpPanel } from "@/components/workspace/wizard-help-panel";
import type { JobParameters } from "@/lib/jobs/types";
import type { ModelParameters } from "@/lib/workspace/model-parameters";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { fakeDataTree, fakeDataset, fakeDraft, fakeRunoffMaskTree, fakeStepTree } from "@/lib/workspace/fixtures";
import { fromJob } from "@/lib/workspace/draft-state";
import type { HelpStep } from "@/lib/workspace/wizard-help";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn(), fetchDatasetCoverage: vi.fn(async () => ({ ok: false })) }));

afterEach(() => {
  cleanup();
});

/** The heading the panel shows now. */
const shown = () => within(screen.getByRole("complementary", { name: "Help" })).getByRole("heading", { level: 3 }).textContent;

function Sections({ step = "region_period", facts = {} }: { step?: HelpStep; facts?: { climatologyAvailable?: boolean } }) {
  return (
    <WizardHelpProvider step={step} facts={facts}>
      <aside aria-label="Help">
        <WizardHelpPanel />
      </aside>
      <DraftSection title="Run period" help="period">
        <input aria-label="Start" />
      </DraftSection>
      <DraftSection title="Spin-up" help="spinup">
        <input aria-label="Loops" />
      </DraftSection>
      <DraftSection title="Plain">
        <input aria-label="Elsewhere" />
      </DraftSection>
    </WizardHelpProvider>
  );
}

describe("WizardHelpPanel", () => {
  it("opens on the step's overview, in a polite live region", () => {
    render(<Sections />);
    expect(shown()).toBe("Where and when");
    const live = document.querySelector("[aria-live]");
    expect(live?.getAttribute("aria-live")).toBe("polite");
    expect(live?.contains(within(screen.getByRole("complementary", { name: "Help" })).getByRole("heading", { level: 3 }))).toBe(
      true
    );
  });

  it("shows the Start and Review overviews", () => {
    const { rerender } = render(<Sections step="start" />);
    expect(shown()).toBe("Choosing a model snapshot");
    rerender(<Sections step="review" />);
    expect(shown()).toBe("Compute and run");
  });

  it("switches to a section's help on focus inside it, and keeps it when focus leaves", () => {
    render(<Sections />);
    fireEvent.focus(screen.getByLabelText("Start"));
    expect(shown()).toBe("Run period");
    fireEvent.focus(screen.getByLabelText("Loops"));
    expect(shown()).toBe("Spin-up");
    // A control in a section with no help of its own changes nothing.
    fireEvent.focus(screen.getByLabelText("Elsewhere"));
    expect(shown()).toBe("Spin-up");
    fireEvent.blur(screen.getByLabelText("Loops"));
    expect(shown()).toBe("Spin-up");
  });

  it("never takes focus", () => {
    render(<Sections />);
    const input = screen.getByLabelText("Start");
    act(() => input.focus());
    expect(shown()).toBe("Run period");
    expect(document.activeElement).toBe(input);
  });

  it("shows a hovered section's help, and keeps it after the pointer leaves", () => {
    render(<Sections />);
    const section = screen.getByRole("heading", { name: "Spin-up" }).closest("section")!;
    fireEvent.pointerEnter(section);
    expect(shown()).toBe("Spin-up");
    fireEvent.pointerLeave(section);
    expect(shown()).toBe("Spin-up");
  });

  it("switches to another section when it is hovered", () => {
    render(<Sections />);
    const compute = screen.getByRole("heading", { name: "Spin-up" }).closest("section")!;
    const period = screen.getByRole("heading", { name: "Run period" }).closest("section")!;
    fireEvent.pointerEnter(compute);
    fireEvent.pointerLeave(compute);
    fireEvent.pointerEnter(period);
    expect(shown()).toBe("Run period");
  });

  it("follows whichever of focus and hover came last", () => {
    render(<Sections />);
    const section = screen.getByRole("heading", { name: "Spin-up" }).closest("section")!;
    fireEvent.pointerEnter(section);
    fireEvent.pointerLeave(section);
    fireEvent.focus(screen.getByLabelText("Start"));
    expect(shown()).toBe("Run period");
    fireEvent.pointerEnter(section);
    expect(shown()).toBe("Spin-up");
  });

  it("starts over when the step changes after a hover", () => {
    const { rerender } = render(<Sections />);
    fireEvent.pointerEnter(screen.getByRole("heading", { name: "Spin-up" }).closest("section")!);
    rerender(<Sections step="review" />);
    expect(shown()).toBe("Compute and run");
  });

  it("ignores a touch, which is a tap that focuses a control", () => {
    render(<Sections />);
    const section = screen.getByRole("heading", { name: "Spin-up" }).closest("section")!;
    fireEvent.pointerEnter(section, { pointerType: "touch" });
    expect(shown()).toBe("Where and when");
  });

  it("starts over when the step changes", () => {
    const { rerender } = render(<Sections />);
    fireEvent.focus(screen.getByLabelText("Loops"));
    rerender(<Sections step="review" />);
    expect(shown()).toBe("Compute and run");
    rerender(<Sections step="region_period" />);
    expect(shown()).toBe("Where and when");
    rerender(<Sections step="land" />);
    expect(shown()).toBe("Land surface and soil");
  });

  it("tells the truth about climatology from what the snapshot offers", () => {
    function Output({ available }: { available: boolean }) {
      return (
        <WizardHelpProvider step="outputs" facts={{ climatologyAvailable: available }}>
          <aside aria-label="Help">
            <WizardHelpPanel />
          </aside>
          <DraftSection title="Post-processing" help="output">
            <input aria-label="Daily" />
          </DraftSection>
        </WizardHelpProvider>
      );
    }
    const view = render(<Output available={false} />);
    fireEvent.focus(screen.getByLabelText("Daily"));
    expect(screen.getByText(/Post-processing is not available yet/)).toBeTruthy();
    view.rerender(<Output available />);
    expect(screen.queryByText(/not available yet/)).toBeNull();
    expect(screen.getByText(/estimated run time then includes it/)).toBeTruthy();
  });

  it("draws nothing, and breaks nothing, outside a provider", () => {
    const { container } = render(
      <>
        <WizardHelpPanel />
        <WizardHelpButton />
        <DraftSection title="Run period" help="period">
          <input aria-label="Start" />
        </DraftSection>
      </>
    );
    fireEvent.focus(screen.getByLabelText("Start"));
    expect(screen.queryByRole("heading", { level: 3, name: "Where and when" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Help" })).toBeNull();
    expect(container.querySelector("section")).not.toBeNull();
  });
});

describe("the help topics index", () => {
  const nav = () => screen.getByRole("navigation", { name: "Help topics" });
  const entry = (name: string) => within(nav()).getByRole("button", { name });
  const current = () =>
    within(nav())
      .getAllByRole("button")
      .filter((b) => b.getAttribute("aria-current") === "true")
      .map((b) => b.textContent);

  it("lists the topics of each step, in order, and none on Start", () => {
    const { rerender } = render(<Sections />);
    const titles = () => within(nav()).getAllByRole("button").map((b) => b.textContent);
    expect(titles()).toEqual(["Where and when", "Region", "Run period", "Spin-up"]);
    rerender(<Sections step="climate" />);
    expect(titles()).toEqual(["Climate", "Forcing, evaporation and snow"]);
    rerender(<Sections step="land" />);
    expect(titles()).toEqual(["Land surface and soil", "Soil, vegetation and glaciers"]);
    rerender(<Sections step="rivers_groundwater" />);
    expect(titles()).toEqual(["Processes", "Adding and switching off"]);
    rerender(<Sections step="water_use" />);
    expect(titles()).toEqual(["Water use", "Human water use"]);
    rerender(<Sections step="parameters" />);
    expect(titles()).toEqual(["Model parameters", "Calibration coefficients"]);
    rerender(<Sections step="outputs" />);
    expect(titles()).toEqual(["Outputs", "Output variables", "Post-processing", "Tracking and polygons"]);
    rerender(<Sections step="review" />);
    expect(titles()).toEqual(["Compute and run", "Name and description", "Compute"]);
    rerender(<Sections step="start" />);
    expect(screen.queryByRole("navigation", { name: "Help topics" })).toBeNull();
  });

  it("marks the topic shown, and follows hover and focus", () => {
    render(<Sections />);
    expect(current()).toEqual(["Where and when"]);
    fireEvent.focus(screen.getByLabelText("Start"));
    expect(current()).toEqual(["Run period"]);
    const climate = screen.getByRole("heading", { name: "Spin-up" }).closest("section")!;
    fireEvent.pointerEnter(climate);
    expect(current()).toEqual(["Spin-up"]);
    fireEvent.pointerLeave(climate);
    expect(current()).toEqual(["Spin-up"]);
  });

  it("shows the topic of the entry that is clicked, and keeps it", () => {
    render(<Sections />);
    fireEvent.click(entry("Spin-up"));
    expect(shown()).toBe("Spin-up");
    expect(current()).toEqual(["Spin-up"]);
    expect(entry("Spin-up").getAttribute("aria-current")).toBe("true");
    expect(entry("Run period").hasAttribute("aria-current")).toBe(false);
  });

  it("returns to the overview from its entry", () => {
    render(<Sections />);
    fireEvent.click(entry("Spin-up"));
    fireEvent.click(entry("Where and when"));
    expect(shown()).toBe("Where and when");
    expect(current()).toEqual(["Where and when"]);
  });

  it("has no Back to overview button", () => {
    render(<Sections />);
    fireEvent.click(entry("Spin-up"));
    expect(screen.queryByRole("button", { name: /back to/i })).toBeNull();
  });

  it("is in the sheet too, and shows the topic there", () => {
    render(
      <WizardHelpProvider step="review" facts={{}}>
        <WizardHelpButton />
        <DraftSection title="Compute" help="compute">
          <input aria-label="Cores" />
        </DraftSection>
      </WizardHelpProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    const sheet = screen.getByRole("dialog", { name: "Help" });
    fireEvent.click(within(within(sheet).getByRole("navigation", { name: "Help topics" })).getByRole("button", { name: "Compute" }));
    expect(within(sheet).getByRole("heading", { level: 3, name: "Compute" })).toBeTruthy();
  });
});

describe("WizardHelpButton", () => {
  it("is a Help button that is gone from xl up, and opens the same help in a sheet", () => {
    render(
      <WizardHelpProvider step="review" facts={{}}>
        <WizardHelpButton />
      </WizardHelpProvider>
    );
    const button = screen.getByRole("button", { name: "Help" });
    expect(button.classList.contains("xl:hidden")).toBe(true);
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(button);
    const sheet = screen.getByRole("dialog", { name: "Help" });
    expect(within(sheet).getByRole("heading", { level: 3, name: "Compute and run" })).toBeTruthy();
    expect(sheet.querySelector("[aria-live=polite]")).not.toBeNull();
  });

  it("shows the section the person was in", () => {
    render(
      <WizardHelpProvider step="review" facts={{}}>
        <WizardHelpButton />
        <DraftSection title="Compute" help="compute">
          <input aria-label="Cores" />
        </DraftSection>
      </WizardHelpProvider>
    );
    fireEvent.focus(screen.getByLabelText("Cores"));
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(within(screen.getByRole("dialog")).getByRole("heading", { level: 3, name: "Compute" })).toBeTruthy();
  });
});

describe("the sections of the editing steps", () => {
  const dataset = fakeDataset({
    runStartAlignment: "year",
    climatologyAvailable: false,
    simulation: {
      ...fakeDataset().simulation,
      outputVariables: [{ name: "discharge", fullName: "Discharge", unit: "m3/s" }],
      recommendedCompute: { cores: 16, walltime: "15:00" },
    },
  });
  const ctx: DraftContext = { dataset, snapshotState: "found" };
  const parameters: JobParameters = {
    temporal_range_start: "2001-01-01",
    temporal_range_end: "2001-12-31",
    spatial_domain: null,
    variables: ["discharge"],
    custom_params: null,
  };
  const facts = { climatologyAvailable: false };
  const aside = (
    <aside aria-label="Help">
      <WizardHelpPanel />
    </aside>
  );

  /** The tree with the children of its `step` group inside a group of the real tree's name (`region`, `tracking`),
   *  which is what gives a card its own help. */
  function nested(tree: ModelParameters, step: string, key: string): ModelParameters {
    return {
      ...tree,
      groups: tree.groups.map((g) =>
        g.kind === "group" && g.key === step
          ? { ...g, children: [{ kind: "group" as const, key, label: key, doc: null, tier: "basic" as const, children: g.children }] }
          : g
      ),
    };
  }

  function periodStep(tree = fakeStepTree()) {
    return render(
      <WizardHelpProvider step="region_period" facts={facts}>
        {aside}
        <DraftRegionStep
          datasetId="snap-1"
          ctx={ctx}
          parameters={parameters}
          modelInputIds={null}
          serverErrors={{}}
          startRefusal={null}
          modelParameters={{ status: "ready", tree }}
          onParametersChange={vi.fn()}
        />
      </WizardHelpProvider>
    );
  }

  function treeStep(step: "climate" | "land" | "water_use", tree = fakeDataTree()) {
    return render(
      <WizardHelpProvider step={step} facts={facts}>
        {aside}
        <DraftTreeStep
          step={step}
          ctx={ctx}
          datasetId="snap-1"
          parameters={parameters}
          modelInputIds={null}
          modelParameters={{ status: "ready", tree }}
          onParametersChange={vi.fn()}
        />
      </WizardHelpProvider>
    );
  }

  function outputStep(tree = nested(fakeRunoffMaskTree(), "outputs", "tracking")) {
    return render(
      <WizardHelpProvider step="outputs" facts={facts}>
        {aside}
        <DraftOutputStep
          ctx={ctx}
          datasetId="snap-1"
          parameters={parameters}
          modelInputIds={null}
          serverErrors={{}}
          modelParameters={{ status: "ready", tree }}
          onParametersChange={vi.fn()}
        />
      </WizardHelpProvider>
    );
  }

  function reviewStep() {
    const job = fakeDraft("DRAFT");
    return render(
      <WizardHelpProvider step="review" facts={facts}>
        {aside}
        <DraftNameSection
          name=""
          description=""
          onNameChange={vi.fn()}
          onDescriptionChange={vi.fn()}
        />
        <DraftComputeStep
          ctx={ctx}
          local={fromJob(job)}
          recommended={dataset.simulation.recommendedCompute}
          checks={{ status: "none" }}
          onSlurmChange={vi.fn()}
        />
      </WizardHelpProvider>
    );
  }

  it("each section of Where and when brings up its help", () => {
    periodStep();
    expect(shown()).toBe("Where and when");
    fireEvent.focus(screen.getByRole("button", { name: "Edit Run period" }));
    expect(shown()).toBe("Run period");
    fireEvent.focus(screen.getByRole("button", { name: "Edit Spin-up" }));
    expect(shown()).toBe("Spin-up");
    // and inside the drawers, which are not inside their rows
    fireEvent.click(screen.getByRole("button", { name: "Edit Run period" }));
    fireEvent.focus(screen.getByLabelText(/^End( year)?$/));
    expect(shown()).toBe("Run period");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit Spin-up" }));
    fireEvent.focus(screen.getByLabelText("Spin-up loops"));
    expect(shown()).toBe("Spin-up");
  });

  it("each section of Where and when brings up its own help, the region's included", () => {
    periodStep(nested(fakeDataTree(), "region_period", "region"));
    fireEvent.focus(screen.getByRole("button", { name: /^Change Region/ }));
    expect(shown()).toBe("Region");
  });

  it("Climate brings up its help from its rows", () => {
    treeStep("climate");
    expect(shown()).toBe("Climate");
    fireEvent.focus(screen.getByRole("button", { name: "Change Precipitation" }));
    expect(shown()).toBe("Forcing, evaporation and snow");
  });

  it("Land surface and soil brings up its help", () => {
    treeStep("land");
    expect(shown()).toBe("Land surface and soil");
  });

  it("each section of Output brings up its help", () => {
    outputStep();
    expect(shown()).toBe("Outputs");

    fireEvent.focus(screen.getByRole("button", { name: "Edit Output variables" }));
    expect(shown()).toBe("Output variables");

    fireEvent.focus(screen.getByRole("button", { name: "Details Post-processing" }));
    expect(shown()).toBe("Post-processing");
    expect(screen.getByText(/Post-processing is not available yet/)).toBeTruthy();

    // and inside the drawer, which is not inside its row
    fireEvent.click(screen.getByRole("button", { name: "Edit Output variables" }));
    fireEvent.focus(within(screen.getByRole("dialog")).getAllByRole("checkbox")[0]);
    expect(shown()).toBe("Output variables");
  });

  it("the name and the compute bring up their help", () => {
    reviewStep();
    expect(shown()).toBe("Compute and run");
    fireEvent.focus(screen.getByLabelText("Name"));
    expect(shown()).toBe("Name and description");
    fireEvent.focus(screen.getByLabelText("Description", { exact: false }));
    expect(shown()).toBe("Name and description");
    fireEvent.focus(screen.getByLabelText("Cores"));
    expect(shown()).toBe("Compute");
  });
});
