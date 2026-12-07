/**
 * The words of the draft wizard's help panel, all in one place so they can be
 * reviewed together. No React here.
 *
 * Every statement is about what this gateway does, and the numbers that have a
 * source in code are read from it (the memory per core, the longest job, the
 * longest simulation, the days Anvil keeps unused files), so the text cannot drift from them. Write
 * for a hydrologist: plain words, no names of files, settings or decisions.
 *
 * A topic is the help for one step (its overview) or, on every step after Start, for one
 * section of it. `helpTopic` picks it and `helpIndex` lists a step's topics;
 * the panel only draws them.
 */
import { ANVIL_SHARED_MB_PER_CORE } from "@/lib/jobs/compute";
import { MAX_RUN_SECONDS, MAX_WALLTIME_SECONDS } from "@/lib/jobs/types";
import { SETTINGS_SECTIONS, type DraftStep, type SectionId } from "@/lib/workspace/draft-wizard";
import { RETENTION_DAYS } from "@/lib/workspace/format";

/** The screens the panel helps with: the Start screen, then the steps of the settings page (each one a
 *  group of the tree; Review is the Compute section and the Run panel), and the Model parameters section, which is
 *  no group of the tree (ADR 0055). The Processes section is the help of `rivers_groundwater`. */
export type HelpStep = "start" | DraftStep | "parameters";

/** The parts of the steps that have help of their own, in the order the panel lists them. */
export const HELP_SECTIONS_BY_STEP = {
  region_period: ["region", "period", "spinup"],
  climate: ["climate"],
  land: ["land"],
  rivers_groundwater: ["rivers"],
  water_use: ["water_use"],
  parameters: ["coefficients"],
  outputs: ["variables", "output", "tracking"],
  review: ["about", "compute"],
} as const;
export type HelpSection = (typeof HELP_SECTIONS_BY_STEP)[keyof typeof HELP_SECTIONS_BY_STEP][number];

export type HelpBlock =
  | { kind: "text"; text: string }
  | { kind: "list"; items: readonly string[] };

export interface HelpTopic {
  /** Stable, for telling topics apart (and for a test). */
  id: string;
  title: string;
  blocks: readonly HelpBlock[];
}

/** What the screen knows that changes what is true to say. */
export interface HelpFacts {
  /** The snapshot's `climatologyAvailable`: the post-processing checkbox can be used. */
  climatologyAvailable?: boolean;
}

const text = (value: string): HelpBlock => ({ kind: "text", text: value });
const list = (...items: string[]): HelpBlock => ({ kind: "list", items });

const MAX_WALLTIME_HOURS = MAX_WALLTIME_SECONDS / 3600;
const MAX_RUN_WEEKS = MAX_RUN_SECONDS / (7 * 24 * 3600);

const START: HelpTopic = {
  id: "start",
  title: "Choosing a model snapshot",
  blocks: [
    text(
      "A model snapshot is a published WBM simulation, kept together with what it was made from: the model code, the model inputs it ran on, its init (the run configuration) and the output it produced."
    ),
    text(
      "Choosing one opens its settings page, which starts with everything as it was published: run it as it is, or change what your question needs. Choosing does not create or save anything yet."
    ),
    text(
      "To begin without a snapshot, go back and choose Start from scratch: you pick a WBM code version, then the river network, the climate and soil data and the period yourself."
    ),
    list(
      "Search looks in titles, descriptions and keywords. Filters narrows the list further; the chips under the bar show what is applied.",
      "Used before marks a snapshot that one of your recent snapshot drafts is based on. Without a search, when the list fits on one page, those come first.",
      "Details opens a summary with the map, period, resolution and output variables, and a link to the full repository page. Select there, or click the card, to start."
    ),
  ],
};

/** What every step that draws the init's parameters says of how they work. */
const PARAMETER_ROWS = list(
  "Each parameter starts at the snapshot's value: change only what your simulation needs. A changed one is marked, shows the snapshot's value under it, and has a button that puts that value back.",
  "A process is a part of the model that is on or off. Switching it off removes it from the simulation; one that is on shows its own settings. A process the snapshot has off can be switched on where everything it needs can be chosen from the snapshot's model inputs.",
  "Search settings or init keys (Cmd or Ctrl+K) finds a parameter by its name, its key in the init or its description, and takes you to it. Advanced parameters stay hidden until you turn on Show advanced, and one you have changed is always shown."
);

