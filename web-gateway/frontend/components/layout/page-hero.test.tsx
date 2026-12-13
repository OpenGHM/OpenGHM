import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/components/landing/header", () => ({ Header: () => <header>site header</header> }));

import { PageHero } from "@/components/layout/page-hero";

afterEach(cleanup);

describe("PageHero", () => {
  it("puts the title, the eyebrow and the rest of the band in a labelled region, so none of it sits outside a landmark", () => {
    render(
      <PageHero eyebrow="Data Repository" title="Find snapshots" subtitle="Sub line">
        <p>Extra</p>
      </PageHero>
    );
    const region = screen.getByRole("region", { name: "Find snapshots" });
    const heading = screen.getByRole("heading", { level: 1, name: "Find snapshots" });
    expect(region.contains(heading)).toBe(true);
    expect(region.textContent).toContain("Data Repository");
    expect(region.textContent).toContain("Sub line");
    expect(region.textContent).toContain("Extra");
  });

  it("names each band by its own title when a page has two", () => {
    render(
      <>
        <PageHero title="One" />
        <PageHero title="Two" />
      </>
    );
    expect(screen.getByRole("region", { name: "One" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Two" })).toBeTruthy();
  });
});
