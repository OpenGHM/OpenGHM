import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
}));

import { StartFrom } from "@/components/workspace/start-from";
import type { StartExample } from "@/components/workspace/start-cards";
import type { WbmCodeResponse, WbmCodeVersion } from "@/lib/repository/types";

afterEach(cleanup);
beforeEach(() => push.mockReset());

const version = (v: string, over: Partial<WbmCodeVersion> = {}): WbmCodeVersion =>
  ({
    version: v,
    status: "current",
    published: `2026-0${v.endsWith(".1") ? 1 : 2}-01T00:00:00Z`,
    container: { image: "x", digest: "sha256:1" },
    ...over,
  }) as unknown as WbmCodeVersion;

const code = (versions: WbmCodeVersion[], startable: string[]): WbmCodeResponse =>
  ({ readable: true, versions, startable }) as unknown as WbmCodeResponse;

const BOX = { north: 50, south: 30, east: -80, west: -100 };
const EXAMPLES: StartExample[] = [
  { id: "a", title: "Wyoming water tracking, 2000–2009", box: BOX },
  { id: "b", title: "Global water tracking, 2000–2009", box: BOX },
  { id: "c", title: "CONUS tutorial, 2000–2001", box: BOX },
];

describe("the start screen", () => {
  it("has two ways in, named as the board says, and a way to the person's own work", () => {
    render(<StartFrom examples={EXAMPLES} code={code([version("26.10.0")], ["26.10.0"])} />);
    expect(screen.getByRole("heading", { level: 2, name: "Build on a published snapshot" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Start from scratch" })).toBeTruthy();
    expect(screen.getByText("Recommended")).toBeTruthy();
    expect(screen.getByText("Region and data chosen")).toBeTruthy();
    expect(screen.getByText("Tells you when results already exist")).toBeTruthy();
    // Neither card begins with "Start from", and the old wording is gone.
    expect(screen.queryByText(/Change a published snapshot/)).toBeNull();
    const link = screen.getByRole("link", { name: /My snapshot drafts/ });
    expect(link.getAttribute("href")).toBe("/workspace");
    expect(screen.getByText("Continue from your own work")).toBeTruthy();
  });

  it("shows a few snapshot titles as examples on the first card", () => {
    render(<StartFrom examples={EXAMPLES} code={null} />);
    expect(screen.getByText("Wyoming water tracking, 2000–2009")).toBeTruthy();
    expect(screen.getByText("CONUS tutorial, 2000–2001")).toBeTruthy();
  });

  it("opens the snapshot chooser from the first card, and creates nothing", () => {
    render(<StartFrom examples={[]} code={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Build on a published snapshot" }));
    expect(push).toHaveBeenCalledWith("/workspace/new/snapshots");
    expect(push).toHaveBeenCalledTimes(1);
  });
});

describe("start from scratch", () => {
  it("runs on the latest startable WBM version by default and opens the settings page on it", () => {
    render(<StartFrom code={code([version("23.9.0"), version("26.10.0")], ["23.9.0", "26.10.0"])} />);
    expect(screen.getByText("Runs on WBM 26.10.0, the latest")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start from scratch" }));
    expect(push).toHaveBeenCalledWith("/workspace/new/code/wbm/26.10.0?step=region_period");
  });

  it("lets the person choose another version that can start a draft", () => {
    render(<StartFrom code={code([version("23.9.0"), version("26.10.0")], ["23.9.0", "26.10.0"])} />);
    const select = screen.getByRole("combobox", { name: "WBM version" }) as HTMLSelectElement;
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["WBM 26.10.0 (latest)", "WBM 23.9.0"]);
    fireEvent.change(select, { target: { value: "23.9.0" } });
    expect(screen.getByText("Runs on WBM 23.9.0")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start from scratch" }));
    expect(push).toHaveBeenCalledWith("/workspace/new/code/wbm/23.9.0?step=region_period");
  });

  it("offers no choice for one version, and says why the others cannot start a draft", () => {
    render(
      <StartFrom
        code={code([version("26.10.0"), version("22.1.1", { status: "legacy" })], ["26.10.0"])}
      />
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    const list = screen.getByRole("list", { name: "WBM versions that cannot start a snapshot" });
    expect(list.textContent).toContain("WBM 22.1.1");
    expect(list.textContent).toContain("Legacy");
  });

  it("says so, and cannot start, when the versions could not be read", () => {
    render(<StartFrom code={null} />);
    expect(screen.getByRole("status").textContent).toContain("could not be read");
    expect((screen.getByRole("button", { name: "Start from scratch" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("says so when no version can start a draft", () => {
    render(<StartFrom code={code([version("22.1.1", { status: "legacy" })], [])} />);
    expect(screen.getByRole("status").textContent).toContain("No WBM version can start a new snapshot yet.");
    expect((screen.getByRole("button", { name: "Start from scratch" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
