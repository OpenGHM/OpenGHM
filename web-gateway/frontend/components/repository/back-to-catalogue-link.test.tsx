import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { Button } from "@/components/ui/button";
import { rememberCatalogueQuery } from "@/lib/repository/catalogue-return";
import { BackToCatalogueLink } from "./back-to-catalogue-link";

describe("BackToCatalogueLink", () => {
  beforeEach(() => window.sessionStorage.clear());

  it("links to the plain catalogue when nothing is remembered", () => {
    render(<BackToCatalogueLink>Back</BackToCatalogueLink>);
    expect(screen.getByRole("link", { name: "Back" }).getAttribute("href")).toBe("/repository");
  });

  it("links to the remembered filters", () => {
    rememberCatalogueQuery("q=wbm&tag=climate");
    render(<BackToCatalogueLink>Back</BackToCatalogueLink>);
    expect(screen.getByRole("link", { name: "Back" }).getAttribute("href")).toBe("/repository?q=wbm&tag=climate");
  });

  it("works as the child of Button asChild", () => {
    rememberCatalogueQuery("view=list");
    render(
      <Button asChild>
        <BackToCatalogueLink>Back</BackToCatalogueLink>
      </Button>,
    );
    const link = screen.getByRole("link", { name: "Back" });
    expect(link.getAttribute("href")).toBe("/repository?view=list");
    expect(link.className).toContain("inline-flex");
  });
});
