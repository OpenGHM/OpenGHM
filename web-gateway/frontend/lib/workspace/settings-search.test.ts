import { describe, expect, it } from "vitest";
import { buildSearchIndex, resolveTarget, searchSettings, MAX_RESULTS, type SearchEntry } from "@/lib/workspace/settings-search";
import { fakeIrrigationTree, fakeModelParameters, fakeParamField, fakeSwitchOnTree } from "@/lib/workspace/fixtures";
import { SETTINGS_SECTIONS } from "@/lib/workspace/draft-wizard";
import { allFields } from "@/lib/workspace/model-parameters";

const labels = (entries: readonly SearchEntry[]) => entries.map((e) => e.label);
const find = (index: readonly SearchEntry[], id: string) => index.find((e) => e.id === id);

const STATE = {
  processOn: () => false,
  applies: () => false,
  processRowId: (p: string) => `process:${p}`,
  addProcessId: "add-process",
  allParametersId: "all-parameters",
  coefficientRowId: (p: string) => `parameter:${p}`,
};

describe("the search index", () => {
  it("lists every section, so a section can be named", () => {
    const index = buildSearchIndex(null);
    expect(index.filter((e) => e.kind === "section").map((e) => e.label)).toEqual(SETTINGS_SECTIONS.map((s) => s.label));
  });

  it("lists the page's own rows without a tree: the run period, the output variables and post-processing", () => {
    const index = buildSearchIndex(null);
    expect(labels(index)).toEqual(expect.arrayContaining(["Run period", "Output variables", "Post-processing"]));
    expect(find(index, "row:period")?.keys).toEqual(["MT_Code_Name.Run_Start", "MT_Code_Name.Run_End"]);
    expect(find(index, "row:variables")?.section).toBe("outputs");
  });

  it("makes a row of a tree field the tree has, with its key, and leaves out one it has not", () => {
    const index = buildSearchIndex(fakeModelParameters());
    expect(find(index, "row:wbmParam.Infiltration")?.target).toEqual({
      kind: "row",
      rowId: "wbmParam.Infiltration",
    });
    expect(find(index, "row:Network")).toBeUndefined();
  });

  it("marks the row of an advanced parameter, which the page draws only once Show advanced is on, so a pick turns it on", () => {
    const tree = structuredClone(fakeModelParameters());
    allFields(tree.groups).find((f) => f.path === "wbmParam.Infiltration")!.tier = "advanced";
    const index = buildSearchIndex(tree);
    const entry = find(index, "row:wbmParam.Infiltration")!;
    expect(entry.target).toEqual({ kind: "row", rowId: "wbmParam.Infiltration", advanced: true });
    expect(resolveTarget(entry, STATE)).toEqual({ kind: "row", rowId: "wbmParam.Infiltration", open: false, advanced: true });
    // a row of a basic parameter is as it was, and so is the run period's, which is the page's own
    expect(find(index, "row:spinup")?.target).toEqual({ kind: "row", rowId: "spinup" });
    expect(find(buildSearchIndex(tree), "row:period")?.target).toEqual({ kind: "row", rowId: "period" });
  });

  it("leaves a key a row stands for to the row, and lists the other keys of a section as keys of its More settings", () => {
    const index = buildSearchIndex(fakeModelParameters());
    const entry = find(index, "field:Spinup.Loops");
    // the spin-up row stands for it: a key of a row is found by the row, not twice
    expect(entry).toBeUndefined();
    expect(find(index, "row:spinup")?.keys).toContain("Spinup.Loops");
    const other = index.find((e) => e.target.kind === "more");
    expect(other).toBeDefined();
    expect(other?.section).not.toBe("processes");
  });

  it("puts a module in Processes, and the settings of a process under it", () => {
    const index = buildSearchIndex(fakeIrrigationTree());
    const process = index.find((e) => e.kind === "process");
    expect(process?.section).toBe("processes");
    expect(process?.target).toEqual({
      kind: "process",
      path: process?.keys[0],
    });
    expect(index.some((e) => e.target.kind === "process-setting")).toBe(true);
  });

  it("finds the routing method as a row of Where and when", () => {
    const tree = fakeModelParameters();
    tree.groups.push({
      kind: "group",
      key: "rivers_groundwater",
      label: "Rivers, lakes and groundwater",
      doc: null,
      tier: "basic",
      children: [
        {
          kind: "group",
          key: "routing",
          label: "River routing",
          doc: null,
          tier: "basic",
          children: [
            fakeParamField("Routing.method", {
              key: "method",
              label: "Routing method",
              type: "enum",
            }),
          ],
        },
      ],
    });
    const entry = find(buildSearchIndex(tree), "field:Routing.method");
    expect(entry?.section).toBe("where");
    expect(entry?.target).toEqual({ kind: "row", rowId: "Routing.method" });
    expect(searchSettings(buildSearchIndex(tree), "river routing").groups.flatMap((g) => g.entries.map((e) => e.id))).toContain(
      "field:Routing.method"
    );
  });

  it("puts a calibration coefficient in Model parameters", () => {
    const index = buildSearchIndex(fakeModelParameters());
    const alpha = find(index, "field:wbmParam.alpha");
    expect(alpha?.kind).toBe("coefficient");
    expect(alpha?.section).toBe("parameters");
  });
});

