import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ServerPagination } from "@/components/shared/server-pagination";

describe("ServerPagination", () => {
  it("links Previous and Next to the neighbouring pages", () => {
    render(<ServerPagination page={2} totalPages={5} basePath="/x" params={{ status: "FAILED" }} />);
    expect(screen.getByRole("link", { name: /Previous/ }).getAttribute("href")).toBe("/x?status=FAILED&page=1");
    expect(screen.getByRole("link", { name: /Next/ }).getAttribute("href")).toBe("/x?status=FAILED&page=3");
  });

  it("past the last page, Previous goes to the last page and there is no Next", () => {
    render(<ServerPagination page={999999} totalPages={6} basePath="/x" />);
    expect(screen.getByRole("link", { name: /Previous/ }).getAttribute("href")).toBe("/x?page=6");
    expect(screen.queryByRole("link", { name: /Next/ })).toBeNull();
  });

  it("is one tab stop for each of Previous and Next: a link, with no button inside it", () => {
    render(<ServerPagination page={2} totalPages={5} basePath="/x" />);
    expect(screen.getByRole("link", { name: /Previous/ }).querySelector("button")).toBeNull();
    expect(screen.getByRole("link", { name: /Next/ }).querySelector("button")).toBeNull();
  });
});
