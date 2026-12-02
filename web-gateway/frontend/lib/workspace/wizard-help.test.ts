import { describe, expect, it } from "vitest";
import { ANVIL_SHARED_MB_PER_CORE } from "@/lib/jobs/compute";
import { RETENTION_DAYS } from "@/lib/workspace/format";
import { HELP_SECTIONS_BY_STEP, helpIndex, helpTopic, type HelpBlock, type HelpTopic } from "@/lib/workspace/wizard-help";

const STEPS = ["region_period", "climate", "land", "rivers_groundwater", "water_use", "outputs", "review"] as const;

const ALL: HelpTopic[] = [
  helpTopic("start"),
  ...STEPS.flatMap((step) => [
    helpTopic(step),
    ...HELP_SECTIONS_BY_STEP[step].map((section) => helpTopic(step, section)),
  ]),
];

const words = (topic: HelpTopic) =>
  topic.blocks.map((b: HelpBlock) => (b.kind === "text" ? b.text : b.items.join(" "))).join(" ");

describe("helpTopic", () => {
  it("has an entry for Reproduce, which shares Review's sections for the name and the compute", () => {
    expect(helpTopic("reproduce").title).toBe("Reproduce this snapshot");
    expect(helpIndex("reproduce").map((i) => i.section)).toEqual([null, "about", "compute"]);
  });

  it("gives each step its overview", () => {
    expect(helpTopic("start").id).toBe("start");
    for (const step of STEPS) {
      expect(helpTopic(step).id).toBe(step);
      expect(helpTopic(step, null).id).toBe(step);
    }
  });

  it("gives each section of each step its own topic, titled as the section is", () => {
    const titles = (step: (typeof STEPS)[number]) =>
      Object.fromEntries(HELP_SECTIONS_BY_STEP[step].map((s) => [s, helpTopic(step, s).title]));
    expect(titles("region_period")).toEqual({ region: "Region", period: "Run period", spinup: "Spin-up" });
    expect(titles("climate")).toEqual({ climate: "Forcing, evaporation and snow" });
    expect(titles("land")).toEqual({ land: "Soil, vegetation and glaciers" });
    expect(titles("rivers_groundwater")).toEqual({ rivers: "Routing, open water and groundwater" });
    expect(titles("water_use")).toEqual({ water_use: "Human water use" });
    expect(titles("outputs")).toEqual({
      variables: "Output variables",
      output: "Post-processing",
      tracking: "Tracking and polygons",
    });
    expect(titles("review")).toEqual({ about: "Name and description", compute: "Compute" });
    const ids = STEPS.flatMap((step) => HELP_SECTIONS_BY_STEP[step].map((s) => helpTopic(step, s).id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const step of STEPS) {
      for (const section of HELP_SECTIONS_BY_STEP[step]) expect(helpTopic(step, section).id).toBe(`${step}.${section}`);
    }
  });

  it("ignores a section on a step that has none", () => {
    expect(helpTopic("start", "period").id).toBe("start");
    // a section of another step is not this step's
    expect(helpTopic("climate", "compute").id).toBe("climate");
    expect(helpTopic("land", "period").id).toBe("land");
    expect(helpTopic("review", "tracking").id).toBe("review");
  });

  it("says the spin-up is one decision, and what a process is", () => {
    expect(words(helpTopic("region_period", "spinup"))).toContain("Loops");
    expect(words(helpTopic("region_period", "spinup"))).toContain("0 means no spin-up");
    for (const step of ["climate", "land", "rivers_groundwater", "water_use"] as const) {
      expect(words(helpTopic(step))).toContain("on or off");
    }
    expect(words(helpTopic("water_use", "water_use"))).toContain("natural-flow");
  });

  it("says post-processing is not available unless the snapshot offers it", () => {
    expect(words(helpTopic("outputs", "output"))).toContain("Post-processing is not available yet");
    expect(words(helpTopic("outputs", "output", { climatologyAvailable: false }))).toContain("not available yet");
    const offered = words(helpTopic("outputs", "output", { climatologyAvailable: true }));
    expect(offered).not.toContain("not available");
    expect(offered).toContain("estimated run time then includes it");
  });

  it("explains the checkbox: output is always written, what post-processing makes depends on the init, and it is never published", () => {
    const output = words(helpTopic("outputs", "output", { climatologyAvailable: true }));
    expect(output).toContain("always writes daily, monthly and yearly output");
    expect(output).toContain("depends on the snapshot's init");
    expect(output).toContain("always means a new simulation");
  });

  it("reads its numbers from where the code keeps them", () => {
    expect(words(helpTopic("review", "compute"))).toContain(`${ANVIL_SHARED_MB_PER_CORE} MB`);
    expect(words(helpTopic("review", "compute"))).toContain("at most 2 weeks");
    expect(words(helpTopic("review", "compute"))).toContain("96 hours");
    expect(words(helpTopic("review"))).toContain(`${RETENTION_DAYS} days`);
  });

  it("is short: a heading and a few paragraphs or bullets", () => {
    for (const topic of ALL) {
      expect(topic.title.length).toBeGreaterThan(0);
      expect(topic.blocks.length).toBeGreaterThanOrEqual(2);
      expect(topic.blocks.length).toBeLessThanOrEqual(4);
      for (const block of topic.blocks) {
        if (block.kind === "list") expect(block.items.length).toBeLessThanOrEqual(4);
      }
    }
  });

  it("uses no internal vocabulary", () => {
    for (const topic of ALL) {
      expect(words(topic)).not.toMatch(/\bADR\b|\.tsx?\b|[A-Z]{3,}_[A-Z_]+|\bparameters\.|\bjob_script\b/);
    }
  });
});

describe("helpIndex", () => {
  it.each([
    ["region_period", "Region and period"],
    ["climate", "Climate"],
    ["land", "Land surface and soil"],
    ["rivers_groundwater", "Rivers, lakes and groundwater"],
    ["water_use", "Water use"],
    ["outputs", "Outputs"],
    ["review", "Review and submit"],
  ] as const)("lists the overview and then each section of %s, with the topics' own titles", (step, title) => {
    const index = helpIndex(step);
    expect(index.map((e) => e.section)).toEqual([null, ...HELP_SECTIONS_BY_STEP[step]]);
    expect(index.map((e) => e.title)).toEqual(index.map((e) => helpTopic(step, e.section).title));
    expect(index[0]).toEqual({ section: null, title });
  });

  it("is empty for Start, which has no sections", () => {
    expect(helpIndex("start")).toEqual([]);
  });
});
