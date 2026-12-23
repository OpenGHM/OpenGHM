import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/repository/actions", () => ({}));

import { SubmitSummary } from "@/components/workspace/submit-summary";

afterEach(cleanup);

describe("SubmitSummary", () => {
  it("counts and lists the variables written monthly only with the daily ones", () => {
    render(
      <SubmitSummary
        snapshotTitle="A snapshot"
        start="2001-01-01"
        end="2001-12-31"
        variables={["discharge"]}
        monthly={["runoff"]}
        cores={1}
        coresFromSnapshot={false}
        estimatedSeconds={null}
      />
    );
    expect(screen.getByText("Output variables (2)")).toBeTruthy();
    expect(screen.getByText("discharge, runoff (monthly only)")).toBeTruthy();
  });
});
