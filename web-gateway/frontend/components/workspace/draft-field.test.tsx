import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { draftField, focusDraftField, revealsDraftField } from "@/components/workspace/draft-field";

afterEach(cleanup);

/** A part that is closed until its button is pressed, as a `DraftCollapsible` is. */
function Part() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <h2 id="draft-step-model-heading" tabIndex={-1}>
        Model
      </h2>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} {...revealsDraftField("cores", "end")}>
        Change
      </button>
      {open && (
        <>
          <input aria-label="Cores" {...draftField("cores")} />
          <input aria-label="End" {...draftField("end")} />
        </>
      )}
    </div>
  );
}

describe("focusDraftField", () => {
  it("focuses the control marked for the field", () => {
    render(
      <>
        <h2 id="draft-step-model-heading" tabIndex={-1}>
          Model
        </h2>
        <input aria-label="Start" {...draftField("start")} />
      </>
    );
    focusDraftField("start", "model");
    expect(document.activeElement).toBe(screen.getByLabelText("Start"));
  });

  it("presses the button that reveals a control which is not on screen, then focuses it", async () => {
    render(<Part />);
    expect(screen.queryByLabelText("End")).toBeNull();
    await act(async () => {
      focusDraftField("end", "model");
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(screen.getByLabelText("End"));
    expect(screen.getByRole("button", { name: "Change" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("does not close a part that is already open", async () => {
    render(<Part />);
    await act(async () => {
      focusDraftField("cores", "model");
      await Promise.resolve();
    });
    await act(async () => {
      focusDraftField("end", "model");
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Change" }).getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("End"));
  });

  it("falls back to the step's heading when nothing renders the field", () => {
    render(<Part />);
    focusDraftField("spatial", "model");
    expect(document.activeElement?.id).toBe("draft-step-model-heading");
  });
});
