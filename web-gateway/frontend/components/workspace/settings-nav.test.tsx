import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SettingsNav } from "@/components/workspace/settings-nav";
import { SETTINGS_SECTIONS, stepHref } from "@/lib/workspace/draft-wizard";

afterEach(cleanup);

function nav(props: Partial<React.ComponentProps<typeof SettingsNav>> = {}) {
  const onSelect = vi.fn();
  render(
    <SettingsNav
      active="where"
      badges={{}}
      hrefFor={(step) => stepHref("job-1", step)}
      onSelect={onSelect}
      {...props}
    />
  );
  return { onSelect };
}

describe("SettingsNav", () => {
  it("lists every section, in the page's order, as links to its address", () => {
    nav();
    const list = screen.getByRole("navigation", { name: "Settings sections" });
    const links = within(list).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual(SETTINGS_SECTIONS.map((s) => s.label));
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/workspace/job-1?step=region_period",
      "/workspace/job-1?step=climate",
      "/workspace/job-1?step=when",
      "/workspace/job-1?step=land",
      "/workspace/job-1?step=rivers_groundwater",
      "/workspace/job-1?step=parameters",
      "/workspace/job-1?step=outputs",
      "/workspace/job-1?step=review",
    ]);
  });

  it("marks the section being read, and only that one", () => {
    nav({ active: "processes" });
    const current = screen.getAllByRole("link").filter((a) => a.getAttribute("aria-current") === "location");
    expect(current.map((a) => a.textContent)).toEqual(["Processes"]);
  });

  it("hands a plain click to onSelect with the section's first step, and keeps the browser from following", () => {
    const { onSelect } = nav();
    const link = screen.getByRole("link", { name: "Processes" });
    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);
    expect(onSelect).toHaveBeenCalledWith("rivers_groundwater", "processes");
  });

  it("leaves a click with a modifier to the browser (a new tab)", () => {
    const { onSelect } = nav();
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) {
      expect(fireEvent.click(screen.getByRole("link", { name: "Climate" }), modifier)).toBe(true);
    }
    expect(fireEvent.click(screen.getByRole("link", { name: "Climate" }), { button: 1 })).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("shows a badge beside the sections that have one", () => {
    nav({
      badges: {
        where: { text: "2 left", tone: "attention" },
        processes: { text: "3 on", tone: "info" },
        compute: { text: "1 core", tone: "info" },
      },
    });
    expect(screen.getByRole("link", { name: /Where/ }).textContent).toBe("Where2 left");
    expect(screen.getByRole("link", { name: /Processes/ }).textContent).toBe("Processes3 on");
    expect(screen.getByRole("link", { name: /Compute/ }).textContent).toBe("Compute1 core");
    expect(screen.getByRole("link", { name: "Climate" }).textContent).toBe("Climate");
  });

  it("tells an attention badge from an informative one", () => {
    nav({ badges: { where: { text: "1 left", tone: "attention" }, compute: { text: "1 core", tone: "info" } } });
    expect(screen.getByText("1 left").className).toContain("text-warning");
    expect(screen.getByText("1 core").className).not.toContain("text-warning");
  });

  describe("recentring the active link in a row that scrolls", () => {
    const scrollTo = vi.fn();
    const matchMedia = (reduce: boolean) =>
      vi.fn().mockImplementation((query: string) => ({ matches: reduce && query.includes("prefers-reduced-motion"), media: query }));

    function scrollingRow(reduce: boolean) {
      vi.stubGlobal("matchMedia", matchMedia(reduce));
      Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get: () => 900 });
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 300 });
      HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof HTMLElement.prototype.scrollTo;
      nav({ active: "processes" });
    }

    afterEach(() => {
      scrollTo.mockClear();
      vi.unstubAllGlobals();
      Reflect.deleteProperty(HTMLElement.prototype, "scrollWidth");
      Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    });

    it("glides when motion is allowed", () => {
      scrollingRow(false);
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth" }));
    });

    it("jumps when the person asked for less motion", () => {
      scrollingRow(true);
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "auto" }));
    });
  });
});
