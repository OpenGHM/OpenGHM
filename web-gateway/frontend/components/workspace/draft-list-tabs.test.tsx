import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DraftSearchInput, DraftSearchProvider } from "@/components/workspace/draft-search";
import { DraftListTabs } from "@/components/workspace/draft-list-tabs";
import { STATUS_TABS, listHref, tabForStatus } from "@/lib/jobs/filters";

const status = { pending: false };
vi.mock("next/link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/link")>()),
  useLinkStatus: () => status,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/workspace",
}));

afterEach(() => {
  cleanup();
  status.pending = false;
});

const STATS = { total: 12, running: 3, completed: 4, failed: 1, draft: 2, cancelled: 2 };

function links() {
  return within(screen.getByRole("navigation", { name: "Filter snapshot drafts" })).getAllByRole("link");
}

describe("the list's tab bar", () => {
  it("is one link per bucket, each with its count", () => {
    render(<DraftListTabs active={tabForStatus(undefined)} stats={STATS} />);
    expect(links().map((a) => a.textContent)).toEqual([
      "All12",
      "Editing2",
      "Active3",
      "Completed4",
      "Failed1",
      "Cancelled2",
    ]);
    expect(links().map((a) => a.getAttribute("href"))).toEqual([
      "/workspace",
      "/workspace?status=DRAFT",
      "/workspace?status=active",
      "/workspace?status=COMPLETED",
      "/workspace?status=FAILED",
      "/workspace?status=CANCELLED",
    ]);
  });

  it("marks the selected tab with aria-current, and only that one", () => {
    render(<DraftListTabs active={tabForStatus("DRAFT")} stats={STATS} />);
    const current = links().filter((a) => a.getAttribute("aria-current") === "page");
    expect(current.map((a) => a.textContent)).toEqual(["Editing2"]);
  });

  it("reads the status the way the backend does, without regard to case", () => {
    expect(tabForStatus("completed")?.label).toBe("Completed");
    expect(tabForStatus("ACTIVE")?.label).toBe("Active");
    expect(tabForStatus(undefined)?.label).toBe("All");
    expect(tabForStatus("nonsense")).toBeUndefined();
  });

  it("selects no tab for a status that matches none", () => {
    render(<DraftListTabs active={tabForStatus("nonsense")} stats={STATS} />);
    expect(links().some((a) => a.hasAttribute("aria-current"))).toBe(false);
  });

  it("drops the counts, rather than showing zeros, when they could not be loaded", () => {
    render(<DraftListTabs active={STATUS_TABS[0]} stats={null} />);
    expect(links().map((a) => a.textContent)).toEqual([
      "All", "Editing", "Active", "Completed", "Failed", "Cancelled",
    ]);
  });

  it("is a row of buttons with a dot, the label and a mono count, the selected one filled navy", () => {
    render(<DraftListTabs active={tabForStatus("DRAFT")} stats={STATS} />);
    const nav = screen.getByRole("navigation", { name: "Filter snapshot drafts" });
    // No track behind them: the buttons sit straight on the toolbar card.
    expect(nav.className).not.toContain("bg-muted");
    const selected = links().find((a) => a.getAttribute("aria-current") === "page")!;
    expect(selected.className).toContain("bg-hero");
    expect(links().filter((a) => a !== selected).every((a) => !a.className.includes("bg-primary"))).toBe(true);
    // A dot in the hue of the status, white on the selected button.
    const dot = (a: HTMLElement) => a.firstElementChild as HTMLElement;
    expect(dot(selected).className).toContain("bg-white");
    expect(dot(links().find((a) => a.textContent === "Failed1")!).className).toContain("bg-status-failed");
    expect(selected.querySelector(".font-mono")?.textContent).toBe("2");
  });

  it("scrolls inside itself on a narrow screen and keeps every target 40 px tall", () => {
    render(<DraftListTabs active={STATUS_TABS[0]} stats={STATS} />);
    const nav = screen.getByRole("navigation", { name: "Filter snapshot drafts" });
    expect(nav.className).toContain("overflow-x-auto");
    expect(nav.className).toContain("max-w-full");
    for (const a of links()) expect(a.className).toContain("min-h-10");
  });
});

describe("the list's pending feedback", () => {
  const spinners = () => document.querySelectorAll('[data-slot="link-pending"]');

  it("shows nothing while no navigation is pending", () => {
    render(<DraftListTabs active={STATUS_TABS[0]} stats={STATS} />);
    expect(spinners()).toHaveLength(0);
  });

  it("puts a delayed spinner inside the tab whose navigation is pending", () => {
    status.pending = true;
    render(<DraftListTabs active={STATUS_TABS[0]} stats={STATS} />);
    // useLinkStatus is mocked to be pending for every link; each tab can show it.
    expect(spinners()).toHaveLength(STATUS_TABS.length);
    for (const a of links()) {
      expect(a.querySelector('[data-slot="link-pending"]')?.className).toContain("reveal-delayed");
      expect(a.className).toContain("relative");
    }
  });
});

describe("the list's URLs", () => {
  it("keeps the status and leaves the first page unnumbered", () => {
    expect(listHref(undefined)).toBe("/workspace");
    expect(listHref("FAILED")).toBe("/workspace?status=FAILED");
    expect(listHref("FAILED", 1)).toBe("/workspace?status=FAILED");
    expect(listHref("FAILED", 3)).toBe("/workspace?status=FAILED&page=3");
    expect(listHref(undefined, 2)).toBe("/workspace?page=2");
  });
});

describe("the tab bar beside the search box", () => {
  it("keeps what the box says in every tab's link, even before the pause has put it in the address", () => {
    render(
      <DraftSearchProvider>
        <DraftSearchInput />
        <DraftListTabs active={tabForStatus(undefined)} stats={STATS} view={{ size: 25 }} />
      </DraftSearchProvider>
    );
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zz" } });
    expect(links().find((a) => a.textContent?.startsWith("Failed"))?.getAttribute("href")).toBe("/workspace?status=FAILED&size=25&q=zz");
  });
});
