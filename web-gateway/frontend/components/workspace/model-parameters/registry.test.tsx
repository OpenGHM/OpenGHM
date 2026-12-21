import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { FIELD_CONTROLS, ParamFieldRow } from "@/components/workspace/model-parameters/registry";
import { useState } from "react";
import { allFields, setFieldValue, type CustomParams, type FieldType, type ParamField } from "@/lib/workspace/model-parameters";
import {
  STATE_COLUMNS,
  TABLE_OTHER,
  TABLE_STATE,
  fakeModelParameters,
  fakeParamField,
  fakeRunoffMaskTree,
} from "@/lib/workspace/fixtures";

// The Edit dataset panel reads the original dataset through a server action, which needs no network here.
vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn() }));

afterEach(cleanup);

const fields = allFields(fakeModelParameters().groups);
const field = (path: string): ParamField => fields.find((f) => f.path === path)!;

function row(f: ParamField, custom: CustomParams | null = null, error?: string) {
  const onChange = vi.fn();
  const onReset = vi.fn();
  const view = render(<ParamFieldRow field={f} custom={custom} error={error} onChange={onChange} onReset={onReset} />);
  return { onChange, onReset, ...view };
}

describe("the registry", () => {
  it("has a component for every field type of the contract", () => {
    const types: FieldType[] = [
      "number", "int", "enum", "bool01", "string", "date",
      "dataset", "file", "list", "column", "block", "flag",
    ];
    for (const type of types) expect(FIELD_CONTROLS[type]).toBeTypeOf("function");
    expect(Object.keys(FIELD_CONTROLS).sort()).toEqual([...types].sort());
  });
});

