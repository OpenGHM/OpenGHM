import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@/components/landing/header", () => ({ Header: () => null }));

import { DraftHero, crumbName, tabId, tabPanelId } from "@/components/workspace/draft-hero";
import { WizardHelpProvider } from "@/components/workspace/wizard-help-context";

afterEach(cleanup);

const SOURCE = { kind: "snapshot", id: "snap-1", title: "Fake Snapshot", href: "/repository/snap-1" } as const;

function hero(props: Partial<React.ComponentProps<typeof DraftHero>> = {}) {
  const onTabChange = vi.fn();
  render(
    <WizardHelpProvider step="region_period" facts={{}}>
      <DraftHero
        name="My run"
        isNew={false}
        source={SOURCE}
        wbmVersion="23.9.0"
        actions={<button type="button">Save draft</button>}
        tab="settings"
        changes={2}
        onTabChange={onTabChange}
        {...props}
      />
    </WizardHelpProvider>
  );
  return { onTabChange };
}

describe("DraftHero", () => {
  it("has the breadcrumb and the name as the page's title", () => {
    hero();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("My run");
    expect(screen.getByRole("navigation", { name: "Breadcrumb" }).textContent).toContain("My run");
  });

  it("cuts a very long name with an ellipsis in the breadcrumb, and keeps all of it in the title", () => {
    const long = "L".repeat(300);
    expect(crumbName(long)).toBe(`${"L".repeat(60)}…`);
    expect(crumbName("My run")).toBe("My run");
    hero({ name: long });
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" }).textContent!;
    expect(crumbs.length).toBeLessThan(100);
    expect(crumbs).toContain("…");
  });

  it("gives the title the band's whole width: the buttons are not beside it", () => {
    hero();
    const title = screen.getByRole("heading", { level: 1 });
    expect(title.parentElement?.contains(screen.getByRole("button", { name: "Save draft" }))).toBe(true);
    // the row of the buttons is under the title, not a sibling column that narrows it
    expect(title.nextElementSibling?.contains(screen.getByRole("button", { name: "Save draft" }))).toBe(true);
    expect(title.parentElement?.firstElementChild).toBe(title);
  });

  it("says what it is based on, linked, and the WBM version", () => {
    hero();
    const link = screen.getByRole("link", { name: "Based on Fake Snapshot" });
    expect(link.getAttribute("href")).toBe("/repository/snap-1");
    expect(screen.getByText("WBM 23.9.0")).toBeTruthy();
  });

  it("leaves the version out when it is not known, and does not link a basis that has no page", () => {
    hero({ wbmVersion: null, source: { kind: "code", id: "23.9.0", title: "WBM 23.9.0", href: null } });
    expect(screen.queryByText(/^WBM 23\.9\.0$/, { selector: "span.shrink-0" })).toBeNull();
    expect(screen.queryByRole("link", { name: /Based on/ })).toBeNull();
  });

  it("says Not saved for a draft nobody has saved, and shows the Editing badge for a stored one", () => {
    hero({ isNew: true });
    expect(screen.getByText("Not saved")).toBeTruthy();
    expect(screen.queryByText("Editing")).toBeNull();
    cleanup();
    hero();
    expect(screen.queryByText("Not saved")).toBeNull();
    expect(screen.getByText("Editing")).toBeTruthy();
  });

  it("has the actions it is given, and a Help button", () => {
    hero();
    expect(screen.getByRole("button", { name: "Save draft" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Help" }).className).not.toContain("xl:hidden");
  });
});

describe("DraftHero: the tabs", () => {
  it("are Settings, Changes with the count and Init file, the selected one marked", () => {
    hero();
    const tabs = within(screen.getByRole("tablist", { name: "Draft views" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Settings", "Changes(2)", "Init file"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(tabs.map((t) => t.getAttribute("aria-controls"))).toEqual([
      tabPanelId("settings"),
      tabPanelId("changes"),
      tabPanelId("init"),
    ]);
    expect(tabs.map((t) => t.id)).toEqual([tabId("settings"), tabId("changes"), tabId("init")]);
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
  });

  it("change on a click", () => {
    const { onTabChange } = hero();
    fireEvent.click(screen.getByRole("tab", { name: /Changes/ }));
    expect(onTabChange).toHaveBeenCalledWith("changes");
    fireEvent.click(screen.getByRole("tab", { name: /Init file/ }));
    expect(onTabChange).toHaveBeenLastCalledWith("init");
  });

  it("move with the arrow keys, Home and End, wrap round, and take focus with them", () => {
    const { onTabChange } = hero({ tab: "changes" });
    const list = screen.getByRole("tablist");
    fireEvent.keyDown(list, { key: "ArrowRight" });
    expect(onTabChange).toHaveBeenLastCalledWith("init");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /Init file/ }));
    fireEvent.keyDown(list, { key: "ArrowLeft" });
    expect(onTabChange).toHaveBeenLastCalledWith("settings");
    fireEvent.keyDown(list, { key: "Home" });
    expect(onTabChange).toHaveBeenLastCalledWith("settings");
    fireEvent.keyDown(list, { key: "End" });
    expect(onTabChange).toHaveBeenLastCalledWith("init");
    onTabChange.mockClear();
    fireEvent.keyDown(list, { key: "a" });
    expect(onTabChange).not.toHaveBeenCalled();
  });

  it("wrap from the last tab to the first and back", () => {
    const { onTabChange } = hero({ tab: "init" });
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowRight" });
    expect(onTabChange).toHaveBeenLastCalledWith("settings");
    cleanup();
    const again = hero({ tab: "settings" });
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowLeft" });
    expect(again.onTabChange).toHaveBeenLastCalledWith("init");
  });
});

describe("DraftHero: the search button", () => {
  it("is there when the page can search, with the shortcut, and opens it", () => {
    const onSearch = vi.fn();
    hero({ onSearch });
    const button = screen.getByRole("button", { name: /Search settings or init keys/ });
    expect(button.textContent).toMatch(/⌘K|Ctrl K/);
    expect(button.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
    fireEvent.click(button);
    expect(onSearch).toHaveBeenCalledTimes(1);
  });

  it("is left out when there is nothing to search", () => {
    hero();
    expect(screen.queryByRole("button", { name: /Search settings/ })).toBeNull();
  });
});

describe("DraftHero: renaming in the band", () => {
  function renaming(name = "My run") {
    const onRename = vi.fn();
    hero({ rawName: name, onRename });
    return { onRename };
  }

  it("has no pencil without a way to rename", () => {
    hero();
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  });

  it("turns the title into a box with the name, and gives each keystroke to onRename", () => {
    const { onRename } = renaming();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const box = screen.getByRole("textbox", { name: "Name of the snapshot draft" });
    expect((box as HTMLInputElement).value).toBe("My run");
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: "My run 2" } });
    expect(onRename).toHaveBeenCalledWith("My run 2");
  });

  it("says a name that is as long as a name may be is cut there", () => {
    renaming("x".repeat(300));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(screen.getByText(/at most 300 characters/)).toBeTruthy();
  });

  it("keeps the name on Enter and returns focus to the pencil", async () => {
    renaming();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(screen.queryByRole("textbox")).toBeNull();
    await Promise.resolve();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename" }));
  });

  it("puts the old name back on Escape", () => {
    const { onRename } = renaming();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Other" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(onRename).toHaveBeenLastCalledWith("My run");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("says what an empty name is for, as the Run panel does", () => {
    renaming("");
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(screen.getByRole("textbox").getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByText("Add a name so you can find this snapshot draft later.")).toBeTruthy();
  });
});

