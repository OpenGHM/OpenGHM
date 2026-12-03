import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LeaveDraftDialog } from "@/components/workspace/leave-draft-dialog";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function dialog(props: Partial<React.ComponentProps<typeof LeaveDraftDialog>> = {}) {
  const fns = { onSave: vi.fn(), onDiscard: vi.fn(), onKeep: vi.fn() };
  render(<LeaveDraftDialog stored={false} open saving={false} {...fns} {...props} />);
  return fns;
}

describe("LeaveDraftDialog", () => {
  it("is a labelled, described alertdialog with Keep editing, Discard changes and Save as draft", () => {
    dialog();
    const d = screen.getByRole("alertdialog", { name: "Leave without saving?" });
    expect(d.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep editing" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discard changes" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save as draft" })).toBeTruthy();
    expect(d.textContent).toContain("This snapshot draft is not saved yet.");
  });

  it("says Save draft for a stored draft", () => {
    dialog({ stored: true });
    expect(screen.getByRole("button", { name: "Save draft" })).toBeTruthy();
    expect(screen.getByRole("alertdialog").textContent).toContain("This draft has changes that are not saved.");
  });

  it("Save as draft and Discard changes call their own handler", () => {
    const fns = dialog();
    fireEvent.click(screen.getByRole("button", { name: "Save as draft" }));
    expect(fns.onSave).toHaveBeenCalledTimes(1);
    // The dialog stays open until the save has answered.
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(fns.onKeep).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(fns.onDiscard).toHaveBeenCalledTimes(1);
  });

  it("Keep editing calls onKeep", () => {
    const fns = dialog();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(fns.onKeep).toHaveBeenCalledTimes(1);
  });

  it("stays open while saving, with every button off, and Escape does not leave", () => {
    const fns = dialog({ saving: true });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Saving…" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Keep editing" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(fns.onKeep).not.toHaveBeenCalled();
  });

  it("Escape keeps editing", () => {
    const fns = dialog();
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(fns.onKeep).toHaveBeenCalledTimes(1);
    expect(fns.onSave).not.toHaveBeenCalled();
    expect(fns.onDiscard).not.toHaveBeenCalled();
  });
});
