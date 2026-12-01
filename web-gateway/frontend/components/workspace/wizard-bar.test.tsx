import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WizardBar } from "@/components/workspace/wizard-bar";

afterEach(cleanup);

const bar = (props: Partial<Parameters<typeof WizardBar>[0]> = {}) =>
  render(
    <WizardBar
      label="Model"
      position="step 4 of 6"
      status={<span>Saved</span>}
      save={<button type="button">Save draft</button>}
      onBack={() => {}}
      onNext={() => {}}
      {...props}
    />
  );

describe("WizardBar", () => {
  it("says which step this is and where saving stands, and has Back, Save and Next", () => {
    bar();
    const region = screen.getByRole("region", { name: "Steps and saving" });
    expect(region.textContent).toContain("Model, step 4 of 6");
    expect(region.textContent).toContain("Saved");
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save draft" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next" })).toBeTruthy();
  });

  it("sticks to the bottom of the window instead of covering the page", () => {
    bar();
    const region = screen.getByRole("region", { name: "Steps and saving" });
    expect(region.className).toContain("sticky");
    expect(region.className).toContain("bottom-0");
    expect(region.className).not.toContain("fixed");
  });

  it("calls Back and Next, and has Back only where a step comes before and Next where one comes after", () => {
    const onBack = vi.fn();
    const onNext = vi.fn();
    const { unmount } = bar({ onBack, onNext });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
    unmount();
    bar({ onBack: undefined });
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    cleanup();
    bar({ onNext: undefined });
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("turns Next off with its reason in view, and Back off while a submit is under way", () => {
    bar({ nextBlock: "Choose the inputs marked above to go on.", disabled: true });
    const next = screen.getByRole("button", { name: "Next" }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    expect(document.getElementById(next.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Choose the inputs marked above to go on."
    );
    expect((screen.getByRole("button", { name: "Back" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
