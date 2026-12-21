import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DraftNameSection, NAME_LIMIT_NOTE, NAME_NUDGE } from "@/components/workspace/draft-name-section";

afterEach(cleanup);

function section(props: Partial<React.ComponentProps<typeof DraftNameSection>> = {}) {
  const handlers = { onNameChange: vi.fn(), onDescriptionChange: vi.fn() };
  render(<DraftNameSection name="My run" description="A test" {...handlers} {...props} />);
  return handlers;
}

const nameInput = () => screen.getByLabelText("Name") as HTMLInputElement;
const descriptionInput = () => screen.getByLabelText(/^Description/) as HTMLTextAreaElement;

describe("DraftNameSection", () => {
  it("is a card with a heading of its own, an empty Name showing an example and no generated name", () => {
    section({ name: "", description: "" });
    expect(screen.getByRole("heading", { level: 3, name: "Name and description" })).toBeTruthy();
    expect(nameInput().value).toBe("");
    expect(nameInput().placeholder).toMatch(/^e\.g\. /);
    expect(nameInput().placeholder).not.toContain("Untitled");
    expect(descriptionInput().value).toBe("");
  });

  it("has no card or heading of its own when bare, and still has both fields", () => {
    section({ bare: true });
    expect(screen.queryByRole("heading", { name: "Name and description" })).toBeNull();
    expect(nameInput().closest("section")).toBeNull();
    expect(descriptionInput()).toBeTruthy();
  });

  it("shows what it is given, and reports what is typed, whole", () => {
    const { onNameChange, onDescriptionChange } = section();
    expect(nameInput().value).toBe("My run");
    expect(descriptionInput().value).toBe("A test");
    fireEvent.change(nameInput(), { target: { value: "Renamed" } });
    fireEvent.change(descriptionInput(), { target: { value: "New text" } });
    expect(onNameChange).toHaveBeenCalledWith("Renamed");
    expect(onDescriptionChange).toHaveBeenCalledWith("New text");
  });

  it("keeps the focus on the same input while it is typed in (bare or not)", () => {
    for (const bare of [false, true]) {
      cleanup();
      const { rerender } = render(
        <DraftNameSection bare={bare} name="a" description="" onNameChange={() => {}} onDescriptionChange={() => {}} />
      );
      const before = nameInput();
      rerender(
        <DraftNameSection bare={bare} name="ab" description="" onNameChange={() => {}} onDescriptionChange={() => {}} />
      );
      expect(nameInput()).toBe(before);
    }
  });

  it("marks both for the wizard's focus", () => {
    section();
    expect(nameInput().getAttribute("data-draft-field")).toBe("name");
    expect(descriptionInput().getAttribute("data-draft-field")).toBe("description");
  });

  it("nudges, muted and without blocking, to name a draft that has no name", () => {
    section({ name: "  " });
    const nudge = screen.getByText(NAME_NUDGE);
    expect(nudge.className).toContain("text-muted-foreground");
    expect(nameInput().getAttribute("aria-describedby")).toContain(nudge.id);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says nothing about naming a draft that has a name", () => {
    section();
    expect(screen.queryByText(/Add a name/)).toBeNull();
  });

  it("shows what the server said about each, and ties it to the field", () => {
    section({ serverErrors: { name: "Name is too long.", description: "Description is too long." } });
    expect(nameInput().getAttribute("aria-invalid")).toBe("true");
    expect(nameInput().getAttribute("aria-describedby")).toContain(screen.getByText("Name is too long.").id);
    expect(descriptionInput().getAttribute("aria-describedby")).toContain(screen.getByText("Description is too long.").id);
  });

  it("is switched off by a disabled fieldset around it, as while a submit is under way", () => {
    render(
      <fieldset disabled>
        <DraftNameSection bare name="x" description="" onNameChange={() => {}} onDescriptionChange={() => {}} />
      </fieldset>
    );
    expect(nameInput().matches(":disabled")).toBe(true);
    expect(descriptionInput().matches(":disabled")).toBe(true);
  });

  it("says a name is cut at its limit once it is that long, and not before", () => {
    const { rerender } = render(
      <DraftNameSection name={"a".repeat(299)} description="" onNameChange={() => {}} onDescriptionChange={() => {}} />
    );
    expect(screen.queryByText(NAME_LIMIT_NOTE)).toBeNull();
    rerender(<DraftNameSection name={"a".repeat(300)} description="" onNameChange={() => {}} onDescriptionChange={() => {}} />);
    expect(screen.getByText(NAME_LIMIT_NOTE)).toBeTruthy();
    expect(nameInput().getAttribute("aria-describedby")).toContain("-name-limit");
  });
});
