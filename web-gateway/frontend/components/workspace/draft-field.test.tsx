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
      <h2 id="draft-step-land-heading" tabIndex={-1}>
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
        <h2 id="draft-step-land-heading" tabIndex={-1}>
          Model
        </h2>
        <input aria-label="Start" {...draftField("start")} />
      </>
    );
    focusDraftField("start", "land");
    expect(document.activeElement).toBe(screen.getByLabelText("Start"));
  });

  it("presses the button that reveals a control which is not on screen, then focuses it", async () => {
    render(<Part />);
    expect(screen.queryByLabelText("End")).toBeNull();
    await act(async () => {
      focusDraftField("end", "land");
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(screen.getByLabelText("End"));
    expect(screen.getByRole("button", { name: "Change" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("does not close a part that is already open", async () => {
    render(<Part />);
    await act(async () => {
      focusDraftField("cores", "land");
      await Promise.resolve();
    });
    await act(async () => {
      focusDraftField("end", "land");
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Change" }).getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("End"));
  });

  it("falls back to the step's heading when nothing renders the field", () => {
    render(<Part />);
    focusDraftField("spatial", "land");
    expect(document.activeElement?.id).toBe("draft-step-land-heading");
  });

  describe("a field several sections mark", () => {
    /** Where and Land mark a `custom` group; Processes only has drawer openers, as the page does. */
    function Sections() {
      return (
        <>
          <section id="draft-section-where">
            <h2 id="draft-section-where-heading" tabIndex={-1}>
              Where
            </h2>
            <div {...draftField("custom")}>
              <button type="button">Change region</button>
            </div>
          </section>
          <section id="draft-section-land">
            <h2 id="draft-step-land-heading" tabIndex={-1}>
              Land
            </h2>
            <div {...draftField("custom")}>
              <button type="button">Change soil</button>
            </div>
          </section>
          <section id="draft-section-processes">
            <h2 id="draft-section-processes-heading" tabIndex={-1}>
              Processes
            </h2>
            <button type="button" aria-haspopup="dialog" aria-expanded="false" {...revealsDraftField("custom")}>
              Edit Glaciers
            </button>
          </section>
        </>
      );
    }

    it("looks for it in the section of the step, not the first one on the page", () => {
      render(<Sections />);
      focusDraftField("custom", "land");
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Change soil" }));
    });

    it("goes to the heading of a section that marks none, and opens no drawer of its own", () => {
      render(<Sections />);
      focusDraftField("custom", "rivers_groundwater");
      expect(document.activeElement?.id).toBe("draft-section-processes-heading");
      expect(screen.getByRole("button", { name: "Edit Glaciers" }).getAttribute("aria-expanded")).toBe("false");
    });
  });
});
