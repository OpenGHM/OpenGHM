import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PageHeader } from "@/components/workspace/page-header";

vi.mock("@/components/landing/header", () => ({ Header: () => null }));

afterEach(cleanup);

const NAME = "WBM 26.10.0 Open water evaporation check with a very long name (copy)";

describe("PageHeader", () => {
  it("wraps a long title in a full-size band by default", () => {
    render(<PageHeader title={NAME} />);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.className).toContain("text-[clamp(28px,3.4vw,40px)]");
    expect(h1.firstElementChild?.className).not.toContain("truncate");
  });

  it("compact: a smaller title on one line, cut with an ellipsis, with the whole name in its title", () => {
    render(<PageHeader compact title={NAME} />);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.className).toContain("text-[clamp(20px,2.2vw,26px)]");
    const name = screen.getByText(NAME);
    expect(name.className).toContain("truncate");
    expect(name.getAttribute("title")).toBe(NAME);
  });
});
