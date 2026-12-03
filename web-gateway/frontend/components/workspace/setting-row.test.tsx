import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SettingRow, SettingsCard, findSettingAction } from "@/components/workspace/setting-row";

afterEach(cleanup);

function row(props: Partial<React.ComponentProps<typeof SettingRow>> = {}) {
  const onClick = vi.fn();
  const onReset = vi.fn();
  render(
    <SettingsCard label="Climate settings">
      <SettingRow
        id="MT_Precip.Primary"
        title="Precipitation"
        value="MERRA2 Total Surface Precipitation"
        meta="Daily · mm/day · covers 2000–2015"
        action={{ label: "Change", onClick }}
        {...props}
      />
    </SettingsCard>
  );
  return { onClick, onReset };
}

describe("a setting row", () => {
  it("says its title, its value and its small line, and has one button named for both", () => {
    const { onClick } = row();
    const li = screen.getByRole("listitem");
    expect(within(li).getByText("Precipitation")).toBeTruthy();
    expect(within(li).getByText("MERRA2 Total Surface Precipitation")).toBeTruthy();
    expect(within(li).getByText("Daily · mm/day · covers 2000–2015")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Change Precipitation" });
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("is a list named for its section", () => {
    row();
    expect(screen.getByRole("list", { name: "Climate settings" })).toBeTruthy();
  });

  it("says what the snapshot had once the draft changed it, with a Reset that takes it back", () => {
    const onReset = vi.fn();
    row({ was: "Old precipitation", changed: true, onReset });
    expect(screen.getByText("was Old precipitation")).toBeTruthy();
    // the chip says it: no second "Changed" beside the title
    expect(screen.queryByText("Changed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reset Precipitation" }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("says Changed when it cannot say what was", () => {
    row({ changed: true });
    expect(screen.getByText("Changed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Reset/ })).toBeNull();
  });

  it("puts the Required mark where the value goes, with its hint, and makes Choose the primary action", () => {
    row({ state: "required", requiredHint: "Daily or monthly, in mm.", action: { label: "Choose", onClick: vi.fn(), primary: true } });
    const li = screen.getByRole("listitem");
    expect(within(li).getByText("Required")).toBeTruthy();
    expect(within(li).getByText("Daily or monthly, in mm.")).toBeTruthy();
    expect(within(li).queryByText("MERRA2 Total Surface Precipitation")).toBeNull();
    expect(screen.getByRole("button", { name: "Choose Precipitation" }).className).toContain("bg-primary");
  });

  it("is Locked with its reason and no button", () => {
    row({ state: "locked", lockedReason: "Needs the climate data first.", action: null });
    const li = screen.getByRole("listitem");
    expect(within(li).getByText("Locked")).toBeTruthy();
    expect(within(li).getByText("Needs the climate data first.")).toBeTruthy();
    expect(within(li).queryByRole("button")).toBeNull();
  });

  it("shows a warning, a note and an error, each in its own colour, and none of its left edge", () => {
    row({ warning: "Climate A is no longer an input.", note: "Builds its own spool.", error: "Choose a dataset." });
    const li = screen.getByRole("listitem");
    expect(within(li).getByText("Climate A is no longer an input.").className).toContain("text-warning");
    expect(within(li).getByText("Builds its own spool.").getAttribute("role")).toBe("status");
    expect(within(li).getByText("Choose a dataset.").className).toContain("text-destructive");
    expect(li.className).not.toMatch(/border-l|inset_2px/);
  });

  it("names its button so a drawer can give focus back, and an Edit link can open it", () => {
    row({ action: { label: "Edit", onClick: vi.fn(), reveals: ["start", "end"], expanded: true } });
    const button = screen.getByRole("button", { name: "Edit Precipitation" });
    expect(findSettingAction("MT_Precip.Primary")).toBe(button);
    expect(findSettingAction("nothing")).toBeNull();
    expect(button.getAttribute("data-draft-reveals")).toBe("start end");
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });

  it("puts another control after its button, and strikes its title through for a process that is switched off", () => {
    row({ trailing: <button type="button">Switch off</button>, struck: true });
    const li = screen.getByRole("listitem");
    const buttons = within(li).getAllByRole("button").map((b) => b.textContent);
    expect(buttons).toEqual(["Change", "Switch off"]);
    expect(within(li).getByText("Precipitation").className).toContain("line-through");
  });

  it("does not strike its title through otherwise, and needs no button to have a trailing control", () => {
    row({ action: null, trailing: <button type="button">Undo</button> });
    expect(screen.getByText("Precipitation").className).not.toContain("line-through");
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });
});
