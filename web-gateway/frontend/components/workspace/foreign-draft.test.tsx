import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/components/workspace/page-header", () => ({
  PageHeader: ({ eyebrow, title }: { eyebrow: string; title: string }) => (
    <header>
      <p>{eyebrow}</p>
      <h1>{title}</h1>
    </header>
  ),
}));
vi.mock("@/components/layout/page-hero", () => ({
  PageBody: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/components/landing/footer", () => ({ Footer: () => <footer>footer</footer> }));

import { ForeignDraft } from "./foreign-draft";

afterEach(cleanup);

describe("ForeignDraft", () => {
  it("says the draft is someone else's and offers no editing control", () => {
    render(<ForeignDraft />);
    expect(screen.getByRole("heading", { level: 2, name: "This snapshot draft belongs to another user" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/Save draft|Delete/)).toBeNull();
  });

  it("links back to the admin simulations list", () => {
    render(<ForeignDraft />);
    expect(screen.getByRole("link", { name: "Back to the admin Simulations list" }).getAttribute("href")).toBe("/admin/jobs");
  });
});
