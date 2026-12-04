import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { RunStorageUsage } from "@/components/workspace/run-storage-usage";
import type { StorageCheck } from "@/lib/jobs/types";

afterEach(cleanup);

const storage = (over: Partial<StorageCheck> = {}): StorageCheck => ({
  estimated_bytes: null,
  estimated_files: null,
  used_bytes: 312e9,
  used_files: 1100,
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

describe("the runs list header", () => {
  it("shows the usage against the limit with a bar", () => {
    render(<RunStorageUsage storage={storage()} />);
    expect(screen.getByText("312 GB of 1 TB used")).toBeTruthy();
    expect(screen.getByText("(1,100 of 10,000 files)")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("31");
    expect(screen.queryByText(/close to your/)).toBeNull();
  });

  it("says so over 90% of the storage limit", () => {
    render(<RunStorageUsage storage={storage({ used_bytes: 950e9 })} />);
    expect(screen.getByText(/You are close to your limit/)).toBeTruthy();
  });

  it("says so over 90% of the file limit", () => {
    render(<RunStorageUsage storage={storage({ used_files: 9500 })} />);
    expect(screen.getByText(/close to your file limit/)).toBeTruthy();
  });

  it("tells an admin they are not limited, with no bar and no warning", () => {
    render(<RunStorageUsage storage={storage({ exempt: true, used_bytes: 5e12 })} />);
    expect(screen.getByText("5 TB used. Admins are not limited.")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText(/close to your/)).toBeNull();
  });

  it("renders nothing without an answer", () => {
    const { container } = render(<RunStorageUsage storage={null} />);
    expect(container.innerHTML).toBe("");
  });
});