describe("a number field", () => {
  it("is a number input with the snapshot's value, its unit and its bounds", () => {
    row(field("wbmParam.maxRffStorage"));
    const input = screen.getByLabelText("Runoff storage limit") as HTMLInputElement;
    expect(input.type).toBe("text");
    expect(input.inputMode).toBe("decimal");
    expect(input.value).toBe("1000");
    // the unit is a suffix inside the box
    const unit = screen.getByText("mm", { selector: "span" });
    expect(unit.parentElement).toBe(input.parentElement);
    expect(unit.className).toContain("pointer-events-none");
    expect(input.style.paddingRight).not.toBe("");
  });

  it("has no suffix without a unit", () => {
    const { container } = row(field("wbmParam.alpha"));
    const input = screen.getByLabelText("Soil moisture drying coefficient");
    expect(input.parentElement!.querySelectorAll("span")).toHaveLength(0);
    expect(container.querySelector("[data-param-path]")).toBeTruthy();
  });

  it("reports what is typed, as text", () => {
    const { onChange } = row(field("wbmParam.alpha"));
    fireEvent.change(screen.getByLabelText("Soil moisture drying coefficient"), { target: { value: "7.5" } });
    expect(onChange).toHaveBeenCalledWith("7.5");
  });

  it("shows WBM's default when the snapshot does not set the key, and writes nothing", () => {
    const { onChange } = row({ ...field("wbmParam.alpha"), current: null, default: 5 });
    expect((screen.getByLabelText("Soil moisture drying coefficient") as HTMLInputElement).value).toBe("5");
    expect(screen.queryByText(/^Snapshot:/)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows the draft's value, not the snapshot's, when it has one", () => {
    row(field("wbmParam.alpha"), { "wbmParam.alpha": "9" });
    expect((screen.getByLabelText("Soil moisture drying coefficient") as HTMLInputElement).value).toBe("9");
  });
});

/** The page's own wiring: the draft's `custom_params` kept in state, written with `setFieldValue`. */
function Typing({ f }: { f: ParamField }) {
  const [custom, setCustom] = useState<CustomParams | null>(null);
  return <ParamFieldRow field={f} custom={custom} onChange={(v) => setCustom((c) => setFieldValue(c, f, v))} onReset={() => setCustom(null)} />;
}

describe("typing into a number field whose snapshot value is a number", () => {
  const type = (input: HTMLElement, text: string) => fireEvent.change(input, { target: { value: text } });

  it("keeps trailing zeros typed on the way to another number (0.5001 over 0.5 is not 0.51)", () => {
    render(<Typing f={{ ...field("wbmParam.alpha"), current: "0.5" }} />);
    const input = screen.getByLabelText("Soil moisture drying coefficient") as HTMLInputElement;
    for (const text of ["0", "0.5", "0.50", "0.500", "0.5001"]) {
      type(input, text);
      expect(input.value).toBe(text);
    }
  });

  it("shows the next number typed once it is no longer the snapshot's", () => {
    render(<Typing f={{ ...field("wbmParam.alpha"), current: "0.5" }} />);
    const input = screen.getByLabelText("Soil moisture drying coefficient") as HTMLInputElement;
    type(input, "0.50");
    expect(input.value).toBe("0.50");
    type(input, "0.6");
    expect(input.value).toBe("0.6");
  });

  it("lets a constant of a dataset field be emptied and retyped without the default coming back", () => {
    render(<Typing f={{ ...field("wbmParam.alpha"), edit_as: "number", type: "dataset", current: null, default: 0.5 }} />);
    const input = screen.getByLabelText("Soil moisture drying coefficient") as HTMLInputElement;
    expect(input.value).toBe("0.5");
    type(input, "");
    expect(input.value).toBe("");
    type(input, "3");
    expect(input.value).toBe("3");
  });
});

describe("a number the draft has typed that the backend would refuse", () => {
  const type = (input: HTMLElement, text: string) => fireEvent.change(input, { target: { value: text } });
  const unreadable = (input: HTMLInputElement) => {
    Object.defineProperty(input, "validity", { value: { badInput: true }, configurable: true });
    type(input, "");
  };
  const alpha = { ...field("wbmParam.alpha"), current: "0.5", min: 0, max: 1 } as ParamField;

  it("says a number above the maximum or below the minimum is outside, in the backend's words", () => {
    render(<Typing f={alpha} />);
    const input = screen.getByLabelText("Soil moisture drying coefficient") as HTMLInputElement;
    type(input, "2");
    expect(screen.getByText("Must be between 0 and 1.")).toBeTruthy();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    type(input, "0.7");
    expect(screen.queryByText("Must be between 0 and 1.")).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBeNull();
  });

  it("says a fraction in an int field needs a whole number", () => {
    render(<Typing f={field("Spinup.Loops")} />);
    type(screen.getByLabelText("Spin-up loops"), "1.5");
    expect(screen.getByText("Use a whole number.")).toBeTruthy();
  });

  it("keeps text that is not a number as typed and refuses it, never rewriting it or reading it as a removal", () => {
    for (const text of ["1,5", "0x10", "1_0", "NaN", "5e", "Infinity", "abc"]) {
      const view = render(<Typing f={alpha} />);
      const input = screen.getByLabelText("Soil moisture drying coefficient") as HTMLInputElement;
      type(input, text);
      expect(input.value).toBe(text);
      expect(screen.getByText("Use a number like 0.5 or 2e-3.")).toBeTruthy();
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(screen.queryByText(/Removed from the init/)).toBeNull();
      view.unmount();
    }
  });

  it("ends an exponent typed one character at a time on 5e-3 without a removal", () => {
    render(<Typing f={{ ...alpha, min: null, max: null }} />);
    const input = screen.getByLabelText("Soil moisture drying coefficient") as HTMLInputElement;
    for (const text of ["5", "5e", "5e-", "5e-3"]) {
      type(input, text);
      expect(input.value).toBe(text);
      expect(screen.queryByText(/Removed from the init/)).toBeNull();
    }
    expect(screen.queryByText("Use a number like 0.5 or 2e-3.")).toBeNull();
  });

  it("keeps an emptied box empty when the draft already changed the number, so the next digit is the first", () => {
    render(<Typing f={{ ...alpha, min: null, max: null, edit_as: "number", type: "dataset", current: "0.5", default: 0.5 }} />);
    const input = screen.getByLabelText("Soil moisture drying coefficient") as HTMLInputElement;
    type(input, "0.3");
    expect(input.value).toBe("0.3");
    type(input, "");
    expect(input.value).toBe("");
    type(input, "1");
    expect(input.value).toBe("1");
  });

  it("keeps the box empty after Backspace to nothing on a number the draft changed (a key the snapshot has)", () => {
    render(<Typing f={{ ...alpha, min: null, max: null }} />);
    const input = screen.getByLabelText("Soil moisture drying coefficient") as HTMLInputElement;
    type(input, "0.3");
    type(input, "");
    expect(input.value).toBe("");
    type(input, "7");
    expect(input.value).toBe("7");
  });
});

describe("an int field", () => {
  it("is typed as a whole number", () => {
    row(field("Spinup.Loops"));
    const input = screen.getByLabelText("Spin-up loops") as HTMLInputElement;
    expect(input.type).toBe("text");
    expect(input.inputMode).toBe("numeric");
  });
});

describe("an enum field", () => {
  it("is a select of the options, by their labels, on the snapshot's value", () => {
    const { onChange } = row(field("wbmParam.Infiltration"));
    const select = screen.getByLabelText("Infiltration method") as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    expect(select.value).toBe("FrAMES");
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["FrAMES", "HBV"]);
    fireEvent.change(select, { target: { value: "HBV" } });
    expect(onChange).toHaveBeenCalledWith("HBV");
  });

  it("lists a value the options do not have, so the select can show it", () => {
    row(field("wbmParam.Infiltration"), { "wbmParam.Infiltration": "other" });
    const select = screen.getByLabelText("Infiltration method") as HTMLSelectElement;
    expect(select.value).toBe("other");
  });

  it("offers a label that differs from its value", () => {
    row({
      ...field("wbmParam.Infiltration"),
      options: [
        { value: "FrAMES", label: "FrAMES (default)" },
        { value: "HBV", label: "HBV bucket model" },
      ],
    });
    expect(screen.getByRole("option", { name: "HBV bucket model" })).toBeTruthy();
  });
});

