import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { SettingsSearch } from "@/components/workspace/settings-search";
import { fakeModelParameters } from "@/lib/workspace/fixtures";
import { buildSearchIndex, type SearchEntry } from "@/lib/workspace/settings-search";

afterEach(cleanup);

const INDEX = buildSearchIndex(fakeModelParameters());

function Host({ onPick }: { onPick: (entry: SearchEntry) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open search
      </button>
      <SettingsSearch open={open} onOpenChange={setOpen} index={INDEX} onPick={onPick} />
    </>
  );
}

function opened() {
  const onPick = vi.fn();
  render(<Host onPick={onPick} />);
  fireEvent.click(screen.getByRole("button", { name: "Open search" }));
  const box = screen.getByRole("combobox", { name: "Search settings or init keys" });
  return { onPick, box };
}

describe("SettingsSearch", () => {
  it("is a dialog with a labelled box that has focus, and a hint before anything is typed", () => {
    const { box } = opened();
    expect(screen.getByRole("dialog", { name: "Search settings or init keys" })).toBeTruthy();
    expect(document.activeElement).toBe(box);
    expect(screen.getByText(/for example precipitation/)).toBeTruthy();
  });

  it("lists what a query finds under the names of the sections, with the init key", () => {
    const { box } = opened();
    fireEvent.change(box, { target: { value: "alpha" } });
    const list = screen.getByRole("listbox", { name: "Results" });
    const group = within(list).getByRole("group", { name: "Model parameters" });
    const option = within(group).getByRole("option", { name: /Soil moisture drying coefficient/ });
    expect(option.textContent).toContain("wbmParam.alpha");
    expect(option.textContent).toContain("Coefficient");
  });

  it("says nothing matches", () => {
    const { box } = opened();
    fireEvent.change(box, { target: { value: "zzzz" } });
    expect(screen.getByText(/Nothing matches/)).toBeTruthy();
  });

  it("has no empty listbox (a listbox needs options) before anything is typed or when nothing matches", () => {
    const { box } = opened();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box.getAttribute("aria-expanded")).toBe("false");
    expect(box.getAttribute("aria-controls")).toBeNull();
    fireEvent.change(box, { target: { value: "zzzz" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(box, { target: { value: "alpha" } });
    expect(box.getAttribute("aria-expanded")).toBe("true");
    expect(box.getAttribute("aria-controls")).toBe(screen.getByRole("listbox").id);
  });

  it("marks the first result and moves the mark with the arrow keys, wrapping", () => {
    const { box } = opened();
    fireEvent.change(box, { target: { value: "coefficient" } });
    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(1);
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    expect(box.getAttribute("aria-activedescendant")).toBe(options[0]!.id);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    const all = screen.getAllByRole("option");
    expect(all[all.length - 1]!.getAttribute("aria-selected")).toBe("true");
  });

  it("closes on Escape without picking anything", () => {
    const { box, onPick } = opened();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("closes on Enter and hands the marked result over once it has closed", async () => {
    const { box, onPick } = opened();
    fireEvent.change(box, { target: { value: "wbmParam.alpha" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await vi.waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(onPick.mock.calls[0]![0].keys).toEqual(["wbmParam.alpha"]);
  });

  it("picks with a click as well", async () => {
    const { box, onPick } = opened();
    fireEvent.change(box, { target: { value: "wbmParam.alpha" } });
    fireEvent.click(screen.getByRole("option", { name: /Soil moisture drying coefficient/ }));
    await vi.waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
  });

  it("starts empty each time it opens", () => {
    const { box } = opened();
    fireEvent.change(box, { target: { value: "alpha" } });
    fireEvent.keyDown(box, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Open search" }));
    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("");
  });
});
