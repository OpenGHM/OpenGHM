import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { LeaveDraftDialog } from "@/components/workspace/leave-draft-dialog";
import { SettingsSearch } from "@/components/workspace/settings-search";
import { fakeModelParameters } from "@/lib/workspace/fixtures";
import { buildSearchIndex } from "@/lib/workspace/settings-search";

afterEach(cleanup);

/** A dialog opened from state, with no Radix Trigger, as the wizard's and the admin pages' are. */
function Controlled({ removeOpenerOnOpen = false, onCloseAutoFocus }: { removeOpenerOnOpen?: boolean; onCloseAutoFocus?: (e: Event) => void }) {
  const [open, setOpen] = useState(false);
  const [gone, setGone] = useState(false);
  return (
    <>
      {!gone && (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            if (removeOpenerOnOpen) setGone(true);
          }}
        >
          Opener
        </button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Text</DialogDescription>
          <button type="button">Inside</button>
        </DialogContent>
      </Dialog>
    </>
  );
}

const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

describe("a dialog opened from state gives focus back when it closes", () => {
  it("Dialog: to the control that had focus", async () => {
    render(<Controlled />);
    const opener = screen.getByRole("button", { name: "Opener" });
    act(() => opener.focus());
    fireEvent.click(opener);
    expect(document.activeElement).not.toBe(opener);
    escape();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("Dialog: to the control that was pressed, when the browser did not focus it (Safari)", async () => {
    render(<Controlled />);
    const opener = screen.getByRole("button", { name: "Opener" });
    fireEvent.pointerDown(opener);
    fireEvent.click(opener);
    escape();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("AlertDialog: to the control that had focus", async () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Opener
          </button>
          <AlertDialog open={open} onOpenChange={setOpen}>
            <AlertDialogContent>
              <AlertDialogTitle>Sure?</AlertDialogTitle>
              <AlertDialogDescription>Text</AlertDialogDescription>
              <AlertDialogCancel>No</AlertDialogCancel>
              <AlertDialogAction>Yes</AlertDialogAction>
            </AlertDialogContent>
          </AlertDialog>
        </>
      );
    }
    render(<Host />);
    const opener = screen.getByRole("button", { name: "Opener" });
    act(() => opener.focus());
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("leaves a dialog that handled the event itself alone", async () => {
    const mine = vi.fn((e: Event) => e.preventDefault());
    render(<Controlled onCloseAutoFocus={mine} />);
    const opener = screen.getByRole("button", { name: "Opener" });
    act(() => opener.focus());
    fireEvent.click(opener);
    escape();
    await waitFor(() => expect(mine).toHaveBeenCalled());
    expect(document.activeElement).not.toBe(opener);
  });

  it("takes no focus, and does not throw, when the control has left the page", async () => {
    render(<Controlled removeOpenerOnOpen />);
    const opener = screen.getByRole("button", { name: "Opener" });
    act(() => opener.focus());
    fireEvent.click(opener);
    escape();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(opener.isConnected).toBe(false);
    expect(document.activeElement).not.toBe(opener);
  });

  it("still returns to a Radix Trigger", async () => {
    render(
      <Dialog>
        <DialogTrigger>Open it</DialogTrigger>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Text</DialogDescription>
        </DialogContent>
      </Dialog>
    );
    const trigger = screen.getByRole("button", { name: "Open it" });
    act(() => trigger.focus());
    fireEvent.click(trigger);
    escape();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe("the wizard's controlled dialogs", () => {
  it("the leave dialog returns focus to the link that asked, when the person keeps editing", async () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <a href="/somewhere" onClick={(e) => (e.preventDefault(), setOpen(true))}>
            Snapshot drafts
          </a>
          <LeaveDraftDialog stored open={open} saving={false} onSave={vi.fn()} onDiscard={vi.fn()} onKeep={() => setOpen(false)} />
        </>
      );
    }
    render(<Host />);
    const link = screen.getByRole("link", { name: "Snapshot drafts" });
    act(() => link.focus());
    fireEvent.click(link);
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(link));
  });

  it("the settings search returns focus to its button when it is closed with Escape", async () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open search
          </button>
          <SettingsSearch open={open} onOpenChange={setOpen} index={buildSearchIndex(fakeModelParameters())} onPick={vi.fn()} />
        </>
      );
    }
    render(<Host />);
    const button = screen.getByRole("button", { name: "Open search" });
    act(() => button.focus());
    fireEvent.click(button);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});