describe("a bool01 field", () => {
  it("is a switch that writes 1 and 0", () => {
    const { onChange } = row(field("wbmParam.endorheicDir"));
    const sw = screen.getByRole("switch", { name: "Endorheic directions" }) as HTMLInputElement;
    expect(sw.checked).toBe(false);
    fireEvent.click(sw);
    expect(onChange).toHaveBeenLastCalledWith("1");
  });

  it("is on for 1 and writes 0 when switched off", () => {
    const { onChange } = row(field("wbmParam.endorheicDir"), { "wbmParam.endorheicDir": "1" });
    const sw = screen.getByRole("switch", { name: "Endorheic directions" }) as HTMLInputElement;
    expect(sw.checked).toBe(true);
    fireEvent.click(sw);
    expect(onChange).toHaveBeenLastCalledWith("0");
  });
});

describe("a string field", () => {
  it("is a text input", () => {
    const { onChange } = row(field("Comment"));
    const input = screen.getByLabelText("Run description") as HTMLInputElement;
    expect(input.type).toBe("text");
    expect(input.value).toBe("Wyoming baseline");
    fireEvent.change(input, { target: { value: "Changed" } });
    expect(onChange).toHaveBeenCalledWith("Changed");
  });
});

describe("a date field", () => {
  it("is a month and a year for the spin-up, which WBM reads to the month: the start is the 1st", () => {
    const { onChange } = row(field("Spinup.Start"));
    const month = screen.getByLabelText("Spin-up start, month") as HTMLSelectElement;
    const year = screen.getByLabelText("Spin-up start, year") as HTMLInputElement;
    expect(month.value).toBe("1");
    expect(year.value).toBe("2001");
    fireEvent.change(year, { target: { value: "2002" } });
    expect(onChange).toHaveBeenLastCalledWith("2002-01-01");
    fireEvent.change(month, { target: { value: "3" } });
    expect(onChange).toHaveBeenLastCalledWith("2002-03-01");
  });

  it("writes the spin-up end as the last day of its month", () => {
    const { onChange } = row({ ...field("Spinup.Start"), path: "Spinup.End", key: "end", label: "Spin-up end", current: "2001-12-31" });
    fireEvent.change(screen.getByLabelText("Spin-up end, month"), { target: { value: "2" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.stringMatching(/^\d{4}-02-2[89]$/));
  });
});

describe("a spin-up date inside the climate data's coverage", () => {
  const range = { start: "2000-01-01", end: "2003-06-30" };
  const start = () => ({ ...field("Spinup.Start"), current: "2001-01-01" });

  it("chooses the year among the years the coverage has, and keeps its month inside it", () => {
    const view = render(<ParamFieldRow field={start()} custom={null} dateRange={range} onChange={vi.fn()} onReset={vi.fn()} />);
    const year = screen.getByLabelText("Spin-up start, year") as HTMLSelectElement;
    expect(year.tagName).toBe("SELECT");
    expect(Array.from(year.options).map((o) => o.value)).toEqual(["2000", "2001", "2002", "2003"]);
    view.unmount();
    const onChange = vi.fn();
    render(<ParamFieldRow field={{ ...start(), current: "2003-12-01" }} custom={null} dateRange={range} onChange={onChange} onReset={vi.fn()} />);
    const month = screen.getByLabelText("Spin-up start, month") as HTMLSelectElement;
    // after June 2003 there is no climate data
    expect(Array.from(month.options).filter((o) => o.disabled).map((o) => o.textContent)).toEqual([
      "July", "August", "September", "October", "November",
    ]);
    fireEvent.change(screen.getByLabelText("Spin-up start, year"), { target: { value: "2002" } });
    expect(onChange).toHaveBeenLastCalledWith("2002-12-01");
  });

  it("moves a month that the new year does not have to the nearest one it does", () => {
    const onChange = vi.fn();
    render(<ParamFieldRow field={{ ...start(), current: "2001-09-01" }} custom={null} dateRange={range} onChange={onChange} onReset={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Spin-up start, year"), { target: { value: "2003" } });
    expect(onChange).toHaveBeenLastCalledWith("2003-06-01");
  });

  it("leaves a start's first month to the end when the data begins after the 1st", () => {
    render(
      <ParamFieldRow field={{ ...start(), current: "2000-05-01" }} custom={null} dateRange={{ start: "2000-03-15", end: "2003-06-30" }} onChange={vi.fn()} onReset={vi.fn()} />
    );
    fireEvent.change(screen.getByLabelText("Spin-up start, year"), { target: { value: "2000" } });
    const month = screen.getByLabelText("Spin-up start, month") as HTMLSelectElement;
    expect(Array.from(month.options).filter((o) => o.disabled).map((o) => o.textContent)).toEqual(["January", "February", "March"]);
  });

  it("keeps an end from before its start: the years and months before it are not offered", () => {
    render(
      <ParamFieldRow
        field={{ ...start(), path: "Spinup.End", label: "Spin-up end", current: "2002-12-31" }}
        custom={null}
        dateRange={{ start: "2001-04-01", end: "2003-06-30" }}
        onChange={vi.fn()}
        onReset={vi.fn()}
      />
    );
    const year = screen.getByLabelText("Spin-up end, year") as HTMLSelectElement;
    expect(Array.from(year.options).map((o) => o.value)).toEqual(["2001", "2002", "2003"]);
    fireEvent.change(year, { target: { value: "2001" } });
    const month = screen.getByLabelText("Spin-up end, month") as HTMLSelectElement;
    expect(Array.from(month.options).filter((o) => o.disabled).map((o) => o.textContent)).toEqual(["January", "February", "March"]);
  });

  it("types the year when the coverage is not known", () => {
    row(start());
    expect((screen.getByLabelText("Spin-up start, year") as HTMLInputElement).type).toBe("number");
  });
});

describe("a dataset field that WBM also accepts as a constant number (edit_as number)", () => {
  const beta = () => field("wbmParam.groundWatBETA");

  it("is a number input, empty while the snapshot has a path, with a note about the constant", () => {
    row(beta());
    const input = screen.getByLabelText("Groundwater baseflow coefficient") as HTMLInputElement;
    expect(input.type).toBe("text");
    expect(input.value).toBe("");
    expect(screen.queryByText("Read-only")).toBeNull();
    // the snapshot's value is shown as the path text
    expect(screen.getByText(/Snapshot: \/wbm\/data_init\/groundwater\/beta\.init/)).toBeTruthy();
    expect(screen.getByText(/A number replaces the dataset with a constant everywhere/)).toBeTruthy();
    expect(screen.getByText("1/day", { selector: "span" })).toBeTruthy();
  });

  it("reports the number typed, as text", () => {
    const { onChange } = row(beta());
    fireEvent.change(screen.getByLabelText("Groundwater baseflow coefficient"), { target: { value: "0.02" } });
    expect(onChange).toHaveBeenCalledWith("0.02");
  });

  it("shows the draft's constant, and a Reset", () => {
    const { onReset } = row(beta(), { "wbmParam.groundWatBETA": "0.05" });
    expect((screen.getByLabelText("Groundwater baseflow coefficient") as HTMLInputElement).value).toBe("0.05");
    fireEvent.click(screen.getByRole("button", { name: "Reset Groundwater baseflow coefficient" }));
    expect(onReset).toHaveBeenCalled();
  });

  it("shows a snapshot's own number in the box", () => {
    row({ ...beta(), current: "0.0167" });
    expect((screen.getByLabelText("Groundwater baseflow coefficient") as HTMLInputElement).value).toBe("0.0167");
  });

  it("stays read-only when the backend says editable is false (its module is off)", () => {
    row({ ...beta(), editable: false });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("Read-only")).toBeTruthy();
  });

  it("is not a number field without edit_as: a dataset stays read-only", () => {
    row({ ...beta(), edit_as: null });
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("a field the wizard does not change", () => {
  it("shows the snapshot's value as text and has no input", () => {
    row(field("wbmParam.RhRt2"));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    // a lock with the words for a screen reader, not a pill
    const lock = screen.getByText("Read-only");
    expect(lock.className).toContain("sr-only");
    expect(lock.parentElement!.getAttribute("title")).toBe("Read-only in the wizard");
    expect(lock.parentElement!.querySelector("svg")).toBeTruthy();
    expect(screen.getAllByText("0.56").length).toBeGreaterThan(0);
  });

  it("shows a path as its file name over its directory, the whole path as the tooltip", () => {
    row(fakeParamField("MT_Precip.Primary", { type: "dataset", editable: false, current: "/wbm/data/climate/precip/merra2_prectotcorr_d.init" }));
    const name = screen.getByText("merra2_prectotcorr_d.init", { selector: "code" });
    expect(name.className).toContain("truncate");
    const box = name.parentElement!;
    expect(box.getAttribute("title")).toBe("/wbm/data/climate/precip/merra2_prectotcorr_d.init");
    expect(within(box).getByText("/wbm/data/climate/precip/")).toBeTruthy();
  });

  it("shows a value that is no path as it is, and a missing one as Not set", () => {
    row({ ...field("wbmParam.RhRt2"), current: "a/b" });
    const plain = screen.getByText("a/b", { selector: "code" });
    expect(plain.parentElement!.getAttribute("title")).toBeNull();
    cleanup();
    row({ ...field("wbmParam.RhRt2"), current: null });
    expect(screen.getByText("Not set", { selector: "code" }).className).toContain("text-muted-foreground");
  });

  it("shows every other non-scalar type the same way, and a missing value as Not set", () => {
    for (const type of ["dataset", "file", "list", "column", "block", "flag"] as const) {
      const { unmount } = row({ ...field("wbmParam.RhRt2"), type, current: type === "flag" ? null : `${type}-value` });
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getByText(type === "flag" ? "Not set" : `${type}-value`, { selector: "code" })).toBeTruthy();
      unmount();
    }
  });

  it("is read-only when the tree says editable is false, whatever its type", () => {
    row({ ...field("wbmParam.alpha"), editable: false });
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("what a row says around its control", () => {
  it("names the init key, the snapshot's value, and the help text", () => {
    row(field("wbmParam.alpha"));
    expect(screen.getByText("wbmParam.alpha")).toBeTruthy();
    expect(screen.getByText(/In this snapshot: 5/)).toBeTruthy();
    expect(screen.getByText(/larger alpha makes AET/)).toBeTruthy();
  });

  it("keeps the snapshot's value in what the control is described by", () => {
    row(field("wbmParam.alpha"));
    const described = screen.getByLabelText("Soil moisture drying coefficient").getAttribute("aria-describedby")!;
    const text = described
      .split(" ")
      .map((part) => document.getElementById(part)?.textContent ?? "")
      .join(" ");
    expect(text).toContain("In this snapshot: 5");
    expect(text).toContain("Suggested range 1–20");
    expect(text).toContain("larger alpha makes AET");
  });

  it("says what the snapshot had once the draft changes the value", () => {
    row(field("wbmParam.alpha"), { "wbmParam.alpha": "7" });
    expect(screen.getByText(/Snapshot: 5/)).toBeTruthy();
    expect(screen.queryByText(/In this snapshot/)).toBeNull();
    expect(screen.queryByText(/WBM default/)).toBeNull();
  });

  it("clamps a long help text to two lines, with More and Less, and the whole text in the page", () => {
    const doc = "A long explanation of what this does. ".repeat(6).trim();
    row({ ...field("wbmParam.alpha"), doc });
    const text = screen.getByText(doc);
    expect(text.className).toContain("line-clamp-2");
    const more = screen.getByRole("button", { name: "More" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(text.className).not.toContain("line-clamp-2");
    expect(screen.getByRole("button", { name: "Less" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("has no More for a short help text", () => {
    row(field("wbmParam.alpha"));
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
  });

  it("gives the default only when it differs, the calibration range, and the bounds", () => {
    row(field("wbmParam.alpha"));
    expect(screen.getByText(/Suggested range 1–20/)).toBeTruthy();
    expect(screen.queryByText(/WBM's default/)).toBeNull();
    cleanup();
    row({ ...field("wbmParam.alpha"), current: "6", min: 0, max: 30, unit: "-" });
    expect(screen.getByText(/WBM default: 5 -/)).toBeTruthy();
    expect(screen.getByText(/Allowed 0–30 -/)).toBeTruthy();
  });

  it("states a default when the snapshot's init lacks the key", () => {
    row(field("wbmParam.HBV_Beta"));
    expect(screen.getByText("Not in the init: WBM's default.")).toBeTruthy();
    expect(screen.queryByText(/In this snapshot/)).toBeNull();
    expect(screen.queryByText(/WBM default: 60/)).toBeNull();
  });

  it("says when it applies", () => {
    row(field("Spinup.Start"));
    expect(screen.getByText("Applies when loops > 0")).toBeTruthy();
  });

  it("has a Reset, and a mark, only when the draft changes it", () => {
    const { onReset } = row(field("wbmParam.alpha"));
    expect(screen.queryByRole("button", { name: /Reset/ })).toBeNull();
    expect(screen.queryByText("Changed")).toBeNull();
    cleanup();
    const changed = row(field("wbmParam.alpha"), { "wbmParam.alpha": "7" });
    expect(screen.getByText("Changed")).toBeTruthy();
    const reset = screen.getByRole("button", { name: "Reset Soil moisture drying coefficient" });
    expect(reset.getAttribute("title")).toBe("Back to the snapshot's value");
    expect(reset.querySelector("svg")).toBeTruthy();
    // the Reset is on the label line, not beside the number input, where its spinner is clicked
    const input = screen.getByLabelText("Soil moisture drying coefficient");
    expect(input.parentElement!.parentElement!.contains(reset)).toBe(false);
    expect(reset.parentElement).toBe(screen.getByText("Changed").parentElement);
    fireEvent.click(reset);
    expect(changed.onReset).toHaveBeenCalledTimes(1);
    expect(onReset).not.toHaveBeenCalled();
  });

  it("shows the backend's message and ties it to the control", () => {
    row(field("wbmParam.alpha"), { "wbmParam.alpha": "abc" }, "Enter a number.");
    const input = screen.getByLabelText("Soil moisture drying coefficient");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const message = screen.getByText("Enter a number.");
    expect(input.getAttribute("aria-describedby")).toContain(message.id);
  });
});

describe("the markers and the search mark", () => {
  it("tags an advanced field, and only when asked", () => {
    render(<ParamFieldRow field={field("wbmParam.maxRffStorage")} custom={null} advanced onChange={vi.fn()} onReset={vi.fn()} />);
    expect(screen.getByText("Advanced")).toBeTruthy();
    cleanup();
    row(field("wbmParam.maxRffStorage"));
    expect(screen.queryByText("Advanced")).toBeNull();
  });

  it("marks where the search text occurs in the label, whatever the case, and keeps the label's name", () => {
    const { container } = render(
      <ParamFieldRow field={field("wbmParam.alpha")} custom={null} highlight="DRYING" onChange={vi.fn()} onReset={vi.fn()} />
    );
    const marks = container.querySelectorAll("mark");
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe("drying");
    expect(screen.getByLabelText("Soil moisture drying coefficient")).toBeTruthy();
  });

  it("marks every occurrence, and reads the text as text, not a pattern", () => {
    const { container } = render(
      <ParamFieldRow field={{ ...field("wbmParam.alpha"), label: "Soil (a) soil" }} custom={null} highlight="soil" onChange={vi.fn()} onReset={vi.fn()} />
    );
    expect(Array.from(container.querySelectorAll("mark")).map((m) => m.textContent)).toEqual(["Soil", "soil"]);
    cleanup();
    const odd = render(
      <ParamFieldRow field={{ ...field("wbmParam.alpha"), label: "Soil (a) soil" }} custom={null} highlight="(a" onChange={vi.fn()} onReset={vi.fn()} />
    );
    expect(odd.container.querySelectorAll("mark")[0].textContent).toBe("(a");
    cleanup();
    const none = render(
      <ParamFieldRow field={field("wbmParam.alpha")} custom={null} highlight="" onChange={vi.fn()} onReset={vi.fn()} />
    );
    expect(none.container.querySelector("mark")).toBeNull();
  });

  it("marks a read-only label too", () => {
    const { container } = render(
      <ParamFieldRow field={field("wbmParam.RhRt2")} custom={null} highlight="release" onChange={vi.fn()} onReset={vi.fn()} />
    );
    expect(container.querySelector("mark")?.textContent).toBe("release");
  });
});

describe("a number with a calibration range", () => {
  const marks = (container: HTMLElement) => ({
    snapshot: container.querySelector('[data-mark="snapshot"]'),
    current: container.querySelector('[data-mark="current"]'),
  });

  it("draws a bar with the snapshot's tick, hidden from a screen reader, whose words are in the text", () => {
    const { container } = row(field("wbmParam.alpha"));
    const bar = container.querySelector('[aria-hidden="true"].rounded-full.bg-muted')!;
    expect(bar).toBeTruthy();
    expect(marks(container).snapshot).toBeTruthy();
    expect(marks(container).current).toBeNull();
    expect(screen.getByText(/Suggested range 1–20/)).toBeTruthy();
    expect(screen.queryByText("Outside the suggested range")).toBeNull();
  });

  it("adds the draft's value as a dot when it differs, primary while it is within the range", () => {
    const { container } = row(field("wbmParam.alpha"), { "wbmParam.alpha": "12" });
    const dot = marks(container).current!;
    expect(dot.className).toContain("bg-primary");
    expect(dot.className).not.toContain("bg-warning");
    expect(screen.queryByText("Outside the suggested range")).toBeNull();
  });

  it("turns the dot amber and says so when the value is outside the range", () => {
    const { container } = row(field("wbmParam.alpha"), { "wbmParam.alpha": "40" });
    expect(marks(container).current!.className).toContain("bg-warning");
    expect(screen.getByText("Outside the suggested range")).toBeTruthy();
  });

  it("says it when the snapshot's own value is outside", () => {
    const { container } = row({ ...field("wbmParam.alpha"), current: "50" });
    expect(marks(container).current!.className).toContain("bg-warning");
    expect(screen.getByText("Outside the suggested range")).toBeTruthy();
  });

  it("does not name the source of the range", () => {
    row(field("wbmParam.alpha"));
    expect(screen.getByText(/Suggested range 1–20/).textContent).not.toContain("Grogan");
  });

  it("has no bar without a range, for an int without one, or for a field that is not a number", () => {
    const { container } = row(field("wbmParam.maxRffStorage"));
    expect(container.querySelector("[data-mark]")).toBeNull();
    cleanup();
    const select = row({ ...field("wbmParam.Infiltration"), calibration: [1, 2] });
    expect(select.container.querySelector("[data-mark]")).toBeNull();
  });
});

describe("a dataset field the draft can copy", () => {
  const precip = fakeParamField("MT_Precip.Primary", {
    type: "dataset",
    editable: false,
    forkable: true,
    current: "/wbm/data/climate/precip/merra2_prectotcorr_d.init",
  });
  const rowWith = (f: ParamField, extra: Partial<Parameters<typeof ParamFieldRow>[0]> = {}) =>
    render(
      <ParamFieldRow
        field={f}
        custom={null}
        datasetId="snap-1"
        onChange={vi.fn()}
        onReset={vi.fn()}
        onForkChange={vi.fn()}
        {...extra}
      />
    );

  it("has Edit dataset when the tree says it can be copied and it reads a data init", () => {
    rowWith(precip);
    expect(screen.getByRole("button", { name: "Edit dataset merra2_prectotcorr_d.init" })).toBeTruthy();
    // still read-only: its value is the snapshot's, the copy is what the draft edits
    expect(screen.getByText("Read-only")).toBeTruthy();
    expect(screen.getByText("merra2_prectotcorr_d.init", { selector: "code" })).toBeTruthy();
  });

  it("has none when the tree does not say, when it holds a constant, or without the snapshot to read the original of", () => {
    rowWith({ ...precip, forkable: false });
    expect(screen.queryByRole("button", { name: /Edit dataset/ })).toBeNull();
    cleanup();
    rowWith({ ...precip, current: "0.5" });
    expect(screen.queryByRole("button", { name: /Edit dataset/ })).toBeNull();
    cleanup();
    rowWith(precip, { datasetId: undefined });
    expect(screen.queryByRole("button", { name: /Edit dataset/ })).toBeNull();
    cleanup();
    rowWith(precip, { onForkChange: undefined });
    expect(screen.queryByRole("button", { name: /Edit dataset/ })).toBeNull();
  });

  it("is marked changed, with a Reset, when it has a copy", () => {
    const onReset = vi.fn();
    rowWith(precip, { fork: { path: "MT_Precip.Primary", original: precip.current!, set: { Var_Scale: "2" } }, onReset });
    expect(screen.getByText("Changed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: `Reset ${precip.label}` }));
    expect(onReset).toHaveBeenCalled();
  });
});

describe("a column chosen from the header of a table", () => {
  const id = allFields(fakeRunoffMaskTree().groups).find((f) => f.path === "Runoff_mask.colID")!;
  const selectOptions = () =>
    Array.from((screen.getByLabelText("ID column") as HTMLSelectElement).options).map((o) => o.textContent);

  it("is disabled, with the reason under it, until the polygons are chosen", () => {
    row(id);
    const select = screen.getByLabelText("ID column") as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(selectOptions()).toEqual(["Choose the polygons first"]);
    expect(screen.getByText(/Choose the polygons first: the columns are those of the polygon attribute table/)).toBeTruthy();
    expect(screen.getByText("Required")).toBeTruthy();
  });

  it("is a select of the names in the header of the table the draft chose", () => {
    const { onChange } = row(id, { "Runoff_mask.attFile": TABLE_STATE });
    expect(selectOptions()).toEqual(["Choose a column…", ...STATE_COLUMNS]);
    expect((screen.getByLabelText("ID column") as HTMLSelectElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("ID column"), { target: { value: "red" } });
    expect(onChange).toHaveBeenCalledWith("red");
  });

  it("shows the snapshot's column of the table it reads, and one the table does not have as it is", () => {
    row({ ...id, current: "Min", column_table: TABLE_STATE });
    expect((screen.getByLabelText("ID column") as HTMLSelectElement).value).toBe("Min");
    cleanup();
    row({ ...id, current: "Id", column_table: TABLE_STATE });
    expect(selectOptions()).toContain("Id");
  });

  it("says why a table has no columns", () => {
    row(
      { ...id, table_columns: { [TABLE_OTHER]: { names: [], note: "it holds a character that is not ASCII" } } },
      { "Runoff_mask.attFile": TABLE_OTHER }
    );
    expect((screen.getByLabelText("ID column") as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getByText(/The columns of this table cannot be read: it holds a character that is not ASCII/)).toBeTruthy();
  });

  it("stays read-only where the tree does not serve the table columns", () => {
    row({ ...id, table_columns: null, editable: false, current: "Min" });
    expect(screen.queryByLabelText("ID column")).toBeNull();
    expect(screen.getByText("Read-only")).toBeTruthy();
  });
});

describe("removing a key from the init", () => {
  const maxRff = () => field("wbmParam.maxRffStorage");

  it("offers a quiet Remove from init on a scalar the snapshot sets, which reports an empty value", () => {
    const { onChange } = row({ ...maxRff(), default: 800 });
    fireEvent.click(screen.getByRole("button", { name: "Remove from init: Runoff storage limit" }));
    expect(onChange).toHaveBeenCalledWith("");
  });

  it("does not offer it where the snapshot sets nothing, where WBM requires the key, or for a dataset", () => {
    row({ ...maxRff(), current: null });
    expect(screen.queryByText("Remove from init")).toBeNull();
    cleanup();
    row({ ...maxRff(), required: true });
    expect(screen.queryByText("Remove from init")).toBeNull();
    cleanup();
    row({ ...maxRff(), type: "dataset", edit_as: "number" });
    expect(screen.queryByText("Remove from init")).toBeNull();
  });

  it("shows the default as the number's placeholder and says so, with Changed and a Reset that restores the snapshot", () => {
    const { onReset } = row({ ...maxRff(), default: 800 }, { "wbmParam.maxRffStorage": "" });
    const input = screen.getByLabelText("Runoff storage limit") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input.placeholder).toBe("800");
    expect(screen.getByText("Removed from the init: WBM's default applies.")).toBeTruthy();
    expect(screen.getByText("Snapshot: 1000 mm")).toBeTruthy();
    expect(screen.getByText("Changed")).toBeTruthy();
    expect(screen.queryByText("Remove from init")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reset Runoff storage limit" }));
    expect(onReset).toHaveBeenCalled();
  });

  it("shows the default of a switch, dimmed, and a typed value replaces the removal", () => {
    const f = { ...field("wbmParam.endorheicDir"), current: "1", default: 0 };
    const { onChange } = row(f, { "wbmParam.endorheicDir": "" });
    const sw = screen.getByRole("switch", { name: "Endorheic directions" }) as HTMLInputElement;
    expect(sw.checked).toBe(false);
    fireEvent.click(sw);
    expect(onChange).toHaveBeenLastCalledWith("1");
  });
});
