import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EssentialsBanner } from "@/components/workspace/essentials-banner";
import { essentials } from "@/lib/workspace/essentials";

afterEach(cleanup);

const need = (path: string) => ({ rule: "required_input", level: "error" as const, message: "Choose.", paths: [path] });

function banner(errors = [need("MT_airT.Primary"), need("rootingDepth")], variables = ["discharge"]) {
  const onContinue = vi.fn();
  const result = essentials({ errors, variables });
  const view = render(<EssentialsBanner {...result} onContinue={onContinue} />);
  return { onContinue, result, ...view };
}

describe("EssentialsBanner", () => {
  it("says how many of the seven are left, and what a run needs them for", () => {
    banner();
    expect(screen.getByRole("heading", { level: 2, name: "2 of 7 essentials left" })).toBeTruthy();
    expect(screen.getByText(/A run needs these before WBM can start\. They are filled in order/)).toBeTruthy();
  });

  it("reads the singular as 1 of 7 essentials left", () => {
    banner([need("rootingDepth")]);
    expect(screen.getByRole("heading", { name: "1 of 7 essentials left" })).toBeTruthy();
  });

  it("has a decorative strip of seven segments, the done ones in the success colour", () => {
    const { container } = banner();
    const strip = container.querySelector('[aria-hidden="true"].flex') as HTMLElement;
    expect(strip.children).toHaveLength(7);
    const done = Array.from(strip.children).map((s) => s.className.includes("bg-success"));
    // filled from the left, one for each essential done, whichever essentials they are
    expect(done).toEqual([true, true, true, true, true, false, false]);
    expect(Array.from(strip.children).filter((s) => s.className.includes("bg-muted"))).toHaveLength(2);
  });

  it("continues to the next essential, named in lower case", () => {
    const { onContinue, result } = banner();
    const button = screen.getByRole("button", { name: "Continue: air temperature" });
    fireEvent.click(button);
    expect(onContinue).toHaveBeenCalledWith(result.next);
    expect(result.next?.rowId).toBe("MT_airT.Primary");
  });

  it("renders nothing when none is left", () => {
    const { container } = banner([], ["discharge"]);
    expect(container.firstChild).toBeNull();
  });
});