const REGION_PERIOD: HelpTopic = {
  id: "region_period",
  title: "Where and when",
  blocks: [
    text(
      "Start with where the simulation runs (Where), then pick the climate data, then when it runs, inside the period that data covers, and whether the model is spun up first (When). Everything starts from the snapshot's own choices: change only what your question needs."
    ),
    list(
      "Nothing is saved automatically. Use Save as draft (Save draft once it is stored) or press Ctrl/Cmd+S. If you leave with unsaved changes, you are asked first.",
      "The sections of this page are in the list on the left; the Run panel on the right says whether the simulation is ready to run and, when it is not, what to fix."
    ),
    text("Point at a section, or click into one, to see help for it here."),
  ],
};

const CLIMATE: HelpTopic = {
  id: "climate",
  title: "Climate",
  blocks: [
    text(
      "The weather the model is driven by, and how evaporation and snow are worked out from it: precipitation and air temperature, the potential evaporation method and the drivers it needs, snow, and the corrections applied to the forcing."
    ),
    PARAMETER_ROWS,
    text("Point at a section, or click into one, to see help for it here."),
  ],
};

const LAND: HelpTopic = {
  id: "land",
  title: "Land surface and soil",
  blocks: [
    text(
      "What the water meets on the ground: the soil and its drainage, vegetation and canopy, land cover and impervious surfaces, and glaciers."
    ),
    PARAMETER_ROWS,
    text("Point at a section, or click into one, to see help for it here."),
  ],
};

const RIVERS_GROUNDWATER: HelpTopic = {
  id: "rivers_groundwater",
  title: "Processes",
  blocks: [
    text(
      "The parts of the model that are on in this run: evaporation from open water, glaciers, irrigation, reservoirs, tracking and the like. Each process brings the data and the settings it needs."
    ),
    list(
      "Add a process lists every process of this WBM version: those that can be added with the data the repository publishes, those an output variable turns on, and those that are not available yet.",
      "The trash button switches a process off. Edit opens the settings of a process that is on."
    ),
    text("Point at a section, or click into one, to see help for it here."),
  ],
};

const PARAMETERS: HelpTopic = {
  id: "parameters",
  title: "Model parameters",
  blocks: [
    text(
      "The calibration coefficients that apply to this setup, and every other parameter of the model that has no place in the sections above. Change only what your simulation needs."
    ),
    list(
      "A coefficient shows its value and its unit; once you change it, the snapshot's value shows beside it. Edit opens it with the range it usually stays in.",
      "A coefficient that needs something that is not on, a process or a method, is not listed until it is: the count says how many apply here."
    ),
    text("Point at a section, or click into one, to see help for it here."),
  ],
};

const WATER_USE: HelpTopic = {
  id: "water_use",
  title: "Water use",
  blocks: [
    text(
      "How people take, use and store water: irrigation, domestic, industrial and livestock demand, reservoirs and inter-basin transfers."
    ),
    PARAMETER_ROWS,
    text("Point at a section, or click into one, to see help for it here."),
  ],
};

const OUTPUT: HelpTopic = {
  id: "outputs",
  title: "Outputs",
  blocks: [
    text(
      "Choose what the simulation writes: which variables, whether post-processing runs after it, the tracking of water sources and nitrogen, and how the output files are made."
    ),
    text("Point at a section, or click into one, to see help for it here."),
  ],
};

