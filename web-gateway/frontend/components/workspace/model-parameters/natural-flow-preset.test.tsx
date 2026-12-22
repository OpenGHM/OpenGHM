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
