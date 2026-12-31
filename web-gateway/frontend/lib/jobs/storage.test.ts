import { describe, expect, it } from "vitest";
import {
  bytesToGb,
  cancelledFilesSentence,
  daysUntil,
  describeBytes,
  describeCount,
  describeRunSize,
  filesGone,
  parseLimit,
  retentionSentence,
  storageLine,
  usageLine,
  usagePercent,
} from "@/lib/jobs/storage";
import type { StorageCheck } from "@/lib/jobs/types";

const NOW = new Date("2026-12-05T12:00:00Z");

const storage = (over: Partial<StorageCheck> = {}): StorageCheck => ({
  estimated_bytes: null,
  estimated_files: null,
  used_bytes: 312e9,
  used_files: 40,
  quota_bytes: 1e12,
  quota_files: 10000,
  custom_quota: false,
  runs: 2,
  exceeds: false,
  exempt: false,
  message: null,
  largest_runs: [],
  ...over,
});

describe("describeBytes", () => {
  it("counts in decimal units, as the backend does", () => {
    expect(describeBytes(312e9)).toBe("312 GB");
    expect(describeBytes(1.2e12)).toBe("1.2 TB");
    expect(describeBytes(1e12)).toBe("1 TB");
    expect(describeBytes(45e6)).toBe("45 MB");
    expect(describeBytes(2.5e9)).toBe("2.5 GB");
    expect(describeBytes(900)).toBe("900 B");
  });
});

describe("usagePercent", () => {
  it("is the share of the limit, kept between 0 and 100", () => {
    expect(usagePercent(250e9, 1e12)).toBe(25);
    expect(usagePercent(2e12, 1e12)).toBe(100);
    expect(usagePercent(0, 0)).toBe(0);
    expect(usagePercent(1, 0)).toBe(100);
  });
});

describe("daysUntil", () => {
  it("counts the days of the calendar in UTC, as the date beside it is written, and stops at today", () => {
    expect(daysUntil("2026-12-12T12:00:00Z", NOW)).toBe(7);
    expect(daysUntil("2026-12-06T00:00:00Z", NOW)).toBe(1);
    expect(daysUntil("2026-12-05T18:00:00Z", NOW)).toBe(0);
    expect(daysUntil("2026-12-01T00:00:00Z", NOW)).toBe(0);
    // Jan 14 is 19 days after Dec 26, whatever the hours
    expect(daysUntil("2027-01-14T20:00:00Z", new Date("2026-12-26T03:00:00Z"))).toBe(19);
  });
});

describe("the retention sentence", () => {
  const present = { files: "present" as const, files_expire_at: "2026-12-12T12:00:00Z", files_expired_at: null, retention_hold: false };

  it("says the date, the days left and what to do", () => {
    expect(retentionSentence(present, NOW)).toBe(
      "Files will be deleted on Dec 12, 2026 (in 7 days). Download or publish what you want to keep."
    );
  });

  it("says 1 day, and today", () => {
    expect(retentionSentence({ ...present, files_expire_at: "2026-12-06T09:00:00Z" }, NOW)).toContain("(in 1 day)");
    expect(retentionSentence({ ...present, files_expire_at: "2026-12-05T09:00:00Z" }, NOW)).toContain("(today)");
  });

  it("says an administrator keeps a held run's files", () => {
    expect(retentionSentence({ ...present, retention_hold: true }, NOW)).toBe("An administrator is keeping these files.");
  });

  it("says when the files were deleted, and nothing when there is no date", () => {
    expect(retentionSentence({ ...present, files: "expired", files_expire_at: null, files_expired_at: "2026-11-20T03:00:00Z" })).toBe(
      "The files were deleted on Nov 20, 2026."
    );
    expect(retentionSentence({ ...present, files_expire_at: null })).toBeNull();
    expect(retentionSentence({ ...present, files: "purged" })).toBeNull();
  });
});

