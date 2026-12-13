import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ImagePreview } from "@/components/admin/community/image-field";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ImagePreview", () => {
  it("shows the grey box when the load failed before the component hydrated", async () => {
    // The server-rendered <img> already failed: the browser fires no `error` event to React.
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(0);
    render(<ImagePreview src="/api/community/files/aaaaaaaaaaaaaaaaaaaaaaaa" />);
    await waitFor(() => expect(screen.getByRole("img", { name: "This image could not be shown" })).toBeTruthy());
  });

  it("keeps a loaded image, and falls back on a later error event", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(40);
    const { container } = render(<ImagePreview src="https://example.org/a.png" alt="a" />);
    const img = container.querySelector("img") as HTMLImageElement;
    expect(img).toBeTruthy();
    fireEvent.error(img);
    expect(screen.getByRole("img", { name: "This image could not be shown" })).toBeTruthy();
  });
});
