import { describe, expect, it } from "vitest";
import {
  basisOf,
  basisRef,
  basisTitleOf,
  codeBasisTitle,
  isCodeRef,
  parseBasisRef,
  repositoryBase,
} from "@/lib/jobs/basis";

const SNAP = "a".repeat(64);

describe("basisOf", () => {
  it("reads the job's own basis", () => {
    expect(basisOf({ basis: { kind: "code", name: "wbm", version: "23.9.0" }, dataset_id: null })).toEqual({
      kind: "code",
      name: "wbm",
      version: "23.9.0",
    });
  });
  it("gives a snapshot basis on dataset_id to a job that predates basis", () => {
    expect(basisOf({ dataset_id: SNAP })).toEqual({ kind: "snapshot", id: SNAP });
  });
});

describe("basis refs", () => {
  it("a snapshot's ref is its id", () => {
    expect(basisRef({ kind: "snapshot", id: SNAP })).toBe(SNAP);
    expect(parseBasisRef(SNAP)).toEqual({ kind: "snapshot", id: SNAP });
    expect(isCodeRef(SNAP)).toBe(false);
  });
  it("a code basis round-trips, dots in the version included", () => {
    const basis = { kind: "code", name: "wbm", version: "23.9.0" } as const;
    expect(basisRef(basis)).toBe("code:wbm:23.9.0");
    expect(parseBasisRef("code:wbm:23.9.0")).toEqual(basis);
    expect(isCodeRef("code:wbm:23.9.0")).toBe(true);
  });
  it("names the sibling route of each basis", () => {
    expect(repositoryBase(SNAP)).toBe(`/api/v1/repository/datasets/${SNAP}`);
    expect(repositoryBase("code:wbm:23.9.0")).toBe("/api/v1/repository/wbm-code/23.9.0");
  });
});

describe("titles", () => {
  it("a code basis is a new snapshot on a WBM version", () => {
    expect(codeBasisTitle("WBM 23.9.0")).toBe("WBM 23.9.0 · New snapshot");
    expect(
      basisTitleOf({ basis: { kind: "code", name: "wbm", version: "23.9.0" }, dataset_id: null, dataset_title: "WBM 23.9.0" })
    ).toBe("WBM 23.9.0 · New snapshot");
  });
  it("a snapshot basis keeps the snapshot's title", () => {
    expect(basisTitleOf({ dataset_id: SNAP, dataset_title: "Tutorial 2001" })).toBe("Tutorial 2001");
  });
});
