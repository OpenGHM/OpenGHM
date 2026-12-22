import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ActionResult } from "@/lib/jobs/types";
import { useState } from "react";
import type { DatasetFork, DatasetInit } from "@/lib/workspace/dataset-forks";

vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

import { fetchDatasetInit } from "@/lib/repository/actions";
import { DatasetForkPanel, isDataInit } from "@/components/workspace/model-parameters/dataset-fork-panel";
import { FORK_PRECIP_INIT } from "@/lib/workspace/fixtures";
import { forgetDatasetInits } from "@/lib/workspace/use-dataset-init";
import { DraftModelInputsProvider } from "@/components/workspace/draft-model-inputs";

const fetchMock = vi.mocked(fetchDatasetInit);
const INIT: DatasetInit = {
  path: FORK_PRECIP_INIT,
  name: "merra2_prectotcorr_d.init",
  Code_Name: "merra2_prectotcorr_d",
  Units: "mm/day",
  Var_Scale: "86400",
  Var_Offset: "0",
  Time_Series: "daily",
  Start_Date: "2000-01-01",
  End_Date: "2015-12-31",
};
const ok = (data: DatasetInit): ActionResult<DatasetInit> => ({ ok: true, data });

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(ok(INIT));
  forgetDatasetInits();
});
afterEach(cleanup);

function panel(props: Partial<Parameters<typeof DatasetForkPanel>[0]> = {}) {
  const onChange = vi.fn();
  const view = render(
    <DatasetForkPanel
      datasetId="snap-1"
      path="MT_Precip.Primary"
      original={FORK_PRECIP_INIT}
      fork={null}
      onChange={onChange}
      {...props}
    />
  );
  return { onChange, ...view };
}

/** The panel with its copy held by the test, as a row holds it. */
function controlled(initial: DatasetFork | null = null) {
  const onChange = vi.fn();
  function Held() {
    const [fork, setFork] = useState<DatasetFork | null>(initial);
    return (
      <DatasetForkPanel
        datasetId="snap-1"
        path="MT_Precip.Primary"
        original={FORK_PRECIP_INIT}
        fork={fork}
        onChange={(next) => {
          onChange(next);
          setFork(next);
        }}
      />
    );
  }
  render(<Held />);
  return { onChange };
}

describe("isDataInit", () => {
  it("is true for a data init under /wbm/data or /wbm/data_init, and for nothing else", () => {
    expect(isDataInit(FORK_PRECIP_INIT)).toBe(true);
    expect(isDataInit("/wbm/data_init/glaciers/x.init")).toBe(true);
    for (const no of ["", "0.5", "/wbm/data/x.tif", "/wbm/wbm_init/x.init", "x.init"]) expect(isDataInit(no), no).toBe(false);
  });
});

