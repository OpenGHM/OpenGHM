import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DraftDataStep } from "@/components/workspace/draft-data-step";
import { DraftModelStep } from "@/components/workspace/draft-model-step";
import { DraftOutputStep } from "@/components/workspace/draft-output-step";
import { DraftPeriodStep } from "@/components/workspace/draft-period-step";
import { DraftReviewStep } from "@/components/workspace/draft-review-step";
import { DraftSection } from "@/components/workspace/draft-section";
import { WizardHelpProvider } from "@/components/workspace/wizard-help-context";
import { WizardHelpButton, WizardHelpPanel } from "@/components/workspace/wizard-help-panel";
import type { JobParameters } from "@/lib/jobs/types";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { fakeDataTree, fakeDataset, fakeDraft, fakeStepTree } from "@/lib/workspace/fixtures";
import { fromJob } from "@/lib/workspace/draft-state";
import type { HelpStep } from "@/lib/workspace/wizard-help";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

afterEach(() => {
  cleanup();
});

/** The heading the panel shows now. */
const shown = () => within(screen.getByRole("complementary", { name: "Help" })).getByRole("heading", { level: 3 }).textContent;

function Sections({ step = "period", facts = {} }: { step?: HelpStep; facts?: { climatologyAvailable?: boolean } }) {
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
    expect(shown()).toBe("Period & spin-up");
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
    expect(shown()).toBe("Review and submit");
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
    expect(shown()).toBe("Review and submit");
  });

  it("ignores a touch, which is a tap that focuses a control", () => {
    render(<Sections />);
    const section = screen.getByRole("heading", { name: "Spin-up" }).closest("section")!;
    fireEvent.pointerEnter(section, { pointerType: "touch" });
    expect(shown()).toBe("Period & spin-up");
  });

  it("starts over when the step changes", () => {
    const { rerender } = render(<Sections />);
    fireEvent.focus(screen.getByLabelText("Loops"));
    rerender(<Sections step="review" />);
    expect(shown()).toBe("Review and submit");
    rerender(<Sections step="period" />);
    expect(shown()).toBe("Period & spin-up");
    rerender(<Sections step="model" />);
    expect(shown()).toBe("Model");
  });

  it("tells the truth about climatology from what the snapshot offers", () => {
    function Output({ available }: { available: boolean }) {
      return (
        <WizardHelpProvider step="output" facts={{ climatologyAvailable: available }}>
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
    expect(screen.queryByRole("heading", { level: 3, name: "Period & spin-up" })).toBeNull();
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
    expect(titles()).toEqual(["Period & spin-up", "Run period", "Spin-up"]);
    rerender(<Sections step="data" />);
    expect(titles()).toEqual(["Data", "Region", "Climate forcing", "Other data and model inputs"]);
    rerender(<Sections step="model" />);
    expect(titles()).toEqual(["Model", "Modules", "Model parameters"]);
    rerender(<Sections step="output" />);
    expect(titles()).toEqual(["Output", "Output variables", "Post-processing", "Aggregation polygons"]);
    rerender(<Sections step="review" />);
    expect(titles()).toEqual(["Review and submit", "Name and description", "Compute"]);
    rerender(<Sections step="start" />);
    expect(screen.queryByRole("navigation", { name: "Help topics" })).toBeNull();
  });

  it("marks the topic shown, and follows hover and focus", () => {
    render(<Sections />);
    expect(current()).toEqual(["Period & spin-up"]);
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
    fireEvent.click(entry("Period & spin-up"));
    expect(shown()).toBe("Period & spin-up");
    expect(current()).toEqual(["Period & spin-up"]);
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
    expect(within(sheet).getByRole("heading", { level: 3, name: "Review and submit" })).toBeTruthy();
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

  function periodStep() {
    return render(
      <WizardHelpProvider step="period" facts={facts}>
        {aside}
        <DraftPeriodStep
          datasetId="snap-1"
          datasetTitle="Kept title"
          ctx={ctx}
          parameters={parameters}
          serverErrors={{}}
          startRefusal={null}
          modelParameters={{ status: "ready", tree: fakeStepTree() }}
          onParametersChange={vi.fn()}
        />
      </WizardHelpProvider>
    );
  }

  function dataStep() {
    return render(
      <WizardHelpProvider step="data" facts={facts}>
        {aside}
        <DraftDataStep
          ctx={ctx}
          parameters={parameters}
          modelInputIds={null}
          serverErrors={{}}
          modelParameters={{ status: "ready", tree: fakeDataTree() }}
          onParametersChange={vi.fn()}
        />
      </WizardHelpProvider>
    );
  }

  function modelStep() {
    return render(
      <WizardHelpProvider step="model" facts={facts}>
        {aside}
        <DraftModelStep
          datasetId="snap-1"
          parameters={parameters}
          serverErrors={{}}
          modelParameters={{ status: "ready", tree: fakeStepTree() }}
          onParametersChange={vi.fn()}
        />
      </WizardHelpProvider>
    );
  }

  function outputStep() {
    return render(
      <WizardHelpProvider step="output" facts={facts}>
        {aside}
        <DraftOutputStep
          ctx={ctx}
          parameters={parameters}
          modelInputIds={null}
          serverErrors={{}}
          modelParameters={{ status: "ready", tree: fakeDataTree() }}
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
        <DraftReviewStep
          datasetId="snap-1"
          datasetTitle="Kept title"
          ctx={ctx}
          local={fromJob(job)}
          recommended={dataset.simulation.recommendedCompute}
          onEditStep={vi.fn()}
          onNameChange={vi.fn()}
          onDescriptionChange={vi.fn()}
          onSlurmChange={vi.fn()}
          submitArea={null}
        />
      </WizardHelpProvider>
    );
  }

  it("each section of Period & spin-up brings up its help", () => {
    periodStep();
    expect(shown()).toBe("Period & spin-up");
    fireEvent.focus(screen.getByLabelText("Start"));
    expect(shown()).toBe("Run period");
    fireEvent.focus(screen.getByLabelText("End"));
    expect(shown()).toBe("Run period");
    fireEvent.focus(screen.getByLabelText("Spin-up loops"));
    expect(shown()).toBe("Spin-up");
  });

  it("each section of Data brings up its help", () => {
    dataStep();
    expect(shown()).toBe("Data");

    fireEvent.focus(screen.getByRole("button", { name: "Change Region" }));
    expect(shown()).toBe("Region");

    fireEvent.focus(screen.getByRole("button", { name: "Change Precipitation" }));
    expect(shown()).toBe("Climate forcing");

    fireEvent.focus(screen.getByRole("button", { name: "Show and change soil" }));
    expect(shown()).toBe("Other data and model inputs");
    fireEvent.focus(screen.getByRole("button", { name: /^Model inputs \(/ }));
    expect(shown()).toBe("Other data and model inputs");
  });

  it("each section of Model brings up its help", () => {
    modelStep();
    expect(shown()).toBe("Model");
    fireEvent.focus(screen.getByRole("switch", { name: "Runoff from Glaciated Areas" }));
    expect(shown()).toBe("Modules");
    fireEvent.focus(screen.getByRole("button", { name: "Edit model parameters" }));
    expect(shown()).toBe("Model parameters");
  });

  it("each section of Output brings up its help", () => {
    outputStep();
    expect(shown()).toBe("Output");

    fireEvent.focus(screen.getByRole("button", { name: "Choose output variables" }));
    expect(shown()).toBe("Output variables");

    fireEvent.focus(screen.getByRole("checkbox", { name: "Run post-processing after the simulation" }));
    expect(shown()).toBe("Post-processing");
    expect(screen.getByText(/Post-processing is not available yet/)).toBeTruthy();

    fireEvent.focus(screen.getByRole("button", { name: "Change Aggregation polygons" }));
    expect(shown()).toBe("Aggregation polygons");
  });

  it("each section of Review brings up its help", () => {
    reviewStep();
    expect(shown()).toBe("Review and submit");
    fireEvent.focus(screen.getByLabelText("Name"));
    expect(shown()).toBe("Name and description");
    fireEvent.focus(screen.getByLabelText("Description", { exact: false }));
    expect(shown()).toBe("Name and description");
    fireEvent.focus(screen.getByLabelText("Cores"));
    expect(shown()).toBe("Compute");
  });
});
