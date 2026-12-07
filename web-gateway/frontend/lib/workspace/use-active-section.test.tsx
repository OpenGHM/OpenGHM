import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useActiveSection } from "@/lib/workspace/use-active-section";
import { SETTINGS_SECTIONS, sectionElementId } from "@/lib/workspace/draft-wizard";

/** Put each section at a `top` from the window's, in the order of the page, and report it. */
function layout(tops: number[]) {
  SETTINGS_SECTIONS.forEach((section, i) => {
    const el = document.getElementById(sectionElementId(section.id))!;
    el.getBoundingClientRect = () => ({ top: tops[i] }) as DOMRect;
  });
}

const scrollTo = async () => {
  await act(async () => {
    window.dispatchEvent(new Event("scroll"));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
};

beforeEach(() => {
  for (const section of SETTINGS_SECTIONS) {
    const el = document.createElement("section");
    el.id = sectionElementId(section.id);
    document.body.appendChild(el);
  }
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, value: 5000 });
  Object.defineProperty(window, "scrollY", { configurable: true, value: 100 });
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("useActiveSection", () => {
  it("starts at the section it is given and measures nothing before the first scroll", () => {
    layout([-900, -300, -100, 10, 600, 700, 900, 1500]);
    const { result } = renderHook(() => useActiveSection("outputs", true));
    expect(result.current[0]).toBe("outputs");
  });

  it("follows the scroll: the last section whose top has passed the reading line", async () => {
    const { result } = renderHook(() => useActiveSection("where", true));
    layout([-900, -300, -100, 10, 600, 700, 900, 1500]);
    await scrollTo();
    expect(result.current[0]).toBe("land");
    layout([-2000, -1500, -1200, -1000, -300, -200, 100, 900]);
    await scrollTo();
    expect(result.current[0]).toBe("outputs");
  });

  it("is the last section once the page is scrolled to its end, though it never reaches the line", async () => {
    const { result } = renderHook(() => useActiveSection("where", true));
    Object.defineProperty(window, "scrollY", { configurable: true, value: 4200 });
    layout([-3500, -3000, -2500, -2000, -1500, -1000, -700, 400]);
    await scrollTo();
    expect(result.current[0]).toBe("compute");
  });

  it("takes a choice at once and holds it while the scroll that follows runs", async () => {
    const { result } = renderHook(() => useActiveSection("where", true));
    layout([-900, -300, -100, 10, 600, 700, 900, 1500]);
    act(() => result.current[1]("compute"));
    expect(result.current[0]).toBe("compute");
    await scrollTo();
    expect(result.current[0]).toBe("compute");
  });

  it("stops listening when it is not enabled", async () => {
    const { result } = renderHook(() => useActiveSection("where", false));
    layout([-900, -300, -100, 10, 600, 700, 900, 1500]);
    await scrollTo();
    expect(result.current[0]).toBe("where");
  });
});
