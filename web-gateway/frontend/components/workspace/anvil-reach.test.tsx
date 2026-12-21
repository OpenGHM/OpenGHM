import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AnvilNotice, AnvilReachProvider, useOnAnvilRetry, useReportAnvil } from "./anvil-reach";

function Panel({ name, down, again }: { name: string; down: boolean; again: () => void }) {
  useReportAnvil(name, down);
  useOnAnvilRetry(again);
  return <p>{name} panel</p>;
}

afterEach(cleanup);

describe("the run page's one Anvil notice", () => {
  it("shows once, with one Retry, however many panels could not reach Anvil, and says nothing otherwise", () => {
    const { rerender } = render(
      <AnvilReachProvider>
        <AnvilNotice />
        <Panel name="output" down={false} again={vi.fn()} />
        <Panel name="files" down={false} again={vi.fn()} />
      </AnvilReachProvider>
    );
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(
      <AnvilReachProvider>
        <AnvilNotice />
        <Panel name="output" down again={vi.fn()} />
        <Panel name="files" down again={vi.fn()} />
      </AnvilReachProvider>
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  });

  it("its Retry makes every panel read again, and it goes when they are reachable", () => {
    const output = vi.fn();
    const logs = vi.fn();
    const tree = (down: boolean) => (
      <AnvilReachProvider>
        <AnvilNotice />
        <Panel name="output" down={down} again={output} />
        <Panel name="logs" down={down} again={logs} />
      </AnvilReachProvider>
    );
    const { rerender } = render(tree(true));
    expect(output).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(output).toHaveBeenCalledTimes(1);
    expect(logs).toHaveBeenCalledTimes(1);
    rerender(tree(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
