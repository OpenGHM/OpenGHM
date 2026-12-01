import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ChangeList } from "@/components/workspace/model-parameters/change-list";
import type { ChangedEntry } from "@/lib/workspace/model-parameters";

afterEach(cleanup);

const items = () => screen.getAllByRole("listitem").map((li) => li.textContent);

describe("ChangeList", () => {
  it("leads with the label and the readable value, and puts the key under it", () => {
    const changes: ChangedEntry[] = [
      { kind: "change", path: "wbmParam.maxRffStorage", label: "Runoff storage limit", value: "500", shown: "500 mm" },
      { kind: "change", path: "wbmParam.Infiltration", label: "Infiltration method", value: "HBV", shown: "HBV" },
      { kind: "change", path: "Glaciers", label: "Runoff from Glaciated Areas", value: "", shown: "switched off" },
    ];
    render(<ChangeList changes={changes} />);
    expect(items()).toEqual([
      "Runoff storage limit· 500 mmwbmParam.maxRffStorage",
      "Infiltration method· HBVwbmParam.Infiltration",
      "Runoff from Glaciated Areas· switched offGlaciers",
    ]);
    expect(document.querySelector("details")).toBeNull();
  });

  it("shows a module switched on and a copy by what was done; a path opens under its key", () => {
    const changes: ChangedEntry[] = [
      { kind: "switched_on", path: "Glaciers", label: "Runoff from Glaciated Areas", value: "", shown: "switched on" },
      {
        kind: "fork",
        path: "MT_Precip.Primary",
        label: "Primary dataset",
        value: "/wbm/data/climate/precip/merra2_prectotcorr_d.init",
        shown: "copy of merra2_prectotcorr_d.init, Var_Scale 95040",
      },
    ];
    render(<ChangeList changes={changes} />);
    expect(items()).toEqual([
      "Runoff from Glaciated Areas· switched onGlaciers",
      "Primary dataset· copy of merra2_prectotcorr_d.init, Var_Scale 95040MT_Precip.Primary= /wbm/data/climate/precip/merra2_prectotcorr_d.init",
    ]);
    // the path is behind the key, which is the summary: closed until asked for
    const details = document.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("MT_Precip.Primary");
  });

  it("leads a chosen dataset with its name and model input, and says was: only when there was one", () => {
    const path = "/wbm/data_init/climate/merra2_prectotcorr_d.init";
    const changes: ChangedEntry[] = [
      {
        kind: "change",
        path: "MT_Precip.Primary",
        label: "Precipitation",
        value: path,
        shown: "A precipitation → B precipitation (Climate B)",
        choice: { was: "A precipitation", now: "B precipitation", input: "Climate B" },
      },
      {
        kind: "change",
        path: "MT_Airtemp.Primary",
        label: "Air temperature",
        value: path,
        shown: "not set → C temperature (Climate B)",
        choice: { was: null, now: "C temperature", input: "Climate B" },
      },
    ];
    render(<ChangeList changes={changes} />);
    expect(items()).toEqual([
      `Precipitation· B precipitation (Climate B)was: A precipitationMT_Precip.Primary= ${path}`,
      `Air temperature· C temperature (Climate B)MT_Airtemp.Primary= ${path}`,
    ]);
    expect(screen.queryByText(/not set/)).toBeNull();
    expect(screen.getAllByText(/^was: /)).toHaveLength(1);
  });

  it("shows the key and the raw value alone while the tree is not there", () => {
    render(
      <ChangeList changes={[{ kind: "change", path: "wbmParam.Infiltration", label: null, value: "HBV", shown: "HBV" }]} />
    );
    expect(items()).toEqual(["wbmParam.Infiltration = HBV"]);
  });
});