const SECTIONS: Record<HelpSection, HelpTopic> = {
  about: {
    id: "review.about",
    title: "Name and description",
    blocks: [
      text(
        "The name is how this snapshot draft is listed in Snapshot drafts and shown at the top of the page. The description is a note, for you, on what it is for. Both are entered here, before the summary of what will run."
      ),
      text(
        "A name is not required to submit: an unnamed draft is listed as Untitled with a short id. A name makes it easier to find."
      ),
      text(
        "If you publish the finished simulation as a snapshot, the publish form starts from this name and description."
      ),
    ],
  },
  spinup: {
    id: "region_period.spinup",
    title: "Spin-up",
    blocks: [
      text(
        "Spin-up runs the model over a period before your run starts, so that soil moisture, groundwater and storages settle into a state that fits the climate instead of starting from the snapshot's initial values."
      ),
      list(
        "Loops is how many times the spin-up period is run. 0 means no spin-up, and then its dates are not used.",
        "Spin-up start is moved to the first day of its month and spin-up end to the last day of its month. The end must be after the start.",
        "The climate datasets must cover the spin-up as well as the run: the Run panel checks this, and the Climate section shows, for each forcing dataset, where it starts or ends.",
        "Save spin-up aggregates is offered only for snapshots whose WBM version supports it. It writes monthly and yearly aggregates during the spin-up."
      ),
    ],
  },
  region: {
    id: "region_period.region",
    title: "Region",
    blocks: [
      text(
        "The river network the model routes water along. Its name is the network's own, without \"flow direction\". Choosing another network changes where the simulation runs."
      ),
      list(
        "The time and memory a run needs depend on the network. A snapshot draft keeps the snapshot's compute request until the gateway has measured a network, and the first run on a network builds its spool. A draft from scratch has no snapshot: its time and memory are estimated from the network's cells and the length of the run.",
        "The grid elevation, under Advanced, is used by the evaporation methods that need an elevation."
      ),
    ],
  },
  period: {
    id: "region_period.period",
    title: "Run period",
    blocks: [
      text(
        "The first and last day of the simulation. The date pickers stay within the period the snapshot covers, and the line under the dates states the limits that apply to this snapshot."
      ),
      list(
        "Start day: WBM writes its output as one file per year or per month, and a simulation can only start on the first day of a file. That is January 1 for yearly files and the first of a month for monthly files. If your start does not fit, the field offers the nearest date that does. The snapshot's own start is always allowed.",
        "Some snapshots also aggregate their results over multi-year periods from a given year. Then the run must start in or before that year and end on or after its December 31.",
        "If your period lies inside the published one, and your variables and output are published too, the Run panel lists the published files instead of starting a new simulation. A start later than the published start is fine: those years come from the published simulation, whose spinup began earlier."
      ),
    ],
  },
  climate: {
    id: "climate.climate",
    title: "Forcing, evaporation and snow",
    blocks: [
      text(
        "The precipitation and the mean daily air temperature the model is driven by come first. Each row says the dataset, its time step and unit, and the years it covers; the bar shows those years with your run period over them."
      ),
      list(
        "A dataset that does not cover your whole run says where it starts or ends, as a warning. Choose another dataset, or change the run period.",
        "Change lists every published dataset of that kind, those that cover your run period first. Two datasets can have one name and differ in the years they cover; the picker then shows the path of each.",
        "A run usually takes precipitation and air temperature from the same climate product. A note says when they differ.",
        "The evaporation method decides which other drivers the model reads: wind, humidity, cloud cover and albedo appear when the method needs them."
      ),
    ],
  },
  land: {
    id: "land.land",
    title: "Soil, vegetation and glaciers",
    blocks: [
      text(
        "The soil's water capacity and rooting depth come first, then the soil and runoff parameters, vegetation and canopy, land cover, impervious surfaces and glaciers."
      ),
      list(
        "A dataset is chosen on its own row, from every published dataset of that kind.",
        "Switching on a process that reads data (glaciers, canopy interception, land-cover evaporation) asks for its datasets on its card.",
        "Edit dataset gives the simulation its own copy of a dataset with a new scale, offset or units. The original is not changed. The scale is the whole factor the file's values are multiplied by, so for 10 % more, multiply the original by 1.1."
      ),
    ],
  },
  rivers: {
    id: "rivers_groundwater.rivers",
    title: "Adding and switching off",
    blocks: [
      text(
        "A process is added with the datasets it needs, filled in where only one dataset in the repository fits and chosen by you where several do. Nothing changes until you press Add."
      ),
      list(
        "A process that an output variable turned on has its trash greyed out: remove that output variable in Outputs to switch it off.",
        "A process the snapshot had on and you switched off stays in the list, struck through, until you undo it.",
        "Groundwater (aquifers) needs a long spin-up to settle, and springs need aquifers."
      ),
    ],
  },
  coefficients: {
    id: "parameters.coefficients",
    title: "Calibration coefficients",
    blocks: [
      text(
        "The coefficients the model is usually calibrated by: soil drying, infiltration, groundwater and runoff release, canopy interception, stream velocity and geometry, and the lapse rate. Where the model's tree gives a usual range for one, Edit shows it with its source."
      ),
      list(
        "More parameters lists every other parameter of the model at once, by the part of the model it belongs to, each with its control showing the init's value or WBM's default. Change a value to write it into the init; Reset appears on a changed key and puts it back.",
        "A parameter that does not apply to the current choices is listed dimmed, with what it needs."
      ),
    ],
  },
  water_use: {
    id: "water_use.water_use",
    title: "Human water use",
    blocks: [
      text(
        "Each kind of human water use is a process with a switch, its datasets and its settings. Switch off human water use, at the top, switches off whichever of irrigation, reservoirs, inter-basin transfers and water demand are on, to compare against a natural-flow baseline."
      ),
      list(
        "It uses each process's own switch; output variables that need one of them are listed first and removed with it. Undo puts everything back.",
        "A process the snapshot has off can be switched on where everything it needs can be chosen from the snapshot's model inputs; one that cannot says why."
      ),
    ],
  },
  variables: {
    id: "outputs.variables",
    title: "Output variables",
    blocks: [
      text(
        "The variables the simulation writes. The list is the snapshot's own. A long list has a search box and groups names that share a base, such as runoff, runoff_ps and runoff_pu."
      ),
      list(
        "Choose at least one: a snapshot draft with none cannot be submitted.",
        "The simulation writes only the variables you choose.",
        "Choosing fewer than the snapshot published does not stop its published results from answering the draft. Their daily files hold every published variable, so they can include more than you chose."
      ),
    ],
  },
  output: {
    id: "outputs.output",
    title: "Post-processing",
    blocks: [
      text(
        "WBM always writes daily, monthly and yearly output. The checkbox decides whether its post-processing also runs after the simulation."
      ),
      list(
        "What post-processing writes depends on the snapshot's init: climatologies of each output variable, yearly climatologies over several years, or aggregates over polygons. The line under the checkbox says which, for this snapshot.",
        "Under it, a list shows what the snapshot's init sets for post-processing, item by item. It is read-only.",
        "A snapshot whose init has no post-processing settings cannot change this choice.",
        "No published snapshot holds the results of post-processing, so asking for it always means a new simulation."
      ),
    ],
  },
  tracking: {
    id: "outputs.tracking",
    title: "Tracking and polygons",
    blocks: [
      text(
        "Source-water tracking by land area sums the output over polygons: a raster of polygon IDs and the table that describes them. They are one choice, so changing one changes both. Nitrogen tracking and the other settings of the output files are below it."
      ),
      list(
        "Some output variables turn on a process by themselves (water age, the tracking families): they have no switch and are On while a variable you chose needs them.",
        "Output files are Advanced: the time step, the period one file holds, and the title written into the output."
      ),
    ],
  },
  compute: {
    id: "review.compute",
    title: "Compute",
    blocks: [
      text(
        "The cores of the SLURM job on Anvil. Leave the field empty to use the snapshot's recommendation, which is shown in it."
      ),
      list(
        `Cores are for memory. On Anvil's shared partition a core brings ${ANVIL_SHARED_MB_PER_CORE} MB, and memory comes only with cores, so the snapshot recommends the number that gives its simulation enough. With fewer, the simulation may be stopped for running out of memory. You get a warning, and can still submit.`,
        `You do not choose a walltime. A simulation may take at most ${MAX_RUN_WEEKS} weeks. The estimated run time beside it shows how long yours should take, and a snapshot draft estimated to take longer cannot be submitted.`,
        `Anvil stops a SLURM job after ${MAX_WALLTIME_HOURS} hours. A simulation stopped there continues automatically where it stopped, so a long simulation needs nothing from you.`
      ),
    ],
  },
};

