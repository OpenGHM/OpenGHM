import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/components/workspace/run-file-browser", () => ({ RunFiles: () => null }));

import { CompletedResults } from "@/components/workspace/completed-results";

afterEach(cleanup);

const props = { jobId: "j1", workDir: "/anvil/x/sim-1", completedAt: "2026-12-01T00:00:00Z", output: null };

describe("what the run page says about the files' fate", () => {
  it("gives the day the files are deleted, the days left, and the size", () => {
    render(
      <CompletedResults
        {...props}
        files="present"
        retention={{
          files_expire_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          storage_bytes: 312e9,
          storage_files: 1100,
        }}
      />
    );
    expect(screen.getByText(/Files will be deleted on .* \(in 7 days\)\. Download or publish what you want to keep\./)).toBeTruthy();
    expect(screen.getByText("312 GB, 1,100 files")).toBeTruthy();
    expect(screen.queryByText(/copy what you need/)).toBeNull();
  });

  it("says an administrator keeps a held run's files", () => {
    render(<CompletedResults {...props} files="present" retention={{ retention_hold: true }} />);
    expect(screen.getByText("An administrator is keeping these files.")).toBeTruthy();
  });

  it("keeps the older sentence about Anvil's purge for a run with no date", () => {
    render(<CompletedResults {...props} files="present" />);
    expect(screen.getByText(/Anvil deletes/)).toBeTruthy();
  });

  it("says when the gateway deleted the files", () => {
    render(<CompletedResults {...props} files="expired" retention={{ files_expired_at: "2026-11-20T03:00:00Z" }} />);
    expect(screen.getByText("The files were deleted on Nov 20, 2026.")).toBeTruthy();
    expect(screen.queryByText(/Results on Anvil scratch/)).toBeNull();
  });

  it("keeps the purge wording for a purged run", () => {
    render(<CompletedResults {...props} files="purged" />);
    expect(screen.getByText(/scratch purge removed/)).toBeTruthy();
  });
});
