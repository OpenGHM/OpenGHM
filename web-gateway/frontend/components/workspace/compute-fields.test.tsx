import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ComputeSection } from "@/components/workspace/compute-fields";
import type { ComputeEstimate } from "@/lib/jobs/types";

afterEach(cleanup);

const estimate = { cores: 4, memory_bytes: 6.0e9 } as ComputeEstimate;
const recommended = { cores: 8, walltime: "5:00:00" };

function show(cores: number | null, est: ComputeEstimate | null) {
  render(<ComputeSection config={{ cores }} recommended={recommended} estimate={est} onChange={() => {}} />);
}

describe("ComputeSection with an estimate", () => {
  it("says the request is raised for cores under the estimate's, not that they are below the snapshot's 8", () => {
    show(3, estimate);
    expect(screen.getByText(/3 cores would be too few: Anvil is asked for 4\./)).toBeTruthy();
    expect(screen.queryByText(/below the recommended/)).toBeNull();
  });

  it("does not warn for cores at or above the estimate's, though below the snapshot's recommendation", () => {
    show(5, estimate);
    expect(screen.queryByText(/too few|below the recommended/)).toBeNull();
  });

  it("does not call the typed cores recommended: the estimate's cores follow a larger figure, its needed cores do not", () => {
    show(100, { cores: 100, needed_cores: 4, memory_bytes: 6.0e9 } as ComputeEstimate);
    expect(screen.getByRole("button", { name: "4 · recommended" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "100 · recommended" })).toBeNull();
  });

  it("keeps the estimate's cores as the recommended chip whatever is typed", () => {
    show(5, estimate);
    expect(screen.getByRole("button", { name: "4 · recommended" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "8 · recommended" })).toBeNull();
  });
});

describe("ComputeSection without an estimate", () => {
  it("still compares with the snapshot's recommendation", () => {
    show(3, null);
    expect(screen.getByText(/3 cores are below the recommended 8/)).toBeTruthy();
  });
});
