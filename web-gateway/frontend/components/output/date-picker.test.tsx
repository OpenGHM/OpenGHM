import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DatePicker } from "./date-picker";

afterEach(cleanup);

describe("DatePicker", () => {
  // The year, month and day lists plus two arrows are wider than a 320-375px card: the row has to be
  // allowed to shrink to its container (the selects have min-w-0), or the next arrow leaves the card.
  it("fills no more than its container, so the selects shrink on a narrow screen", () => {
    render(<DatePicker resolution="daily" steps={["2009-12-30", "2009-12-31"]} date="2009-12-31" onChange={() => {}} />);
    const row = screen.getByRole("button", { name: "Next step" }).parentElement!;
    expect(row.className).toContain("w-full");
    expect(row.className).toContain("min-w-0");
  });
});
