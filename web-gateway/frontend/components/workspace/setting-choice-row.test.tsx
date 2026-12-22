import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ChoiceSettingRow } from "@/components/workspace/setting-choice-row";
import { RowNotesProvider, warningsByPath } from "@/components/workspace/row-notes";
import { fakeParamField } from "@/lib/workspace/fixtures";

afterEach(cleanup);

const PET = fakeParamField("PET", {
  label: "PET method",
  type: "enum",
  current: "Hamon",
  default: "Hamon",
  doc: "Potential evapotranspiration method. Penman-Monteith and FAO-56 need wind and humidity data.",
  options: [
    { value: "Hamon", label: "Hamon" },
    { value: "Penman-Monteith", label: "Penman-Monteith" },
    { value: "FAO-56", label: "FAO-56" },
  ],
});

function choice(props: Partial<React.ComponentProps<typeof ChoiceSettingRow>> = {}) {
  const onApply = vi.fn();
  const onReset = vi.fn();
  render(
    <ul>
      <ChoiceSettingRow
        title="Evapotranspiration method"
        eyebrow="Climate"
        field={PET}
        custom={null}
        fromCode={false}
        onApply={onApply}
        onReset={onReset}
        {...props}
      />
    </ul>
  );
  return { onApply, onReset };
}

const open = () => fireEvent.click(screen.getByRole("button", { name: "Change Evapotranspiration method" }));
const radio = (name: string) => screen.getByRole("radio", { name: new RegExp(name) }) as HTMLInputElement;

describe("a choice row", () => {
  it("says the option in force and that it is WBM's default", () => {
    choice();
    const li = screen.getByRole("listitem");
    expect(within(li).getByText("Hamon")).toBeTruthy();
    expect(within(li).getByText("WBM's default")).toBeTruthy();
    expect(within(li).queryByText(/^was /)).toBeNull();
    expect(within(li).queryByRole("button", { name: /^Reset/ })).toBeNull();
  });

  it("says a changed option, what the snapshot had and what WBM's default is, with a Reset", () => {
    const { onReset } = choice({ custom: { PET: "FAO-56" } });
    const li = screen.getByRole("listitem");
    expect(within(li).getByText("FAO-56")).toBeTruthy();
    expect(within(li).getByText("was Hamon")).toBeTruthy();
    expect(within(li).getByText("WBM's default is Hamon")).toBeTruthy();
    fireEvent.click(within(li).getByRole("button", { name: "Reset Evapotranspiration method" }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("reads WBM's default for a key the snapshot does not set, and offers no was for a draft from a code version", () => {
    choice({ field: { ...PET, current: null }, fromCode: true, custom: { PET: "FAO-56" } });
    const li = screen.getByRole("listitem");
    expect(within(li).getByText("FAO-56")).toBeTruthy();
    expect(within(li).queryByText(/^was /)).toBeNull();
    cleanup();
    choice({ field: { ...PET, current: null } });
    expect(within(screen.getByRole("listitem")).getByText("WBM's default")).toBeTruthy();
  });

  it("opens a drawer of radio cards with the option in force selected, WBM's default and the snapshot's marked", () => {
    choice({ custom: { PET: "FAO-56" } });
    open();
    const dialog = screen.getByRole("dialog", { name: "Evapotranspiration method" });
    expect(within(dialog).getByText("Climate")).toBeTruthy();
    expect(within(dialog).getByText("PET")).toBeTruthy();
    expect(within(dialog).getByText(/Potential evapotranspiration method/)).toBeTruthy();
    expect(within(dialog).getByRole("radiogroup", { name: "Evapotranspiration method" })).toBeTruthy();
    expect(within(dialog).getAllByRole("radio")).toHaveLength(3);
    expect(radio("FAO-56").checked).toBe(true);
    expect(radio("Hamon").closest("label")!.textContent).toContain("WBM's default");
    expect(radio("Hamon").closest("label")!.textContent).toContain("In this snapshot");
  });

  it("stages the choice and writes it on Apply, which is off until the choice changes", () => {
    const { onApply } = choice();
    open();
    const apply = screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    fireEvent.click(radio("Penman-Monteith"));
    expect(onApply).not.toHaveBeenCalled();
    expect(apply.disabled).toBe(false);
    fireEvent.click(radio("Hamon"));
    expect(apply.disabled).toBe(true);
    fireEvent.click(radio("Penman-Monteith"));
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledExactlyOnceWith("Penman-Monteith");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("discards the choice with Cancel", () => {
    const { onApply } = choice();
    open();
    fireEvent.click(radio("FAO-56"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onApply).not.toHaveBeenCalled();
    open();
    expect(radio("Hamon").checked).toBe(true);
  });

  it("lists a value the init holds that is none of the options, so it can be seen and left", () => {
    choice({ custom: { PET: "Priestley" } });
    open();
    expect(radio("Priestley").checked).toBe(true);
    expect(screen.getAllByRole("radio")).toHaveLength(4);
  });

  it("draws no row for a field with a lone option and nothing changed, and white cards for the options", () => {
    const lone = fakeParamField("PET", { type: "enum", current: "Hamon", default: "Hamon", options: [{ value: "Hamon", label: "Hamon" }] });
    const { unmount } = render(
      <ul>
        <ChoiceSettingRow title="Evapotranspiration method" field={lone} custom={null} fromCode={false} onApply={vi.fn()} onReset={vi.fn()} />
      </ul>
    );
    expect(screen.queryByRole("listitem")).toBeNull();
    unmount();
    choice();
    open();
    expect(radio("FAO-56").closest("label")!.className).toContain("bg-card");
    expect(radio("Hamon").closest("label")!.className).toContain("bg-card");
  });

  it("shows what the backend said about it", () => {
    choice({ error: "PET must be one of the options." });
    expect(screen.getByText("PET must be one of the options.").className).toContain("text-destructive");
  });
});

describe("a choice row and the warnings of the checks", () => {
  it("says a warning about its own key under its value, in the warning colour, and nothing for another key", () => {
    const notes = warningsByPath([
      { rule: "muskingum_fallback_22", level: "warn", message: "WBM 22.1.1 does not run Muskingum routing together with Irrigation: it uses LRR routing instead.", paths: ["PET", "Irrigation"] },
      { rule: "muskingum_note", level: "info", message: "Muskingum suits coarse grids only.", paths: ["PET"] },
      { rule: "other", level: "warn", message: "About another key.", paths: ["Elsewhere"] },
    ]);
    render(
      <ul>
        <RowNotesProvider value={notes}>
          <ChoiceSettingRow title="Evapotranspiration method" field={PET} custom={null} fromCode={false} onApply={() => {}} onReset={() => {}} />
        </RowNotesProvider>
      </ul>
    );
    expect(screen.getByText(/does not run Muskingum routing together with Irrigation/)).toBeTruthy();
    expect(screen.queryByText(/coarse grids/)).toBeNull();
    expect(screen.queryByText(/another key/)).toBeNull();
  });
});
