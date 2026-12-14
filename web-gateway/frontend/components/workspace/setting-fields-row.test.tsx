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
