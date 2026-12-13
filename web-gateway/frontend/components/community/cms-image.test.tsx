import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { CmsImage } from "./cms-image";

afterEach(cleanup);

describe("CmsImage", () => {
  it("shows an image with its alt text", () => {
    const { container } = render(<CmsImage src="/api/community/files/abc" alt="A map" />);
    expect(container.querySelector("img")?.getAttribute("alt")).toBe("A map");
  });

  it("draws nothing once the picture fails to load, so no broken-image icon or empty box is left", () => {
    const { container } = render(<CmsImage src="https://example.org/gone.png" alt="" className="aspect-[16/7]" />);
    const img = container.querySelector("img") as HTMLImageElement;
    fireEvent.error(img);
    expect(container.querySelector("img")).toBeNull();
  });

  it("draws nothing for an address that is not safe", () => {
    const { container } = render(<CmsImage src="javascript:alert(1)" alt="" />);
    expect(container.querySelector("img")).toBeNull();
  });

  it("tries again when the address changes after a failure", () => {
    const { container, rerender } = render(<CmsImage src="https://example.org/a.png" alt="" />);
    fireEvent.error(container.querySelector("img") as HTMLImageElement);
    rerender(<CmsImage src="https://example.org/b.png" alt="" />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("https://example.org/b.png");
  });
});