const REVIEW: HelpTopic = {
  id: "review",
  title: "Compute and run",
  blocks: [
    text(
      "Name the snapshot draft, set the cores, and check the Run panel. The Changes tab lists what you changed from the snapshot. Submit stays off while the Run panel lists something to fix, and each item has a Fix link."
    ),
    list(
      "Run simulation saves the draft first, then asks you to confirm what it holds. Confirming starts a SLURM job on Anvil that fetches the snapshot and runs WBM with the OpenGHM toolkit. It spends compute time.",
      "If the snapshot already publishes results for these settings, a Published results card lists the files to download. Run anyway repeats a published result, to check that it reproduces, and asks you to confirm.",
      `The simulation's output stays on Anvil scratch, and the simulation page shows where. Anvil deletes files that are not used for ${RETENTION_DAYS} days, so copy what you need.`,
      "When the simulation has completed, its simulation page offers to publish it as a snapshot in the Data Repository. A published snapshot is public and cannot be changed."
    ),
  ],
};

/** "Post-processing", with what is true of it on this snapshot: it can be asked for, or not yet. */
function outputTopic({ climatologyAvailable = false }: HelpFacts): HelpTopic {
  const base = SECTIONS.output;
  const [intro, ...rest] = base.blocks;
  const availability = climatologyAvailable
    ? text("Running it takes extra time after the simulation, and the estimated run time then includes it.")
    : text(
        "Post-processing is not available yet: WBM's post-processing time grows with a snapshot's size and period, so the gateway can't estimate it yet."
      );
  return { ...base, blocks: [intro, availability, ...rest] };
}

