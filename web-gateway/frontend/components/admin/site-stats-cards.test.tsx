import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SiteStatsCards, submittedRuns } from "./site-stats-cards";

const stats = { total: 12, running: 4, completed: 3, failed: 1, draft: 2, cancelled: 2 };

describe("SiteStatsCards", () => {
  it("counts submitted runs, not drafts, as total simulations", () => {
    expect(submittedRuns(stats)).toBe(10);
    render(<SiteStatsCards stats={stats} userCount={5} />);
    const label = screen.getByText("Total simulations");
    expect(label.nextElementSibling?.textContent).toBe("10");
  });

  it("shows no figure when the stats could not be loaded", () => {
    expect(submittedRuns(null)).toBeNull();
  });
});
