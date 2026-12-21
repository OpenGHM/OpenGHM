import { describe, expect, it } from "vitest";
import { DEFAULT_PAGE_SIZE, adminJobsHref, listHref, parsePageSize, parseSearch, parseSort, parseStatusFilter } from "@/lib/jobs/filters";

describe("the list's URL", () => {
  it("has no query for the first page of the default list", () => {
    expect(listHref(undefined)).toBe("/workspace");
    expect(listHref(undefined, 1, { size: DEFAULT_PAGE_SIZE, sort: "updated" })).toBe("/workspace");
  });

  it("carries the status, the page, the page size and the order, and only what is not the default", () => {
    expect(listHref("FAILED", 3, { size: 25, sort: "created" })).toBe(
      "/workspace?status=FAILED&page=3&size=25&sort=created",
    );
    expect(listHref(undefined, 1, { size: 50 })).toBe("/workspace?size=50");
  });
});

describe("the list's view params", () => {
  it("reads a page size the list offers, else the default", () => {
    expect(parsePageSize("25")).toBe(25);
    expect(parsePageSize("7")).toBe(DEFAULT_PAGE_SIZE);
    expect(parsePageSize(undefined)).toBe(DEFAULT_PAGE_SIZE);
  });

  it("reads a known order, else the default", () => {
    expect(parseSort("created")).toBe("created");
    expect(parseSort("name")).toBe("updated");
    expect(parseSort(undefined)).toBe("updated");
  });
});

describe("the list's status param", () => {
  it("keeps a status the backend accepts, in any case", () => {
    expect(parseStatusFilter("FAILED")).toBe("FAILED");
    expect(parseStatusFilter("draft")).toBe("draft");
    expect(parseStatusFilter("active")).toBe("active");
    expect(parseStatusFilter("RUNNING")).toBe("RUNNING");
  });

  it("drops one it does not, so the list is not blanked by a 422", () => {
    expect(parseStatusFilter("bogus")).toBeUndefined();
    expect(parseStatusFilter("")).toBeUndefined();
    expect(parseStatusFilter("<script>")).toBeUndefined();
    expect(parseStatusFilter(undefined)).toBeUndefined();
  });
});

describe("adminJobsHref", () => {
  it("keeps the filters and leaves page 1 out", () => {
    expect(adminJobsHref(undefined, undefined)).toBe("/admin/jobs");
    expect(adminJobsHref("FAILED", "u1", 7)).toBe("/admin/jobs?status=FAILED&user_id=u1&page=7");
    expect(adminJobsHref("FAILED", undefined, 1)).toBe("/admin/jobs?status=FAILED");
  });
});

describe("the list's search", () => {
  it("is in the address when there is one, and nowhere when there is not", () => {
    expect(listHref("FAILED", 2, { q: "conus" })).toBe("/workspace?status=FAILED&page=2&q=conus");
    expect(listHref(undefined, 1, { q: undefined })).toBe("/workspace");
  });

  it("is trimmed, and empty is none", () => {
    expect(parseSearch("  conus ")).toBe("conus");
    expect(parseSearch("   ")).toBeUndefined();
    expect(parseSearch(undefined)).toBeUndefined();
    expect(parseSearch("x".repeat(500))).toHaveLength(200);
  });
});
