import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { Slider } from "@/components/ui/slider";

// The slider reads ResizeObserver, which jsdom does not have.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

function Harness({ onCommit }: { onCommit: (v: number[]) => void }) {
  const [v, setV] = useState([10, 90]);
  return (
    <Slider
      min={0}
      max={100}
      step={1}
      value={v}
      thumbLabels={["Low", "High"]}
      onValueChange={setV}
      onValueCommit={onCommit}
      data-testid="slider"
    />
  );
}

describe("Slider", () => {
  it("moves the nearest thumb when the track is clicked", () => {
    const commit = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { value: () => {}, configurable: true });
    Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", { value: () => true, configurable: true });
    Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", { value: () => {}, configurable: true });
    render(<Harness onCommit={commit} />);
    const root = screen.getByTestId("slider");
    root.getBoundingClientRect = () => ({ left: 0, right: 200, width: 200, top: 0, bottom: 40, height: 40, x: 0, y: 0, toJSON: () => ({}) });
    const track = root.querySelector('[data-slot="slider-track"]') as HTMLElement;
    fireEvent.pointerDown(track, { clientX: 150, clientY: 20, pointerId: 1, button: 0 });
    fireEvent.pointerUp(track, { clientX: 150, clientY: 20, pointerId: 1, button: 0 });
    expect(screen.getByRole("slider", { name: "High" }).getAttribute("aria-valuenow")).toBe("75");
    expect(commit).toHaveBeenCalledWith([10, 75]);
  });
});