describe("the small helpers", () => {
  it("treats purged and expired as gone", () => {
    expect(filesGone("purged")).toBe(true);
    expect(filesGone("expired")).toBe(true);
    expect(filesGone("present")).toBe(false);
    expect(filesGone(null)).toBe(false);
  });

  it("describes a run's size", () => {
    expect(describeRunSize(312e9, 1100)).toBe("312 GB, 1,100 files");
    expect(describeRunSize(1e6, 1)).toBe("1 MB, 1 file");
    expect(describeRunSize(null, 3)).toBeNull();
  });

  it("describes the estimate against the usage, and tells an admin it is for information", () => {
    expect(storageLine(storage({ estimated_bytes: 600e9 }))).toBe(
      "This run is estimated to use about 600 GB of run storage. You have used 312 GB of 1 TB."
    );
    expect(storageLine(storage({ estimated_bytes: 600e9, exempt: true }))).toContain("Admins are not limited");
    expect(storageLine(storage())).toBeNull();
    expect(storageLine(null)).toBeNull();
  });

  it("words the list header", () => {
    expect(usageLine(storage())).toBe("312 GB of 1 TB used");
    expect(usageLine(storage({ exempt: true }))).toBe("312 GB used. Admins are not limited.");
  });
});

describe("a limit typed in gigabytes", () => {
  it("is decimal bytes, null when empty and undefined when not a number", () => {
    expect(parseLimit("1000", "gb")).toBe(1e12);
    expect(parseLimit("1.5", "gb")).toBe(1.5e9);
    expect(parseLimit("  ", "gb")).toBeNull();
    expect(parseLimit("abc", "gb")).toBeUndefined();
    expect(parseLimit("-3", "gb")).toBeUndefined();
    expect(parseLimit("20000", "files")).toBe(20000);
    expect(parseLimit("1.5", "files")).toBeUndefined();
    expect(bytesToGb(1.5e12)).toBe("1500");
    expect(bytesToGb(2.5e9)).toBe("2.5");
  });
});

describe("corner cases: sizes at a unit's edge", () => {
  it("rolls a size that rounds up to the next unit over, and survives huge and odd values", () => {
    expect(describeBytes(999_600)).toBe("1 MB");
    expect(describeBytes(999_600_000)).toBe("1 GB");
    expect(describeBytes(999_600_000_000)).toBe("1 TB");
    expect(describeBytes(999_499_999)).toBe("999 MB");
    expect(describeBytes(99_960_000_000)).toBe("100 GB");
    expect(describeBytes(5e15)).toBe("5000 TB");
    expect(describeBytes(0)).toBe("0 B");
    expect(describeBytes(-5)).toBe("0 B");
    expect(describeBytes(Number.NaN)).toBe("0 B");
    expect(describeCount(12_345_678_901)).toBe("12,345,678,901");
  });
});

describe("cancelledFilesSentence", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  const base = { files: "present" as const, files_expire_at: null, retention_hold: false };

  it("says nothing once the files are gone", () => {
    expect(cancelledFilesSentence({ ...base, files: "purged" }, now)).toBeNull();
    expect(cancelledFilesSentence({ ...base, files: "expired" }, now)).toBeNull();
  });

  it("names a hold", () => {
    expect(cancelledFilesSentence({ ...base, retention_hold: true }, now)).toMatch(/administrator is keeping/);
  });

  it("gives a deletion date still ahead", () => {
    const s = cancelledFilesSentence({ ...base, files_expire_at: "2026-12-20T12:00:00Z" }, now);
    expect(s).toMatch(/will be deleted on .* \(in 5 days\)/);
  });

  it("says today for a deletion later today", () => {
    expect(cancelledFilesSentence({ ...base, files_expire_at: "2026-12-15T20:00:00Z" }, now)).toMatch(/will be deleted on Dec 15, 2026 \(today\)/);
  });

  it("does not promise the files of a run past its deletion date", () => {
    const s = cancelledFilesSentence({ ...base, files_expire_at: "2026-10-01T12:00:00Z" }, now);
    expect(s).toMatch(/were due to be deleted on .*may already be gone/);
    expect(s).not.toMatch(/30-day/);
  });
});
