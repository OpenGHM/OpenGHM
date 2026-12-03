import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { BasisNotice, basisTitle, snapshotHref } from "@/components/workspace/draft-basis";
import type { DraftContext } from "@/lib/workspace/draft-state";
import { fakeDataset } from "@/lib/workspace/fixtures";

afterEach(cleanup);

const dataset = fakeDataset();

describe("basisTitle", () => {
  it("is the snapshot's own title when it was found, else the title the draft was made with", () => {
    expect(basisTitle({ dataset, snapshotState: "found" }, "Made with")).toBe(dataset.about.name);
    expect(basisTitle({ dataset: null, snapshotState: "gone" }, "Made with")).toBe("Made with");
  });

  it("is the WBM version for a code basis", () => {
    const ctx: DraftContext = {
      dataset: null,
      snapshotState: "found",
      code: { name: "wbm", version: "23.9.0", title: "WBM 23.9.0", variables: [] },
    };
    expect(basisTitle(ctx, "ignored")).toContain("23.9.0");
  });
});

describe("snapshotHref", () => {
  it("is the repository page", () => {
    expect(snapshotHref("a/b")).toBe("/repository/a%2Fb");
  });
});

describe("BasisNotice", () => {
  it("says nothing about a snapshot that was found", () => {
    const { container } = render(<BasisNotice ctx={{ dataset, snapshotState: "found" }} />);
    expect(container.textContent).toBe("");
  });

  it("says a snapshot that left the repository is gone, so the draft can't be submitted", () => {
    render(<BasisNotice ctx={{ dataset: null, snapshotState: "gone" }} />);
    expect(screen.getByRole("status").textContent).toMatch(/no longer in the repository/);
  });

  it("says it could not load a snapshot it could not fetch, and that the checks that need it are off", () => {
    render(<BasisNotice ctx={{ dataset: null, snapshotState: "unavailable" }} />);
    expect(screen.getByRole("status").textContent).toMatch(/couldn't load this model snapshot/);
  });

  it("says nothing for a draft that starts from a WBM code version", () => {
    const { container } = render(
      <BasisNotice
        ctx={{
          dataset: null,
          snapshotState: "gone",
          code: { name: "wbm", version: "23.9.0", title: "WBM 23.9.0", variables: [] },
        }}
      />
    );
    expect(container.textContent).toBe("");
  });
});
