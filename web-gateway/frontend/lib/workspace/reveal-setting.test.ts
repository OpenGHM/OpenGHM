import { afterEach, describe, expect, it, vi } from "vitest";
import { revealSetting, scrollToElement } from "@/lib/workspace/reveal-setting";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function page(html: string) {
  document.body.innerHTML = html;
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  return scroll;
}

const ROW = (id: string, locked = false) =>
  `<ul><li data-setting-row="${id}"><button type="button" ${locked ? "hidden" : ""} data-setting-action="${id}">Edit</button></li></ul>`;

describe("revealSetting", () => {
  it("scrolls the row to the centre and focuses its button, ids with dots and colons included", () => {
    const scroll = page(ROW("MT_Precip.Primary") + ROW("parameter:Spinup.Loops"));
    expect(revealSetting("parameter:Spinup.Loops")).toBe(true);
    const button = document.querySelector<HTMLElement>('[data-setting-action="parameter:Spinup.Loops"]');
    expect(document.activeElement).toBe(button);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
  });

  it("does not scroll smoothly when motion is reduced", () => {
    const scroll = page(ROW("period"));
    Object.defineProperty(window, "matchMedia", { value: vi.fn().mockReturnValue({ matches: true }), configurable: true });
    revealSetting("period");
    expect(scroll).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
    Reflect.deleteProperty(window, "matchMedia");
  });

  it("presses the button with open", () => {
    page(ROW("variables"));
    const onClick = vi.fn();
    document.querySelector("button")!.addEventListener("click", onClick);
    revealSetting("variables");
    expect(onClick).not.toHaveBeenCalled();
    revealSetting("variables", { open: true });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("finds a lone action button when no row has the id", () => {
    const scroll = page(`<button type="button" data-setting-action="Network">Choose</button>`);
    expect(revealSetting("Network")).toBe(true);
    expect(document.activeElement).toBe(document.querySelector("button"));
    expect(scroll).toHaveBeenCalled();
  });

  it("scrolls to a row that has no button and focuses nothing", () => {
    const scroll = page(`<ul><li data-setting-row="period">Locked</li></ul>`);
    expect(revealSetting("period", { open: true })).toBe(true);
    expect(scroll).toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it("returns false when nothing has the id", () => {
    const scroll = page(ROW("period"));
    expect(revealSetting("Network")).toBe(false);
    expect(scroll).not.toHaveBeenCalled();
  });
});

describe("scrollToElement", () => {
  it("is quiet where scrolling is not implemented", () => {
    const el = document.createElement("div");
    Element.prototype.scrollIntoView = undefined as never;
    expect(() => scrollToElement(el)).not.toThrow();
  });
});
