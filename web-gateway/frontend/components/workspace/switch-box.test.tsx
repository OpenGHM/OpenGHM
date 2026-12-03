import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SwitchBox } from "@/components/workspace/switch-box";

afterEach(cleanup);

describe("SwitchBox", () => {
  it("is a switch with its own label, on or off as it is told, and says a change", () => {
    const onChange = vi.fn();
    render(<SwitchBox aria-label="Show advanced" checked={false} onChange={onChange} />);
    const box = screen.getByRole("switch", { name: "Show advanced" }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("is a disabled input while it is disabled, still showing its state", () => {
    render(<SwitchBox aria-label="Process" checked disabled onChange={() => {}} />);
    const box = screen.getByRole("switch", { name: "Process" }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(true);
  });
});