describe("searching", () => {
  const index = buildSearchIndex(fakeModelParameters());

  it("finds nothing for an empty query", () => {
    expect(searchSettings(index, "   ")).toEqual({
      groups: [],
      shown: 0,
      more: 0,
    });
  });

  it("finds by label, in any case", () => {
    const { groups } = searchSettings(index, "SOIL MOISTURE");
    expect(groups.flatMap((g) => labels(g.entries))).toContain("Soil moisture drying coefficient");
  });

  it("finds by init key, whole or by its last name", () => {
    expect(searchSettings(index, "wbmParam.alpha").groups[0]?.entries[0]?.keys).toEqual(["wbmParam.alpha"]);
    expect(searchSettings(index, "alpha").groups.flatMap((g) => g.entries.map((e) => e.keys[0]))).toContain("wbmParam.alpha");
  });

  it("needs every word, in any order", () => {
    expect(searchSettings(index, "drying soil").shown).toBeGreaterThan(0);
    expect(searchSettings(index, "drying zzzz").shown).toBe(0);
  });

  it("groups by section in the page's order when their best matches are alike, naming each", () => {
    const { groups } = searchSettings(index, "a");
    const order = SETTINGS_SECTIONS.map((s) => s.id as string);
    const seen = groups.map((g) => order.indexOf(g.section));
    expect(new Set(seen).size).toBe(seen.length);
    // every search entry here is one kind of match in one section, so the order of the sections is the page's
    const alike = searchSettings(index.filter((e) => e.label.toLowerCase().startsWith("a")), "a").groups;
    const alikeSeen = alike.map((g) => order.indexOf(g.section));
    expect(alikeSeen).toEqual([...alikeSeen].sort((a, b) => a - b));
    for (const g of groups) expect(g.label).toBe(SETTINGS_SECTIONS.find((s) => s.id === g.section)?.label);
  });

  it("puts a label that starts with the query before one that only holds it", () => {
    const entries: SearchEntry[] = ["Field capacity", "Soil capacity field"].map((label, n) => ({
      id: `x${n}`,
      label,
      keys: [],
      kind: "setting",
      section: "land",
      anchor: "land",
      target: { kind: "section" },
      haystack: label.toLowerCase(),
    }));
    const { groups } = searchSettings([...entries].reverse(), "field");
    expect(labels(groups[0]!.entries)).toEqual(["Field capacity", "Soil capacity field"]);
  });

  it("lists at most MAX_RESULTS and says how many more match", () => {
    const many: SearchEntry[] = Array.from({ length: MAX_RESULTS + 5 }, (_, n) => ({
      id: `m${n}`,
      label: `Setting ${n}`,
      keys: [],
      kind: "setting",
      section: "land",
      anchor: "land",
      target: { kind: "section" },
      haystack: `setting ${n}`,
    }));
    const out = searchSettings(many, "setting");
    expect(out.shown).toBe(MAX_RESULTS);
    expect(out.more).toBe(5);
  });
});

