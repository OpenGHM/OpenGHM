import { describe, expect, it } from "vitest";
import { alsoSet, isFilled, stageAdd } from "@/lib/workspace/process-add";
import { requiredChoices } from "@/lib/workspace/process-list";
import { allModules } from "@/lib/workspace/model-parameters";
import {
  CROP_AREA_INIT,
  CROP_TABLE_INIT,
  DAMS_INIT,
  fakeIrrigationTree,
  fakeReservoirsTree,
  fakeRunoffMaskTree,
  fakeSwitchOnTree,
} from "@/lib/workspace/fixtures";

const none = new Set<string>();

describe("adding a process", () => {
  it("asks for the required datasets and files of the process, and not for the optional ones", () => {
    const tree = fakeIrrigationTree();
    const irrigation = allModules(tree.groups)[0];
    expect(requiredChoices(tree, irrigation).map((f) => f.path)).toEqual(["Irrigation.CropAreaFrac", "Irrigation.CropParFile"]);
  });

  it("fills in what has one candidate, and leaves what has several to be chosen", () => {
    const tree = fakeIrrigationTree();
    const irrigation = allModules(tree.groups)[0];
    const stage = stageAdd(tree, irrigation, null, null, none);
    expect(stage.custom).toEqual({ "Irrigation.CropParFile": CROP_TABLE_INIT, landCollapse: "average" });
    expect([...stage.only]).toEqual(["Irrigation.CropParFile"]);
    const [area, table] = requiredChoices(tree, irrigation);
    expect(isFilled(area, stage.custom)).toBe(false);
    expect(isFilled(table, stage.custom)).toBe(true);
  });

  it("does not count a candidate WBM cannot read as one that fits", () => {
    const tree = fakeSwitchOnTree();
    const glaciers = allModules(tree.groups)[0];
    const stage = stageAdd(tree, glaciers, null, null, none);
    // the area has two candidates, one of them refused: the other is the only one
    expect(Object.keys(stage.custom ?? {}).sort()).toEqual(["Glaciers.glArea", "Glaciers.glMelt"]);
    expect(stage.custom?.["Glaciers.glArea"]).toBe("/wbm/data_init/glaciers/area_1km.init");
  });

  it("gives the descriptor of a module that holds one, as the key of the module", () => {
    const tree = fakeReservoirsTree();
    const reservoirs = allModules(tree.groups)[0];
    const stage = stageAdd(tree, reservoirs, null, null, none);
    expect(stage.custom).toEqual({ Reservoirs: DAMS_INIT });
    expect([...stage.only]).toEqual(["Reservoirs"]);
  });

  it("asks for the columns of a table only once the table is there, and for the polygons when there are several", () => {
    const tree = fakeRunoffMaskTree();
    const mask = allModules(tree.groups)[0];
    const paths = (custom: Parameters<typeof requiredChoices>[2]) => requiredChoices(tree, mask, custom).map((f) => f.path);
    expect(paths(null)).toEqual(expect.arrayContaining(["Runoff_mask.maskFile", "Runoff_mask.attFile"]));
    const stage = stageAdd(tree, mask, null, null, none);
    expect(isFilled(requiredChoices(tree, mask)[0], stage.custom)).toBe(false);
  });

  it("keeps what the draft already holds, and starts from it", () => {
    const tree = fakeIrrigationTree();
    const irrigation = allModules(tree.groups)[0];
    const stage = stageAdd(tree, irrigation, { "Irrigation.CropAreaFrac": CROP_AREA_INIT }, null, none);
    expect(stage.custom).toEqual({
      "Irrigation.CropAreaFrac": CROP_AREA_INIT,
      "Irrigation.CropParFile": CROP_TABLE_INIT,
      landCollapse: "average",
    });
    expect(stage.forks).toBeNull();
  });

  it("says what a choice set beside the process's own keys", () => {
    const tree = fakeIrrigationTree();
    const irrigation = allModules(tree.groups)[0];
    const stage = stageAdd(tree, irrigation, null, null, none);
    expect(alsoSet(tree, null, stage.custom, irrigation)).toEqual([{ label: "Land cover aggregation", value: "average" }]);
    expect(alsoSet(tree, { landCollapse: "average" }, stage.custom, irrigation)).toEqual([]);
  });
});