describe("DraftHero: a name or description the server refused", () => {
  it("says why the name is not saved, without the validator's prefix, and ties it to the box", () => {
    hero({
      rawName: "a\tb",
      onRename: vi.fn(),
      nameError: "Value error, about.name must not contain control characters",
    });
    expect(screen.getByRole("alert").textContent).toBe("about.name must not contain control characters");
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const box = screen.getByRole("textbox");
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").id).toBe(box.getAttribute("aria-describedby")?.split(" ")[0]);
  });

  it("marks the pencil as the name's control, so that the Couldn't save link lands on it", () => {
    hero({ rawName: "x", onRename: vi.fn(), nameError: "no" });
    expect(screen.getByRole("button", { name: "Rename" }).getAttribute("data-draft-field")).toBe("name");
  });

  it("says why the description is not saved", () => {
    hero({
      rawDescription: "x",
      onDescriptionChange: vi.fn(),
      descriptionError: "Value error, about.description must not contain control characters",
    });
    expect(screen.getByRole("alert").textContent).toBe("about.description must not contain control characters");
    expect(screen.getByRole("button", { name: "Edit description" }).getAttribute("data-draft-field")).toBe("description");
  });

  it("keeps a long description to six lines in the band, and the pencil opens all of it", () => {
    const long = "z".repeat(100000);
    hero({ rawDescription: long, onDescriptionChange: vi.fn() });
    expect(screen.getByText(long).className).toContain("line-clamp-6");
    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(long);
  });

  it("shows nothing when nothing was refused", () => {
    hero({ rawName: "x", onRename: vi.fn(), rawDescription: "y", onDescriptionChange: vi.fn() });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
