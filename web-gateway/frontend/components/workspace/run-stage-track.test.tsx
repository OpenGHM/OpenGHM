import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { RunStageTrack, RUN_STAGES } from "@/components/workspace/run-stage-track";

afterEach(cleanup);

describe("the run stage track", () => {
  it("is an ordered list of the five stages", () => {
    render(<RunStageTrack current={2} />);
    const list = screen.getByRole("list", { name: "Run stages" });
    expect(list.tagName).toBe("OL");
    expect(screen.getAllByRole("listitem")).toHaveLength(RUN_STAGES.length);
  });

  it("marks only the current stage with aria-current", () => {
    render(<RunStageTrack current={1} />);
    const current = screen.getAllByRole("listitem").filter((li) => li.getAttribute("aria-current") === "step");
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toBe("Sent to Anvil");
  });

  it("draws a check for each finished stage and a number for each one to come", () => {
    const { container } = render(<RunStageTrack current={2} />);
    expect(container.querySelectorAll("svg")).toHaveLength(2);
    const items = screen.getAllByRole("listitem");
    expect(items[3].textContent).toBe("4Running");
    expect(items[4].textContent).toBe("5Results");
  });

  it("animates the pulse only when motion is welcome", () => {
    const { container } = render(<RunStageTrack current={2} />);
    expect(container.innerHTML).toContain("motion-safe:animate-");
    expect(container.innerHTML).not.toMatch(/(^|\s)animate-/);
  });
});
