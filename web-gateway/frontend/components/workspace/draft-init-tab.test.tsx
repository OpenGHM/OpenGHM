import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { InitPreview } from "@/lib/jobs/types";
import { fakeDraft } from "@/lib/workspace/fixtures";

const initPreview = vi.fn();
vi.mock("@/lib/jobs/actions", () => ({ initPreview: (...args: unknown[]) => initPreview(...args) }));

import { DraftInitTab, initText, visibleLines } from "@/components/workspace/draft-init-tab";

afterEach(cleanup);
beforeEach(() => initPreview.mockReset());

const PREVIEW: InitPreview = {
  version: "23.9.0",
  base: "snapshot",
  file: "wbm_test.init",
  changed: 2,
  lines: [
    { no: 1, kind: "same", text: "{", gateway: false },
    { no: 2, kind: "same", text: "  Output_dir => 'wbm/out',", gateway: true },
    { no: 3, kind: "del", text: "  Output_vars => 'runoff',", gateway: false },
    { kind: "add", no: null, text: "  Output_vars => 'runoff discharge',", gateway: false },
    { no: 4, kind: "del", text: "  alpha => 5,", gateway: false },
    { kind: "add", no: null, text: "  alpha => 8,", gateway: false },
    { no: 5, kind: "same", text: "}", gateway: false },
  ],
};

const parameters = fakeDraft("DRAFT").parameters;

function tab(active = true) {
  return render(<DraftInitTab datasetId="snap-1" parameters={parameters} modelInputIds={null} active={active} />);
}

describe("the init text", () => {
  it("is every line but the ones the changes replace, one per line", () => {
    expect(initText(PREVIEW.lines)).toBe("{\n  Output_dir => 'wbm/out',\n  Output_vars => 'runoff discharge',\n  alpha => 8,\n}\n");
  });

  it("shows the whole file, or only the lines that differ", () => {
    expect(visibleLines(PREVIEW.lines, "whole")).toHaveLength(7);
    expect(visibleLines(PREVIEW.lines, "changes").map((l) => l.kind)).toEqual(["del", "add", "del", "add"]);
  });
});

describe("DraftInitTab", () => {
  it("asks nothing while it is not showing", async () => {
    tab(false);
    await new Promise((r) => setTimeout(r, 500));
    expect(initPreview).not.toHaveBeenCalled();
  });

  it("asks for the draft's init once it shows, then shows the file with the number of lines that differ", async () => {
    initPreview.mockResolvedValue({ ok: true, data: PREVIEW });
    tab();
    expect(screen.getByText("Writing the init…")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "wbm_test.init, as it will run" })).toBeTruthy();
    expect(initPreview).toHaveBeenCalledWith("snap-1", parameters, null);
    expect(screen.getByText(/2 lines differ from the snapshot's init/)).toBeTruthy();
    const file = screen.getByRole("region", { name: "Init file" });
    expect(within(file).getAllByText(/Output_vars/)).toHaveLength(2);
  });

  it("tells a removed and an added line in words, and marks what the gateway writes", async () => {
    initPreview.mockResolvedValue({ ok: true, data: PREVIEW });
    tab();
    await screen.findByRole("region", { name: "Init file" });
    expect(screen.getAllByText("Removed:")).toHaveLength(2);
    expect(screen.getAllByText("Added:")).toHaveLength(2);
    expect(screen.getAllByText("set by the gateway")).toHaveLength(1);
  });

  it("switches between the whole file and the changes only, with the choice pressed", async () => {
    initPreview.mockResolvedValue({ ok: true, data: PREVIEW });
    tab();
    const region = await screen.findByRole("region", { name: "Init file" });
    expect(screen.getByRole("button", { name: "Whole file" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(region).getByText("{")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Changes only" }));
    expect(screen.getByRole("button", { name: "Changes only" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(screen.getByRole("region", { name: "Init file" })).queryByText("{")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Init file" })).getAllByText(/alpha/)).toHaveLength(2);
  });

  it("says when nothing differs, and offers the whole file", async () => {
    initPreview.mockResolvedValue({
      ok: true,
      data: { ...PREVIEW, changed: 0, lines: PREVIEW.lines.filter((l) => l.kind === "same") },
    });
    tab();
    expect(await screen.findByText("No line differs from the snapshot's init.", { exact: false })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Changes only" }));
    expect(screen.getByText(/Nothing differs from the snapshot's init\./)).toBeTruthy();
  });

  it("copies the init as it will run", async () => {
    initPreview.mockResolvedValue({ ok: true, data: PREVIEW });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    tab();
    await screen.findByRole("region", { name: "Init file" });
    fireEvent.click(screen.getByRole("button", { name: "Copy init file" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(initText(PREVIEW.lines)));
  });

  it("downloads it under the snapshot's file name", async () => {
    initPreview.mockResolvedValue({ ok: true, data: PREVIEW });
    const create = vi.fn().mockReturnValue("blob:x");
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    tab();
    await screen.findByRole("region", { name: "Init file" });
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(create).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:x");
    click.mockRestore();
  });

  it("has no Edit as text: there is no way to edit the init as text", async () => {
    initPreview.mockResolvedValue({ ok: true, data: PREVIEW });
    tab();
    await screen.findByRole("region", { name: "Init file" });
    expect(screen.queryByRole("button", { name: /Edit as text/ })).toBeNull();
  });

  it("for a draft that starts from a WBM code version, has every line new and no choice of view", async () => {
    initPreview.mockResolvedValue({
      ok: true,
      data: { version: "26.10.0", base: "empty", file: null, changed: 3, lines: PREVIEW.lines.filter((l) => l.kind !== "del").map((l) => ({ ...l, kind: "add" as const })) },
    });
    tab();
    expect(await screen.findByText(/every line below is new/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "The init, as it will run" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Changes only" })).toBeNull();
  });

  it("says what the backend said when the init cannot be shown, and that the person can go on", async () => {
    initPreview.mockResolvedValue({ ok: false, reason: "error", message: "The snapshot's init could not be read." });
    tab();
    expect(await screen.findByText(/The snapshot's init could not be read\./)).toBeTruthy();
    expect(screen.getByText(/You can still change the settings and run\./)).toBeTruthy();
  });
});
