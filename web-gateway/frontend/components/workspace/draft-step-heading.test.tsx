import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  SettingsPageProvider,
  DraftStepHeading,
  sectionHeadingId,
  stepHeadingId,
} from "@/components/workspace/draft-step-heading";
import { WizardHelpProvider } from "@/components/workspace/wizard-help-context";

afterEach(cleanup);

describe("DraftStepHeading on the settings page", () => {
  it("titles a step that is a section of its own by the section, as an h2 the page can focus", () => {
    render(
      <SettingsPageProvider value>
        <DraftStepHeading step="region_period">Where and when it runs.</DraftStepHeading>
      </SettingsPageProvider>
    );
    const heading = screen.getByRole("heading", { level: 2, name: "Where and when" });
    expect(heading.id).toBe(stepHeadingId("region_period"));
    expect(heading.tabIndex).toBe(-1);
    expect(screen.getByText("Where and when it runs.")).toBeTruthy();
  });

  it("titles Review as Compute", () => {
    render(
      <SettingsPageProvider value>
        <DraftStepHeading step="review">What Anvil gives the run.</DraftStepHeading>
      </SettingsPageProvider>
    );
    expect(screen.getByRole("heading", { level: 2, name: "Compute" }).id).toBe("draft-step-review-heading");
  });

  it("titles a process group, which shares its section, by its own name, as an h3", () => {
    render(
      <SettingsPageProvider value>
        <DraftStepHeading step="rivers_groundwater">Water in rivers.</DraftStepHeading>
        <DraftStepHeading step="water_use">People.</DraftStepHeading>
      </SettingsPageProvider>
    );
    expect(screen.getByRole("heading", { level: 3, name: "Rivers, lakes and groundwater" }).id).toBe(
      stepHeadingId("rivers_groundwater")
    );
    expect(screen.getByRole("heading", { level: 3, name: "Water use" })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
  });

  it("has no card and no Help button of its own: the band has the one Help button", () => {
    const { container } = render(
      <WizardHelpProvider step="land" facts={{}}>
        <SettingsPageProvider value>
          <DraftStepHeading step="land">Soil.</DraftStepHeading>
        </SettingsPageProvider>
      </WizardHelpProvider>
    );
    expect(screen.queryByRole("button", { name: "Help" })).toBeNull();
    expect(container.querySelector("header")?.className).not.toContain("shadow");
  });

  it("has ids for the headings of the sections the page draws itself", () => {
    expect(sectionHeadingId("processes")).toBe("draft-section-processes-heading");
  });
});

describe("DraftStepHeading elsewhere", () => {
  it("is a card with the step's own name and a Help button", () => {
    render(
      <WizardHelpProvider step="land" facts={{}}>
        <DraftStepHeading step="land">Soil.</DraftStepHeading>
      </WizardHelpProvider>
    );
    expect(screen.getByRole("heading", { level: 2, name: "Land surface and soil" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Help" })).toBeTruthy();
  });
});