/** The step whose help holds `section`: on the settings page every step is on screen at once, so the
 *  section a person points at says which step's help to show. */
export function helpStepOf(section: HelpSection): DraftStep | null {
  const found = Object.entries(HELP_SECTIONS_BY_STEP).find(([, sections]) =>
    (sections as readonly HelpSection[]).includes(section)
  );
  return found ? (found[0] as DraftStep) : null;
}

/** The sections a step has help for: none for Start. */
const sectionsOf = (step: HelpStep): readonly HelpSection[] =>
  step === "start" ? [] : HELP_SECTIONS_BY_STEP[step];

const OVERVIEWS: Record<Exclude<HelpStep, "start">, HelpTopic> = {
  region_period: REGION_PERIOD,
  climate: CLIMATE,
  land: LAND,
  rivers_groundwater: RIVERS_GROUNDWATER,
  water_use: WATER_USE,
  parameters: PARAMETERS,
  outputs: OUTPUT,
  review: REVIEW,
};

/**
 * The help for a step, or, on every step after Start, for one of its
 * sections. A section the step does not have is ignored: the step's overview
 * is shown.
 */
export function helpTopic(step: HelpStep, section: HelpSection | null = null, facts: HelpFacts = {}): HelpTopic {
  if (step === "start") return START;
  const overview = OVERVIEWS[step];
  if (section === null || !sectionsOf(step).includes(section)) return overview;
  if (section === "output") return outputTopic(facts);
  return SECTIONS[section];
}

/**
 * The topics of a step, in the order the panel's index lists them: the overview
 * (section null) and then each of the step's sections. Start has no sections,
 * so its index is empty. Titles are the topics' own.
 */
export function helpIndex(
  step: HelpStep,
  facts: HelpFacts = {}
): { section: HelpSection | null; title: string }[] {
  const sections = sectionsOf(step);
  if (sections.length === 0) return [];
  return [null, ...sections].map((section) => ({ section, title: helpTopic(step, section, facts).title }));
}

/** The step whose help the settings page shows while `section` is the one being read. */
export function helpStepOfSection(section: SectionId): HelpStep {
  // When has no help of its own: the region, period and spin-up are one topic, under Where's step
  if (section === "when") return "region_period";
  const found = SETTINGS_SECTIONS.find((s) => s.id === section) ?? SETTINGS_SECTIONS[0];
  return found.anchor as HelpStep;
}
