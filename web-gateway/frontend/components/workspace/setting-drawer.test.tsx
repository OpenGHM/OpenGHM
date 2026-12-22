import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SettingDrawer } from "@/components/workspace/setting-drawer";
import { SettingRow } from "@/components/workspace/setting-row";

afterEach(cleanup);

/** The drawer of a row stages its input in its own state, so it starts from the draft each time it is mounted. */
function Staged({ canApply, onApply, onClose }: { canApply: boolean; onApply: (value: string) => void; onClose: () => void }) {
  const [draft, setDraft] = useState("a");
  return (
    <SettingDrawer
      eyebrow="Climate"
      title="Thing"
      subtitle="Some.Key"
      description="What it is."
      returnTo="row-1"
      canApply={canApply}
      onApply={() => onApply(draft)}
      onClose={onClose}
    >
      <input aria-label="Value" value={draft} onChange={(e) => setDraft(e.target.value)} />
    </SettingDrawer>
  );
}

/** A row whose button opens a drawer, as the settings rows do. */
function Harness({ onApply, canApply = true }: { onApply: (value: string) => void; canApply?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <ul>
      <SettingRow id="row-1" title="Thing" value="a" action={{ label: "Edit", onClick: () => setOpen(true), expanded: open }} />
      {open && <Staged canApply={canApply} onApply={onApply} onClose={() => setOpen(false)} />}
    </ul>
  );
}

const edit = () => screen.getByRole("button", { name: "Edit Thing" });

describe("the drawer of a setting", () => {
  it("is a dialog named for the setting, with the section above it and the key and the description under it", () => {
    render(<Harness onApply={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(edit());
    const dialog = screen.getByRole("dialog", { name: "Thing" });
    expect(within(dialog).getByText("Climate")).toBeTruthy();
    expect(within(dialog).getByText("Some.Key")).toBeTruthy();
    expect(within(dialog).getByText("What it is.")).toBeTruthy();
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("changes nothing until Apply, then applies what was staged and closes", () => {
    const onApply = vi.fn();
    render(<Harness onApply={onApply} />);
    fireEvent.click(edit());
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "b" } });
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
    expect(onApply).toHaveBeenCalledExactlyOnceWith("b");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("discards what was staged with Cancel, with Escape and with the close button", async () => {
    const onApply = vi.fn();
    render(<Harness onApply={onApply} />);
    for (const close of [
      () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })),
      () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
      () => fireEvent.click(screen.getByRole("button", { name: "Close" })),
    ]) {
      fireEvent.click(edit());
      fireEvent.change(screen.getByLabelText("Value"), { target: { value: "zzz" } });
      close();
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(edit()));
    }
    expect(onApply).not.toHaveBeenCalled();
    // and what is staged starts again from the draft each time it opens
    fireEvent.click(edit());
    expect((screen.getByLabelText("Value") as HTMLInputElement).value).toBe("a");
  });

  it("keeps Apply off while nothing is staged", () => {
    render(<Harness onApply={vi.fn()} canApply={false} />);
    fireEvent.click(edit());
    expect((screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("gives focus back to the row's button after Apply too", async () => {
    render(<Harness onApply={vi.fn()} />);
    fireEvent.click(edit());
    fireEvent.click(screen.getByRole("button", { name: /^(Apply|Use this (dataset|file|region))$/ }));
    await waitFor(() => expect(document.activeElement).toBe(edit()));
  });

  it("applies on Enter in an input while Apply is allowed, and does nothing while it is not", () => {
    const onApply = vi.fn();
    const { unmount } = render(<Harness onApply={onApply} />);
    fireEvent.click(edit());
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "b" } });
    fireEvent.keyDown(screen.getByLabelText("Value"), { key: "Enter" });
    expect(onApply).toHaveBeenCalledWith("b");
    expect(screen.queryByRole("dialog")).toBeNull();
    unmount();

    const blocked = vi.fn();
    render(<Harness onApply={blocked} canApply={false} />);
    fireEvent.click(edit());
    fireEvent.keyDown(screen.getByLabelText("Value"), { key: "Enter" });
    expect(blocked).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("applies on Enter on a radio of a list of choices, and leaves the arrow keys to the list", () => {
    const onApply = vi.fn();
    render(
      <SettingDrawer title="Pick" returnTo="row-1" onApply={onApply} onClose={() => {}}>
        <div role="radiogroup" aria-label="Choice">
          <input type="radio" name="c" aria-label="One" defaultChecked />
          <input type="radio" name="c" aria-label="Two" />
        </div>
      </SettingDrawer>
    );
    fireEvent.keyDown(screen.getByLabelText("One"), { key: "ArrowDown" });
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText("One"), { key: "Enter" });
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it("opens on the checked radio of a list of choices, not the first", async () => {
    render(
      <SettingDrawer title="Pick" returnTo="row-1" onApply={() => {}} onClose={() => {}}>
        <div role="radiogroup" aria-label="Choice">
          <input type="radio" name="c" aria-label="One" />
          <input type="radio" name="c" aria-label="Two" defaultChecked />
        </div>
      </SettingDrawer>
    );
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Two")));
  });

  it("says in its footer why Apply is off when the caller gives a reason, and only while it is off", () => {
    const { rerender } = render(
      <SettingDrawer title="Pick" canApply={false} whyNot="Fix the red field." onApply={() => {}} onClose={() => {}}>
        <input aria-label="Value" />
      </SettingDrawer>
    );
    expect(screen.getByRole("status").textContent).toBe("Fix the red field.");
    rerender(
      <SettingDrawer title="Pick" canApply whyNot="Fix the red field." onApply={() => {}} onClose={() => {}}>
        <input aria-label="Value" />
      </SettingDrawer>
    );
    expect(screen.queryByText("Fix the red field.")).toBeNull();
  });

  it("leaves Enter on a button alone", () => {
    const onApply = vi.fn();
    render(<Harness onApply={onApply} />);
    fireEvent.click(edit());
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Enter" });
    expect(onApply).not.toHaveBeenCalled();
  });
});
