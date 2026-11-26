import { describe, expect, it } from "vitest";
import { draftSource } from "@/lib/jobs/draft-source";

describe("draftSource", () => {
  it("is the base snapshot, linking to its repository page", () => {
    expect(draftSource({ dataset_id: "ds-1", dataset_title: "Dataset one" })).toEqual({
      kind: "snapshot",
      id: "ds-1",
      title: "Dataset one",
      href: "/repository/ds-1",
    });
  });

  it("encodes the id in the href, as the catalogue does", () => {
    expect(draftSource({ dataset_id: "a b/c", dataset_title: "T" }).href).toBe("/repository/a%20b%2Fc");
  });

  it("is a WBM code version for a code basis, with no page to link to", () => {
    expect(
      draftSource({ basis: { kind: "code", name: "wbm", version: "23.9.0" }, dataset_id: null, dataset_title: "WBM 23.9.0" })
    ).toEqual({ kind: "code", id: "23.9.0", title: "WBM 23.9.0 · New snapshot", href: null });
  });
});
