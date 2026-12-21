import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

let pathname = "/repository";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

import { SkipLink } from "./skip-link";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("SkipLink", () => {
  it("moves focus to the page's main", () => {
    pathname = "/repository";
    const main = document.createElement("main");
    document.body.append(main);
    main.scrollIntoView = vi.fn();
    render(<SkipLink />);
    fireEvent.click(screen.getByRole("link", { name: "Skip to content" }));
    expect(document.activeElement).toBe(main);
  });

  it("is left to the admin shell on admin pages", () => {
    pathname = "/admin/users";
    render(<SkipLink />);
    expect(screen.queryByRole("link", { name: "Skip to content" })).toBeNull();
  });
});
