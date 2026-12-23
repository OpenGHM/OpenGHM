import { afterEach, describe, expect, it, vi } from "vitest";
import { useEffect, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NaturalFlowPreset } from "@/components/workspace/model-parameters/natural-flow-preset";
import type { ParamModule } from "@/lib/workspace/model-parameters";

afterEach(cleanup);

const mod = (path: string, name: string, outputs: string[]) =>
  ({ kind: "module", key: path, path, name, state: "on", editable: true, children: [], unlocks_outputs: outputs }) as unknown as ParamModule;

const IRR = mod("Irrigation", "Irrigated Crops", ["irrigationFlux"]);
const RES = mod("Reservoirs", "Reservoirs", ["reservoirStorage"]);

describe("the natural-flow baseline after one process is switched back on by its own row", () => {
  it("names only what is still off and puts that process's outputs back", () => {
    const calls: unknown[][] = [];
    // the page: the baseline switches both off and removes their outputs; a row's own Undo switches one back on
    const page: { set: (s: { mods: ParamModule[]; variables: string[] }) => void } = { set: () => undefined };
    function Page() {
      const [state, set] = useState({ mods: [IRR, RES], variables: ["irrigationFlux", "reservoirStorage", "runoff"] });
      useEffect(() => {
        page.set = set;
      }, []);
      return (
        <NaturalFlowPreset
          mods={state.mods}
          custom={null}
          forks={null}
          variables={state.variables}
          opened={new Set()}
          onOpenedChange={vi.fn()}
          onApply={(custom, forks, variables) => {
            calls.push([custom, forks, variables]);
            set((now) => ({ mods: [], variables: variables ?? now.variables }));
          }}
        />
      );
    }
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Switch off human water use" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch off and remove them" }));
    expect(screen.getByRole("status").textContent).toContain("Switched off: Irrigated Crops, Reservoirs.");
    calls.length = 0;
    // the Irrigated Crops row's own Undo: the module is on again, the outputs are still removed
    act(() => page.set({ mods: [IRR], variables: ["runoff"] }));
    expect(calls).toEqual([[null, null, ["runoff", "irrigationFlux"]]]);
    const note = screen.getByRole("status").textContent ?? "";
    expect(note).toContain("Switched off: Reservoirs.");
    expect(note).not.toContain("Irrigated Crops");
    expect(note).toContain("reservoirStorage");
    expect(note).not.toContain("irrigationFlux");
  });
});

describe("the natural-flow baseline and the outputs written monthly only", () => {
  const page: { set: (s: Partial<State>) => void; state: State | null } = { set: () => undefined, state: null };
  interface State {
    mods: ParamModule[];
    variables: string[];
    monthly: string[];
  }
  function Page({ start }: { start: State }) {
    const [state, set] = useState(start);
    useEffect(() => {
      page.set = (s) => set((now) => ({ ...now, ...s }));
      page.state = state;
    }, [state]);
    return (
      <NaturalFlowPreset
        mods={state.mods}
        custom={null}
        forks={null}
        variables={state.variables}
        monthly={state.monthly}
        opened={new Set()}
        onOpenedChange={vi.fn()}
        onApply={(_custom, _forks, variables, monthly) =>
          set((now) => ({ mods: now.mods.length > 0 ? [] : [IRR, RES], variables: variables ?? now.variables, monthly: monthly ?? now.monthly }))
        }
      />
    );
  }
  const start = { mods: [IRR, RES], variables: ["reservoirStorage", "runoff"], monthly: ["irrigationFlux", "snow"] };
  const switchOff = () => {
    fireEvent.click(screen.getByRole("button", { name: "Switch off human water use" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch off and remove them" }));
  };

  it("removes a monthly output the modules need too, and Undo puts each back in the list it was in", () => {
    render(<Page start={start} />);
    switchOff();
    expect(page.state).toMatchObject({ variables: ["runoff"], monthly: ["snow"] });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(page.state).toMatchObject({ variables: ["runoff", "reservoirStorage"], monthly: ["snow", "irrigationFlux"] });
  });

  it("leaves the other removed outputs out when one ticked in Outputs brought the process back", () => {
    const two = mod("Irrigation", "Irrigated Crops", ["irrigationFlux", "irrigationGross"]);
    render(<Page start={{ mods: [two], variables: ["irrigationFlux", "irrigationGross", "runoff"], monthly: [] }} />);
    switchOff();
    act(() => page.set({ mods: [two], monthly: ["irrigationGross"] }));
    expect(page.state).toMatchObject({ variables: ["runoff"], monthly: ["irrigationGross"] });
  });

  it("closes the question on Escape with the focus still on the button that opened it", () => {
    render(<Page start={start} />);
    const button = screen.getByRole("button", { name: "Switch off human water use" });
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Confirm the natural-flow baseline" })).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});
