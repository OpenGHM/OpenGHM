import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FieldsDrawer } from "@/components/workspace/setting-fields-row";
import { allFields, type ParamField } from "@/lib/workspace/model-parameters";
import { fakeModelParameters } from "@/lib/workspace/fixtures";

vi.mock("@/lib/repository/actions", () => ({ fetchDatasetInit: vi.fn(), fetchDatasetCoverage: vi.fn() }));

afterEach(cleanup);

const loops = allFields(fakeModelParameters().groups).find((f) => f.path === "Spinup.Loops")!;

function drawer(field: ParamField) {
  const onApply = vi.fn();
  render(
    <FieldsDrawer
      id="d"
      title="Spin-up"
      parent=""
      fields={[field]}
      tree={null}
      custom={null}
      forks={null}
      datasetId="x"
      errors={{}}
      onApply={onApply}
      onClose={() => {}}
    />,
  );
  return onApply;
}

describe("the fields drawer's Apply", () => {
  it("stays off while a number is outside its range or a fraction in an int, and comes on when it is fixed", () => {
    const onApply = drawer({ ...loops, current: "1", min: 0, max: 5 });
    const input = screen.getByLabelText("Spin-up loops");
    const apply = screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement;
    fireEvent.change(input, { target: { value: "9" } });
    expect(screen.getByText("Must be between 0 and 5.")).toBeTruthy();
    expect(apply.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "2.5" } });
    expect(screen.getByText("Use a whole number.")).toBeTruthy();
    expect(apply.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "3" } });
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith({ "Spinup.Loops": "3" });
  });
});

describe("the fields drawer on text that is not a number", () => {
  const alpha = allFields(fakeModelParameters().groups).find((f) => f.path === "wbmParam.alpha")!;
  // a dataset a person may also give a number (Irrigation.ExtraCoeff, infiltrFrac, groundWatBETA, RhRt2)
  const either: ParamField = {
    ...alpha,
    path: "Irrigation.ExtraCoeff",
    label: "Withdrawal factor outside aquifers",
    type: "dataset",
    edit_as: "number",
    min: 0,
    max: 1,
    min_exclusive: false,
    current: "/wbm/data_init/a.init",
    candidates: null,
  };

  it("holds Apply and says why for text in the number box of a dataset-or-number field", () => {
    const onApply = drawer(either);
    const box = screen.getByLabelText(/Withdrawal factor outside aquifers/);
    const apply = screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement;
    for (const text of ["abc", "1,5"]) {
      fireEvent.change(box, { target: { value: text } });
      expect(screen.getByText("Use a number like 0.5 or 2e-3."), text).toBeTruthy();
      expect(apply.disabled, text).toBe(true);
    }
    fireEvent.change(box, { target: { value: "3" } });
    expect(screen.getByText("Must be between 0 and 1.")).toBeTruthy();
    expect(apply.disabled).toBe(true);
    fireEvent.change(box, { target: { value: " 0.5 " } });
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith({ "Irrigation.ExtraCoeff": "0.5" });
  });

  it("says a number too large to hold is, and keeps Apply off", () => {
    drawer({ ...alpha, current: "5", min: 0, min_exclusive: true });
    fireEvent.change(screen.getByLabelText("Soil moisture drying coefficient"), { target: { value: "1e400" } });
    expect(screen.getByText("The number is too large.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("takes a number with spaces around it as the number", () => {
    const onApply = drawer({ ...alpha, current: "5", min: 0, min_exclusive: true });
    fireEvent.change(screen.getByLabelText("Soil moisture drying coefficient"), { target: { value: "  3  " } });
    expect(screen.queryByText(/Use a number/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApply).toHaveBeenCalledWith({ "wbmParam.alpha": "3" });
  });

  it("lets Remove from init (an empty box) be applied: WBM's default applies, and the box is not called invalid", () => {
    const onApply = drawer({ ...loops, current: "1", min: 0, max: 5, required: false });
    fireEvent.click(screen.getByRole("button", { name: "Remove from init: Spin-up loops" }));
    expect(screen.getByText(/Removed from the init/)).toBeTruthy();
    expect(screen.queryByText(/Enter the number of spin-up loops/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApply).toHaveBeenCalledWith({ "Spinup.Loops": "" });
  });
});

describe("a disabled Apply says why", () => {
  const alpha = allFields(fakeModelParameters().groups).find((f) => f.path === "wbmParam.alpha")!;
  const either: ParamField = {
    ...alpha,
    path: "wbmParam.infiltrFrac",
    label: "Groundwater infiltration fraction",
    type: "dataset",
    edit_as: "number",
    min: 0,
    max: 1,
    current: "/wbm/data_init/a.init",
    candidates: null,
  };

  it("says in the footer that a number too large to hold is why Apply is off, for a plain number and a dataset-or-number", () => {
    drawer({ ...alpha, current: "5", min: 0, min_exclusive: true });
    fireEvent.change(screen.getByLabelText("Soil moisture drying coefficient"), { target: { value: "1e400" } });
    expect(screen.getByText("The number is too large.")).toBeTruthy();
    expect(screen.getByText(/Apply is off until the field marked in red is fixed/)).toBeTruthy();
    cleanup();
    drawer(either);
    fireEvent.change(screen.getByLabelText(/Groundwater infiltration fraction/), { target: { value: "1e400" } });
    expect(screen.getByText("The number is too large.")).toBeTruthy();
    expect(screen.getByText(/Apply is off until the field marked in red is fixed/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("says an emptied dataset-or-number box leaves nothing to apply", () => {
    drawer(either);
    const box = screen.getByLabelText(/Groundwater infiltration fraction/);
    fireEvent.change(box, { target: { value: "0.4" } });
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(box, { target: { value: "" } });
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/an empty box keeps the dataset it had/)).toBeTruthy();
  });
});
