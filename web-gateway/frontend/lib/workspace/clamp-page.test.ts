import { describe, expect, it } from "vitest";
import { clampedQuery } from "@/lib/workspace/clamp-page";

describe("clampedQuery", () => {
  it("sends a page past the end to the last page, keeping the other filters", () => {
    expect(clampedQuery({ q: "wyoming", page: "9999" }, 9999, { totalPages: 3 })).toEqual({ q: "wyoming", page: "3" });
  });
  it("drops page when there is only one page, or none (nothing found)", () => {
    expect(clampedQuery({ page: "9999" }, 9999, { totalPages: 1 })).toEqual({});
    expect(clampedQuery({ page: "5", q: "zzz" }, 5, { totalPages: 0 })).toEqual({ q: "zzz" });
  });
  it("leaves a page that exists, and an unknown answer, alone", () => {
    expect(clampedQuery({ page: "2" }, 2, { totalPages: 3 })).toBeNull();
    expect(clampedQuery({ page: "2" }, 2, null)).toBeNull();
  });
});
