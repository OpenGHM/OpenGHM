import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { sortEntries, TreeBrowserTable } from "./tree-browser-table";
import type { TreeFile, TreeFolder } from "@/lib/repository/types";

const file = (name: string, size: number, lastModified: string): TreeFile => ({
  name,
  path: name,
  size,
  lastModified,
  url: `https://s3.example/${name}`,
  previewable: true,
});
const FILES = [
  file("f10.txt", 300, "2026-01-02T00:00:00Z"),
  file("f2.txt", 100, "2026-03-01T00:00:00Z"),
  file("B.txt", 200, "2026-02-01T00:00:00Z"),
];
const FOLDERS: TreeFolder[] = [
  { name: "zeta", path: "zeta/" },
  { name: "alpha", path: "alpha/" },
];

afterEach(cleanup);

const names = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.querySelector("a, span.inline-flex")?.textContent?.replace(/\s+/g, ""));
const head = (name: string) => screen.getByRole("columnheader", { name });

describe("sortEntries", () => {
  it("leaves the order alone with no key, and sorts names numerically without case", () => {
    expect(sortEntries(FOLDERS, FILES, null, "asc").files.map((f) => f.name)).toEqual(["f10.txt", "f2.txt", "B.txt"]);
    expect(sortEntries(FOLDERS, FILES, "name", "asc").files.map((f) => f.name)).toEqual(["B.txt", "f2.txt", "f10.txt"]);
    expect(sortEntries(FOLDERS, FILES, "name", "desc").folders.map((f) => f.name)).toEqual(["zeta", "alpha"]);
  });

  it("sorts files by size and date, keeping folders in name order", () => {
    expect(sortEntries(FOLDERS, FILES, "size", "asc").files.map((f) => f.size)).toEqual([100, 200, 300]);
    expect(sortEntries(FOLDERS, FILES, "size", "desc").files.map((f) => f.size)).toEqual([300, 200, 100]);
    expect(sortEntries(FOLDERS, FILES, "modified", "asc").files.map((f) => f.name)).toEqual(["f10.txt", "B.txt", "f2.txt"]);
    expect(sortEntries(FOLDERS, FILES, "size", "asc").folders.map((f) => f.name)).toEqual(["alpha", "zeta"]);
  });
});

describe("TreeBrowserTable headers", () => {
  it("sort the table from the keyboard-reachable header buttons and say so in aria-sort", () => {
    render(<TreeBrowserTable pathname="/x" folder="" folders={FOLDERS} files={FILES} />);
    expect(head("Name").getAttribute("aria-sort")).toBe("none");
    expect(names()).toEqual(["zeta/", "alpha/", "f10.txt", "f2.txt", "B.txt"]);

    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(head("Name").getAttribute("aria-sort")).toBe("ascending");
    expect(names()).toEqual(["alpha/", "zeta/", "B.txt", "f2.txt", "f10.txt"]);

    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(head("Name").getAttribute("aria-sort")).toBe("descending");
    expect(names()).toEqual(["zeta/", "alpha/", "f10.txt", "f2.txt", "B.txt"]);

    fireEvent.click(screen.getByRole("button", { name: "Size" }));
    expect(head("Name").getAttribute("aria-sort")).toBe("none");
    expect(head("Size").getAttribute("aria-sort")).toBe("ascending");
    expect(names().slice(2)).toEqual(["f2.txt", "B.txt", "f10.txt"]);
  });
});

describe("TreeBrowserTable sort select (narrow screens)", () => {
  it("offers Size and Modified sorts outside the hidden columns, in step with aria-sort", () => {
    render(<TreeBrowserTable pathname="/x" folder="" folders={[]} files={FILES} />);
    const select = screen.getByLabelText("Sort by") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "size:desc" } });
    expect(names()).toEqual(["f10.txt", "B.txt", "f2.txt"]);
    expect(head("Size").getAttribute("aria-sort")).toBe("descending");
    fireEvent.change(select, { target: { value: "modified:desc" } });
    expect(names()).toEqual(["f2.txt", "B.txt", "f10.txt"]);
    expect(head("Modified").getAttribute("aria-sort")).toBe("descending");
    fireEvent.change(select, { target: { value: "" } });
    expect(names()).toEqual(["f10.txt", "f2.txt", "B.txt"]);
  });
});
