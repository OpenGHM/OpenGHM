import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ScrollX } from "@/components/ui/scroll-x";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollWidth");
  Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
});

function overflowing(on: boolean) {
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get: () => (on ? 900 : 300) });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 300 });
}

describe("ScrollX", () => {
  it("makes an overflowing scroller with nothing focusable in it a focusable, named region", () => {
    overflowing(true);
    render(
      <ScrollX label="Command">
        <code>a very long command</code>
      </ScrollX>
    );
    const region = screen.getByRole("region", { name: "Command" });
    expect(region.tabIndex).toBe(0);
    expect(region.textContent).toBe("a very long command");
  });

  it("leaves a scroller that fits alone", () => {
    overflowing(false);
    render(
      <ScrollX>
        <code>short</code>
      </ScrollX>
    );
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("leaves a scroller that has a control in it alone, the control is the way in", () => {
    overflowing(true);
    render(
      <ScrollX>
        <a href="/x">a link</a>
      </ScrollX>
    );
    expect(screen.queryByRole("region")).toBeNull();
  });
});
