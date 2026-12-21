import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DatasetSettingRow, firstSentence } from "@/components/workspace/setting-dataset-row";
import { datasetRows, type DatasetRow } from "@/lib/workspace/dataset-choices";
import { CLIMATE_A, PRECIP_A_WIDE, PRECIP_B, fakeChoice, fakeChoiceTree, fakeDataTree, fakeParamField } from "@/lib/workspace/fixtures";
import type { CustomParams, ParamField } from "@/lib/workspace/model-parameters";

vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn(), fetchDatasetCoverage: vi.fn() }));

import { fetchDatasetCoverage } from "@/lib/repository/actions";
import { forgetDatasetCoverage } from "@/lib/workspace/use-dataset-coverage";

beforeEach(() => forgetDatasetCoverage());
afterEach(() => {
  cleanup();
  vi.mocked(fetchDatasetCoverage).mockReset();
});

const tree = fakeChoiceTree();
const fieldOf = (path: string, from = tree): ParamField => {
  const found = from.groups.flatMap((g) => (g.kind === "group" ? g.children : [])).find((n) => n.kind === "field" && n.path === path);
  if (found?.kind !== "field") throw new Error(path);
  return found;
};
const rowOf = (path: string, custom: CustomParams | null = null, listed = [CLIMATE_A.id]): DatasetRow | undefined =>
  datasetRows(tree, custom, listed).find((r) => r.field.path === path);

function show(props: Partial<React.ComponentProps<typeof DatasetSettingRow>> & { path?: string; custom?: CustomParams | null } = {}) {
  const { path = "MT_Precip.Primary", custom = null, ...rest } = props;
  const onPick = vi.fn();
  const onReset = vi.fn();
  render(
    <ul>
      <DatasetSettingRow
        title="Precipitation"
        field={fieldOf(path)}
        row={rowOf(path, custom)}
        period={{ start: "2001-01-01", end: "2001-12-31" }}
        fromCode={false}
        onPick={onPick}
        onReset={onReset}
        {...rest}
      />
    </ul>
  );
  return { onPick, onReset };
}

