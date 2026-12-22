import { describe, expect, it } from "vitest";
import { blockRows, descriptorOf } from "@/lib/workspace/block-settings";
import type { ParamField, ParamModule } from "@/lib/workspace/model-parameters";

const field = (path: string, label: string) => ({ kind: "field", key: path.split(".").pop(), path, label }) as unknown as ParamField;

const DAMS = "/wbm/data_init/dams/HydConDams.init";
const OTHER = "/wbm/data_init/dams/other.init";
const reservoirs = {
  kind: "module",
  key: "reservoirs",
  path: "Reservoirs",
  name: "Reservoirs",
  children: [
    field("Reservoirs.File", "Reservoir file"),
    field("Reservoirs.SkipLines", "Header lines to skip"),
    { kind: "group", key: "columns", label: "Reservoir file columns", children: [field("Reservoirs.Lon", "Longitude column"), field("Reservoirs.Purpose", "Purpose column")] },
    field("Reservoirs.search_dist", "Search distance"),
  ],
  candidates: [
    { value: DAMS, name: "HydConDams", kind: "block", current: true, block: { File: "/wbm/data/dams/d.csv", SkipLines: "0", Lon: "Lon", Purpose: "", Author: "UNH" } },
    { value: OTHER, name: "Other dams", kind: "block", current: false, block: { File: "/wbm/data/dams/o.csv", SkipLines: "1" } },
  ],
} as unknown as ParamModule;

describe("the settings a reservoir descriptor holds", () => {
  it("lists what the block sets, in the tree's order and labels, leaving out what it leaves empty or the tree does not name", () => {
    const rows = blockRows(reservoirs, descriptorOf(reservoirs, null)!.block ?? null);
    expect(rows.map((r) => [r.label, r.value])).toEqual([
      ["Reservoir file", "/wbm/data/dams/d.csv"],
      ["Header lines to skip", "0"],
      ["Longitude column", "Lon"],
    ]);
  });

  it("follows the descriptor the draft chose over the one the snapshot reads", () => {
    expect(descriptorOf(reservoirs, { Reservoirs: OTHER })?.name).toBe("Other dams");
    expect(descriptorOf(reservoirs, { Reservoirs: "" })?.name).toBe("HydConDams");
  });

  it("lists the block a module that is on carries, which is offered no other descriptor", () => {
    const on = { ...reservoirs, candidates: null, block: { name: "HydConDams", values: { File: "/wbm/data/dams/d.csv", Lon: "Lon" } } } as ParamModule;
    const found = descriptorOf(on, null);
    expect(found?.name).toBe("HydConDams");
    expect(blockRows(on, found!.block ?? null).map((r) => r.label)).toEqual(["Reservoir file", "Longitude column"]);
    expect(descriptorOf({ ...reservoirs, candidates: null } as ParamModule, null)).toBeNull();
  });

  it("has nothing to list without a block", () => {
    expect(blockRows(reservoirs, null)).toEqual([]);
  });
});
