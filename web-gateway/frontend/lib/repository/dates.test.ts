import { describe, expect, it } from "vitest";
import { formatUtcLongDate } from "./dates";

describe("formatUtcLongDate", () => {
  it("names the UTC day whatever the zone of the host", () => {
    expect(formatUtcLongDate("2026-12-12T16:30:00Z")).toBe("December 12, 2026");
    expect(formatUtcLongDate("2026-12-12T23:59:59Z")).toBe("December 12, 2026");
    expect(formatUtcLongDate("2026-12-12")).toBe("December 12, 2026");
  });
  it("returns a value that is not a date as it is", () => {
    expect(formatUtcLongDate("soon")).toBe("soon");
  });
});