describe("the Edit dataset panel", () => {
  it("is a button until it is asked for, and reads nothing before", () => {
    panel();
    expect(screen.getByRole("button", { name: "Edit dataset merra2_prectotcorr_d.init" })).toBeTruthy();
    expect(screen.queryByLabelText("Var_Scale")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("looks the original up in the draft's own list of model inputs, which a draft from a WBM code version needs", async () => {
    render(
      <DraftModelInputsProvider value={["input-a", "input-b"]}>
        <DatasetForkPanel datasetId="code:wbm:26.10.0" path="MT_Precip.Primary" original={FORK_PRECIP_INIT} fork={null} onChange={vi.fn()} />
      </DraftModelInputsProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: /Edit dataset/ }));
    const group = screen.getByRole("group", { name: "Edit dataset merra2_prectotcorr_d.init" });
    await waitFor(() => expect(within(group).getByText("86400")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledWith("code:wbm:26.10.0", FORK_PRECIP_INIT, ["input-a", "input-b"]);
    // a draft from a code version has no snapshot
    expect(group.textContent).toContain("The original in the model inputs is not changed");
    expect(group.textContent).not.toContain("snapshot's");
  });

  it("opens with the three values, each with the original's beside it", async () => {
    panel();
    fireEvent.click(screen.getByRole("button", { name: /Edit dataset/ }));
    const group = screen.getByRole("group", { name: "Edit dataset merra2_prectotcorr_d.init" });
    expect(within(group).getByLabelText("Var_Scale")).toBeTruthy();
    expect(within(group).getByLabelText("Var_Offset")).toBeTruthy();
    expect(within(group).getByLabelText("Units")).toBeTruthy();
    await waitFor(() => expect(within(group).getByText("86400")).toBeTruthy());
    expect(within(group).getByText("mm/day")).toBeTruthy();
    expect(within(group).getByText("0")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("snap-1", FORK_PRECIP_INIT, null);
    // only the three values can be edited: nothing for the dates or the file
    expect(within(group).queryByLabelText(/Start_Date|File_Path|Code_Name/)).toBeNull();
    expect(group.textContent).toContain("The original in the snapshot's model inputs is not changed");
    // the title names the copy, and each key has its plain name under it
    expect(within(group).getByText("merra2_prectotcorr_d.init", { selector: "code" })).toBeTruthy();
    expect(group.textContent).toContain("Your copy of merra2_prectotcorr_d.init");
    for (const human of ["Scale factor", "Offset"]) expect(within(group).getByText(human)).toBeTruthy();
  });

  it("is a button with an icon until it is asked for, which can be placed in the row's grid", () => {
    const { container } = panel({ closedClassName: "sm:col-start-2", openClassName: "sm:col-span-full" });
    const button = screen.getByRole("button", { name: "Edit dataset merra2_prectotcorr_d.init" });
    expect(button.querySelector("svg")).toBeTruthy();
    expect(button.textContent).toBe("Edit dataset");
    expect(container.firstElementChild!.className).toContain("sm:col-start-2");
    fireEvent.click(button);
    expect(screen.getByRole("group").className).toContain("sm:col-span-full");
  });

  it("reports a copy with what was typed, and none once every box is empty again", () => {
    const { onChange, rerender } = panel();
    fireEvent.click(screen.getByRole("button", { name: /Edit dataset/ }));
    fireEvent.change(screen.getByLabelText("Var_Scale"), { target: { value: "95040" } });
    expect(onChange).toHaveBeenLastCalledWith({ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "95040" } });
    rerender(
      <DatasetForkPanel
        datasetId="snap-1"
        path="MT_Precip.Primary"
        original={FORK_PRECIP_INIT}
        fork={{ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "95040" } }}
        onChange={onChange}
      />
    );
    fireEvent.change(screen.getByLabelText("Units"), { target: { value: "mm/day" } });
    expect(onChange).toHaveBeenLastCalledWith({
      path: "MT_Precip.Primary",
      original: FORK_PRECIP_INIT,
      set: { Var_Scale: "95040", Units: "mm/day" },
    });
    // the only box still set is emptied: nothing is left to copy
    fireEvent.change(screen.getByLabelText("Var_Scale"), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("drops the copy when the last value is emptied and Reset removes it", () => {
    const fork = { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "2" } };
    const { onChange } = panel({ fork });
    // a draft that holds a copy shows the panel open
    expect(screen.getByLabelText("Var_Scale")).toHaveProperty("value", "2");
    fireEvent.change(screen.getByLabelText("Var_Scale"), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByRole("button", { name: "Reset dataset merra2_prectotcorr_d.init" }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("says a malformed number at its box as it is typed", () => {
    panel({ fork: { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: ".5" } } });
    expect(screen.getByLabelText("Var_Scale").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Use a number like 1.1 or 2e-3.")).toBeTruthy();
    expect(screen.getByLabelText("Units").getAttribute("aria-invalid")).toBeNull();
  });

  it("stays open when the backend refused the field, so the message is not hidden", () => {
    panel({ error: "Var_Scale must be a number like 1.1 or 2e-3." });
    expect(screen.getByLabelText("Var_Scale")).toBeTruthy();
  });

  it("closes again when nothing is set", () => {
    panel();
    fireEvent.click(screen.getByRole("button", { name: /Edit dataset/ }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByLabelText("Var_Scale")).toBeNull();
  });

  it("keeps a repair, which has nothing to reset, and says what it repairs", () => {
    const fork = { path: "Glaciers.glArea", original: FORK_PRECIP_INIT, set: { Var_Scale: "2" } };
    const { onChange } = panel({ path: "Glaciers.glArea", fork, repair: "Its Code_Name differs from its file name." });
    expect(screen.queryByRole("button", { name: /Reset dataset/ })).toBeNull();
    expect(screen.getByText(/Its Code_Name differs from its file name./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Var_Scale"), { target: { value: "" } });
    // emptied: still a copy, which repairs
    expect(onChange).toHaveBeenLastCalledWith({ path: "Glaciers.glArea", original: FORK_PRECIP_INIT, set: {} });
  });

  it("still lets the values be set when the original cannot be read, and says so", async () => {
    fetchMock.mockResolvedValue({ ok: false, reason: "error", status: 503, code: "model_input_unavailable", message: "The snapshot's model inputs could not be read right now." });
    panel({ fork: { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "2" } } });
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("The snapshot's model inputs could not be read right now."));
    expect(screen.getByRole("status").textContent).toContain("You can still set the values.");
    expect(screen.getByLabelText("Var_Scale")).toBeTruthy();
  });

  it("says when the snapshot's model inputs do not have the dataset", async () => {
    fetchMock.mockResolvedValue({ ok: false, reason: "not_found" });
    panel({ fork: { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "2" } } });
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("The snapshot's model inputs do not have this dataset."));
  });
});

describe("the multiplier of Var_Scale", () => {
  const multiplier = () => screen.getByLabelText("Or set Var_Scale to the original times") as HTMLInputElement;
  const open = async () => {
    const view = panel();
    fireEvent.click(screen.getByRole("button", { name: /Edit dataset/ }));
    // it is offered once the original's Var_Scale is known
    await waitFor(() => expect(multiplier()).toBeTruthy());
    return view;
  };
  const withScale = (scale: string, onChange = vi.fn()) =>
    render(
      <DatasetForkPanel
        datasetId="snap-1"
        path="MT_Precip.Primary"
        original={FORK_PRECIP_INIT}
        fork={{ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: scale } }}
        onChange={onChange}
      />
    );

  it("is not there before the original's Var_Scale is known, nor when it is no number", async () => {
    fetchMock.mockResolvedValue({ ok: false, reason: "not_found" });
    panel();
    fireEvent.click(screen.getByRole("button", { name: /Edit dataset/ }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(screen.queryByLabelText("Or set Var_Scale to the original times")).toBeNull();
    cleanup();
    fetchMock.mockResolvedValue(ok({ ...INIT, Var_Scale: "" }));
    forgetDatasetInits();
    panel();
    fireEvent.click(screen.getByRole("button", { name: /Edit dataset/ }));
    await waitFor(() => expect(within(screen.getByRole("group")).getAllByText("not set").length).toBeGreaterThan(0));
    expect(screen.queryByLabelText("Or set Var_Scale to the original times")).toBeNull();
  });

  it("sets Var_Scale to the original times what is typed, without float noise: 86400 x 1.1 is 95040", async () => {
    const { onChange } = await open();
    fireEvent.change(multiplier(), { target: { value: "1.1" } });
    expect(onChange).toHaveBeenLastCalledWith({ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "95040" } });
  });

  it("shows the result beside the box", async () => {
    const view = withScale("95040");
    await waitFor(() => expect(multiplier().value).toBe("1.1"));
    expect(view.getByText("= 95040")).toBeTruthy();
  });

  it("removes Var_Scale when it is cleared, as clearing the box does", async () => {
    const onChange = vi.fn();
    withScale("95040", onChange);
    await waitFor(() => expect(multiplier().value).toBe("1.1"));
    fireEvent.change(multiplier(), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("starts from the Var_Scale the draft has, as a multiple of the original", async () => {
    withScale("77760");
    await waitFor(() => expect(multiplier().value).toBe("0.9"));
  });

  it("is empty when the copy has no Var_Scale, and follows a Var_Scale typed directly", async () => {
    const { rerender } = await open();
    expect(multiplier().value).toBe("");
    const withIt = (scale: string) => (
      <DatasetForkPanel
        datasetId="snap-1"
        path="MT_Precip.Primary"
        original={FORK_PRECIP_INIT}
        fork={{ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: scale } }}
        onChange={vi.fn()}
      />
    );
    rerender(withIt("172800"));
    expect(multiplier().value).toBe("2");
    rerender(withIt("43200"));
    expect(multiplier().value).toBe("0.5");
  });

  it("keeps what is typed while it is not yet a number, flags it, and makes the copy invalid so Apply stays off", async () => {
    const { onChange } = controlled({ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "95040" } });
    await waitFor(() => expect(screen.getByText("86400")).toBeTruthy());
    fireEvent.change(multiplier(), { target: { value: "1e" } });
    expect(multiplier().value).toBe("1e");
    expect(multiplier().getAttribute("aria-invalid")).toBe("true");
    expect(onChange).toHaveBeenLastCalledWith({ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "1e" } });
  });
});

describe("a copy that says what the original already says", () => {
  const open = async () => {
    const view = panel();
    fireEvent.click(screen.getByRole("button", { name: /Edit dataset/ }));
    const group = screen.getByRole("group", { name: "Edit dataset merra2_prectotcorr_d.init" });
    await waitFor(() => expect(within(group).getByText("86400")).toBeTruthy());
    return { ...view, group };
  };

  it("is no change when the values are the original's, compared as numbers and trimmed", async () => {
    const { onChange, group } = await open();
    fireEvent.change(within(group).getByLabelText("Var_Scale"), { target: { value: "86400.0" } });
    fireEvent.change(within(group).getByLabelText("Var_Offset"), { target: { value: "0.0" } });
    fireEvent.change(within(group).getByLabelText("Units"), { target: { value: " mm/day " } });
    expect(onChange).not.toHaveBeenCalled();
    // what was typed stays in the box
    expect((within(group).getByLabelText("Var_Scale") as HTMLInputElement).value).toBe("86400.0");
  });

  it("does not empty the box on the way to another number (864000 over 86400)", async () => {
    const onChange = vi.fn();
    function Held() {
      const [fork, setFork] = useState<DatasetFork | null>(null);
      return (
        <DatasetForkPanel
          datasetId="snap-1"
          path="MT_Precip.Primary"
          original={FORK_PRECIP_INIT}
          fork={fork}
          onChange={(next) => {
            onChange(next);
            setFork(next);
          }}
        />
      );
    }
    render(<Held />);
    fireEvent.click(screen.getByRole("button", { name: /Edit dataset/ }));
    const group = screen.getByRole("group", { name: "Edit dataset merra2_prectotcorr_d.init" });
    await waitFor(() => expect(within(group).getByText("86400")).toBeTruthy());
    const scale = within(group).getByLabelText("Var_Scale") as HTMLInputElement;
    fireEvent.change(scale, { target: { value: "86400" } });
    expect(scale.value).toBe("86400");
    fireEvent.change(scale, { target: { value: "864000" } });
    expect(scale.value).toBe("864000");
    expect(onChange).toHaveBeenLastCalledWith({ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "864000" } });
  });

  it("treats an offset of 0 as the original's when the original sets none", async () => {
    fetchMock.mockResolvedValue(ok({ ...INIT, Var_Offset: "" }));
    const { onChange, group } = await open();
    fireEvent.change(within(group).getByLabelText("Var_Offset"), { target: { value: "0" } });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("Units and the multiplier of a copy", () => {
  it("trims the Units when the box is left", async () => {
    const { onChange } = panel({ fork: { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Units: "mm " } } });
    const units = screen.getByLabelText("Units");
    await waitFor(() => expect(screen.getByText("86400")).toBeTruthy());
    fireEvent.blur(units);
    expect(onChange).toHaveBeenLastCalledWith({ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Units: "mm" } });
  });

  it("says text in the multiplier is not a number, and does not make it a Var_Scale of 0", async () => {
    const { onChange } = controlled({ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "95040" } });
    await waitFor(() => expect(screen.getByText("86400")).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/Or set Var_Scale to the original times/), { target: { value: "abc" } });
    expect(screen.getAllByText("Use a number like 1.1 or 2e-3.").length).toBeGreaterThan(0);
    expect(screen.getByLabelText(/Or set Var_Scale to the original/).getAttribute("aria-invalid")).toBe("true");
    // The text is kept as Var_Scale so the copy is invalid and Apply stays off (forksHaveProblems), not dropped.
    expect(onChange).toHaveBeenLastCalledWith({ path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Var_Scale: "abc" } });
  });

  it("says why a 500-character Units blocks the copy", async () => {
    panel({ fork: { path: "MT_Precip.Primary", original: FORK_PRECIP_INIT, set: { Units: "m".repeat(500) } } });
    await waitFor(() => expect(screen.getByText("86400")).toBeTruthy());
    expect(screen.getByText("At most 256 characters.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/Fix the value marked above/);
  });
});