describe("a dataset row with a copy of its dataset", () => {
  it("is changed, says what the copy sets, and has a Reset though the field still reads the snapshot's dataset", () => {
    const fork = { path: "MT_Precip.Primary", original: "/wbm/data/climate/a_precip.init", set: { Var_Scale: "172800" } };
    const { onReset } = show({ fork });
    const li = screen.getByRole("listitem");
    expect(within(li).getByText("copy of a_precip.init, Var_Scale 172800")).toBeTruthy();
    expect(within(li).getByText("Changed")).toBeTruthy();
    fireEvent.click(within(li).getByRole("button", { name: "Reset Precipitation" }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("shows no copy line and no Reset without one", () => {
    show();
    expect(screen.queryByText(/^copy of /)).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset Precipitation" })).toBeNull();
  });
});

describe("a dataset row", () => {
  it("says the dataset, its step, unit and the years it covers, and the coverage against the run", () => {
    const { onPick } = show();
    const li = screen.getByRole("listitem");
    expect(within(li).getByText("A precipitation")).toBeTruthy();
    expect(within(li).getByText("Daily · mm/day · covers 2000–2015")).toBeTruthy();
    expect(within(li).getByTestId("coverage-period").getAttribute("data-covered")).toBe("true");
    expect(li.getAttribute("data-dataset-path")).toBe("MT_Precip.Primary");
    fireEvent.click(within(li).getByRole("button", { name: "Change Precipitation" }));
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("says in the warning colour that the dataset ends before the run does", () => {
    show({ period: { start: "2010-01-01", end: "2018-12-31" } });
    expect(screen.getByText("Ends 2015-12-31, before your run ends").className).toContain("text-warning");
  });

  it("says what the snapshot had once the draft changed it, with a Reset", () => {
    const { onReset } = show({ custom: { "MT_Precip.Primary": PRECIP_B } });
    expect(screen.getByText("B precipitation")).toBeTruthy();
    expect(screen.getByText("was A precipitation")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset Precipitation" }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("tells two descriptors of one name apart by the years in the was chip", () => {
    show({ custom: { "MT_Precip.Primary": PRECIP_A_WIDE } });
    expect(screen.getByText("was A precipitation (2000–2015)")).toBeTruthy();
  });

  it("is not a change, with no was and no Reset, for a draft from a code version", () => {
    show({ custom: { "MT_Precip.Primary": PRECIP_B }, fromCode: true });
    expect(screen.queryByText(/^was /)).toBeNull();
    expect(screen.queryByText("Changed")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reset/ })).toBeNull();
  });

  it("says the input a dataset reads has left the run", () => {
    show({ custom: { "MT_Precip.Primary": PRECIP_B }, row: rowOf("MT_Precip.Primary", { "MT_Precip.Primary": PRECIP_B }) });
    expect(screen.getByText(/Climate B is no longer one of this run's model inputs/).className).toContain("text-warning");
  });

  it("shows the note and the message it is given", () => {
    show({ note: "Builds its own spool.", error: "Not a dataset WBM can read." });
    expect(screen.getByText("Builds its own spool.")).toBeTruthy();
    expect(screen.getByText("Not a dataset WBM can read.").className).toContain("text-destructive");
  });
});

describe("a dataset row that reads nothing yet", () => {
  const empty = (over: Partial<ParamField> = {}) => ({ ...fieldOf("MT_Precip.Primary"), current: null, ...over });

  it("is Required where the tree requires it, with Choose as the primary button", () => {
    const { onPick } = show({ field: empty({ required: true }), row: undefined });
    const li = screen.getByRole("listitem");
    expect(within(li).getByText("Required")).toBeTruthy();
    expect(within(li).getByText("Daily or monthly, in mm.")).toBeTruthy();
    fireEvent.click(within(li).getByRole("button", { name: "Choose Precipitation" }));
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("is Required for a code draft when the checklist says it is missing, and says what the checklist said", () => {
    show({ field: empty(), row: undefined, fromCode: true, error: "Choose a precipitation dataset." });
    expect(screen.getByText("Required")).toBeTruthy();
    expect(screen.getByText("Choose a precipitation dataset.")).toBeTruthy();
  });

  it("is only Not chosen where nothing requires it", () => {
    show({ field: empty(), row: undefined });
    expect(screen.queryByText("Required")).toBeNull();
    expect(screen.getByText("Not chosen")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose Precipitation" }).className).not.toContain("bg-primary ");
  });
});

describe("a dataset row that holds a constant", () => {
  const depth = fakeParamField("rootingDepth", {
    label: "Rooting depth",
    type: "dataset",
    edit_as: "number",
    unit: "mm",
    current: "/wbm/data/soil/root_depth.init",
    candidates: [fakeChoice("/wbm/data/soil/root_depth.init", { id: "s".repeat(64), name: "Soil S", category: "Soil" }, "Root depth", { name: "Root depth", unit: "mm" })],
  });
  const withDepth = { ...fakeDataTree(), groups: [{ kind: "group" as const, key: "land", label: "Land", doc: null, tier: "basic" as const, children: [depth] }] };

  it("says it is a constant, one value everywhere, with its unit", () => {
    const row = datasetRows(withDepth, { rootingDepth: "900" }, [])[0];
    render(
      <ul>
        <DatasetSettingRow title="Rooting depth" field={depth} row={row} fromCode={false} onPick={vi.fn()} onReset={vi.fn()} />
      </ul>
    );
    expect(screen.getByText("900 mm")).toBeTruthy();
    expect(screen.getByText("A constant: one value everywhere")).toBeTruthy();
    expect(screen.queryByTestId("coverage-bar")).toBeNull();
  });
});

describe("firstSentence", () => {
  it("is the help's first sentence, and nothing for no help", () => {
    expect(firstSentence("Daily or monthly. In mm.")).toBe("Daily or monthly.");
    expect(firstSentence("One sentence")).toBe("One sentence");
    expect(firstSentence(null)).toBeNull();
  });
});

describe("a dataset row whose title another candidate has too", () => {
  it("shows the file the dataset is, and does so only then", () => {
    show();
    expect(screen.queryByText("precip_a.init")).toBeNull();
    cleanup();
    const twin = fakeChoiceTree();
    const field = fieldOf("MT_Precip.Primary", twin);
    field.candidates = field.candidates!.map((c) => ({ ...c, name: "A precipitation" }));
    const row = datasetRows(twin, null, [CLIMATE_A.id]).find((r) => r.field.path === "MT_Precip.Primary");
    render(<ul><DatasetSettingRow title="Precipitation" field={field} row={row} fromCode={false} onPick={vi.fn()} onReset={vi.fn()} /></ul>);
    expect(screen.getByText(row!.value.split("/").pop()!)).toBeTruthy();
  });
});

describe("a dataset row against the draft's river network", () => {
  it("keeps the caveat of a dataset that covers a smaller area than the network once it is chosen", async () => {
    vi.mocked(fetchDatasetCoverage).mockImplementation(async (_n, datasets) => ({
      ok: true,
      data: { network_known: true, datasets: datasets.map((d) => ({ ...d, state: "smaller" as const, share: null })) },
    }));
    show({ network: { model_input_id: "c".repeat(64), value: "/wbm/data/network/05min_flwdir.tif" } });
    await waitFor(() => expect(screen.getByText("Covers a smaller area than this network")).toBeTruthy());
  });
});