describe("what a pick does", () => {
  const tree = fakeSwitchOnTree();
  const index = buildSearchIndex(tree);
  const mod = index.find((e) => e.kind === "process")!;

  it("goes to the row of a row", () => {
    const row = buildSearchIndex(null).find((e) => e.id === "row:variables")!;
    expect(resolveTarget(row, STATE)).toEqual({
      kind: "row",
      rowId: "variables",
      open: false,
    });
  });

  it("goes to a process that is on and, when it is off, to the Add a process drawer", () => {
    expect(resolveTarget(mod, { ...STATE, processOn: () => true })).toEqual({
      kind: "row",
      rowId: `process:${mod.keys[0]}`,
      open: false,
    });
    expect(resolveTarget(mod, STATE)).toEqual({
      kind: "row",
      rowId: "add-process",
      open: true,
    });
  });

  it("opens the Edit drawer of the process that holds a setting while it is on", () => {
    const setting = index.find((e) => e.target.kind === "process-setting")!;
    const target = setting.target as { module: string };
    expect(resolveTarget(setting, { ...STATE, processOn: () => true })).toEqual({
      kind: "row",
      rowId: `process:${target.module}`,
      open: true,
    });
    expect(resolveTarget(setting, STATE)).toEqual({
      kind: "row",
      rowId: "add-process",
      open: true,
    });
  });

  it("goes to a coefficient's row while it applies, else to All parameters", () => {
    const coefficient = buildSearchIndex(fakeModelParameters()).find((e) => e.id === "field:wbmParam.alpha")!;
    expect(resolveTarget(coefficient, { ...STATE, applies: () => true })).toEqual({
      kind: "row",
      rowId: "parameter:wbmParam.alpha",
      open: true,
    });
    expect(resolveTarget(coefficient, STATE)).toEqual({
      kind: "row",
      rowId: "all-parameters",
      open: true,
    });
  });

  it("asks the page to reveal a key of a closed part, and the section for a section", () => {
    const more = buildSearchIndex(fakeModelParameters()).find((e) => e.target.kind === "more")!;
    expect(resolveTarget(more, STATE).kind).toBe("reveal");
    const section = buildSearchIndex(null).find((e) => e.kind === "section")!;
    expect(resolveTarget(section, STATE)).toEqual({ kind: "section" });
  });

  it("lists the section of a name match before an earlier section that only mentions the words", () => {
    const entry = (id: string, label: string, section: SearchEntry["section"], haystack: string): SearchEntry => ({
      id, label, keys: [id], kind: "setting", section, anchor: SETTINGS_SECTIONS[0].anchor, target: { kind: "more", path: id, advanced: false }, haystack,
    });
    const index = [
      entry("LandCover", "Land cover aggregation", SETTINGS_SECTIONS[0].id, "land cover aggregation read together with irrigation"),
      entry("Irrigation", "Irrigated Crops", "processes", "irrigated crops irrigation"),
    ];
    const { groups } = searchSettings(index, "irrig");
    expect(groups.map((g) => g.entries[0].label)).toEqual(["Irrigated Crops", "Land cover aggregation"]);
  });

  it("lists a process before a setting of it when both start with the query (alphabetical order would not)", () => {
    const entry = (id: string, label: string, kind: SearchEntry["kind"]): SearchEntry => ({
      id, label, keys: [id], kind, section: "processes", anchor: "rivers_groundwater", target: { kind: "section" }, haystack: label.toLowerCase(),
    });
    const index = [entry("g", "Irrigated area growth rate", "setting"), entry("c", "Irrigated Crops", "process"), entry("y", "Irrigated area reference year", "setting")];
    expect(labels(searchSettings(index, "irrig").groups[0]!.entries)).toEqual([
      "Irrigated Crops",
      "Irrigated area growth rate",
      "Irrigated area reference year",
    ]);
  });

  it("finds the Compute section by what is in it: cores, memory, the time limit, the input cache", () => {
    const index = buildSearchIndex(null);
    for (const query of ["cores", "memory", "walltime", "time limit", "cache"]) {
      const { groups } = searchSettings(index, query);
      expect(groups.map((g) => g.section), query).toContain("compute");
    }
    const hit = searchSettings(index, "cores").groups.find((g) => g.section === "compute")!.entries[0]!;
    expect(resolveTarget(hit, STATE)).toEqual({ kind: "section" });
  });
});
