import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { replace, search } = vi.hoisted(() => ({ replace: vi.fn(), search: { value: "" } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  useSearchParams: () => new URLSearchParams(search.value),
}));

import { UserSearchFilters } from "@/components/admin/user-search-filters";

beforeEach(() => {
  vi.useFakeTimers();
  search.value = "";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const settle = () => act(() => vi.advanceTimersByTime(400));

describe("the user search", () => {
  it("leaves the address alone on load, so reloading page 3 stays on page 3", () => {
    search.value = "page=3&q=ada";
    render(<UserSearchFilters initialQuery="ada" />);
    settle();
    expect(replace).not.toHaveBeenCalled();
  });

  it("leaves the address alone on load with no search either", () => {
    search.value = "page=2";
    render(<UserSearchFilters />);
    settle();
    expect(replace).not.toHaveBeenCalled();
  });

  it("searches after a pause, and starts that search on page 1", () => {
    search.value = "page=3&role=user";
    render(<UserSearchFilters />);
    fireEvent.change(screen.getByLabelText("Search users by name or email"), { target: { value: "lovelace" } });
    expect(replace).not.toHaveBeenCalled();
    settle();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith("/admin/users?role=user&q=lovelace");
  });

  it("keeps a filter clicked while the search is still waiting for its pause", () => {
    // The address follows each replace, as the real router's does.
    replace.mockImplementation((url: string) => {
      search.value = url.split("?")[1] ?? "";
    });
    render(<UserSearchFilters />);
    fireEvent.change(screen.getByLabelText("Search users by name or email"), { target: { value: "bulk" } });
    fireEvent.click(screen.getByRole("button", { name: "Awaiting approval" }));
    expect(replace).toHaveBeenLastCalledWith("/admin/users?awaiting_approval=true");
    settle();
    expect(replace).toHaveBeenLastCalledWith("/admin/users?awaiting_approval=true&q=bulk");
  });

  it("empties the box when the address drops the search from outside (Clear filters, Back)", () => {
    search.value = "q=ada";
    const view = render(<UserSearchFilters initialQuery="ada" />);
    const box = screen.getByLabelText("Search users by name or email") as HTMLInputElement;
    expect(box.value).toBe("ada");
    search.value = "";
    view.rerender(<UserSearchFilters />);
    expect(box.value).toBe("");
    settle();
    expect(replace).not.toHaveBeenCalled();
  });

  it("does not overwrite what is being typed when the address catches up with an earlier search", () => {
    const view = render(<UserSearchFilters />);
    const box = screen.getByLabelText("Search users by name or email") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "ad" } });
    settle();
    expect(replace).toHaveBeenCalledWith("/admin/users?q=ad");
    fireEvent.change(box, { target: { value: "ada" } });
    search.value = "q=ad";
    view.rerender(<UserSearchFilters initialQuery="ad" />);
    expect(box.value).toBe("ada");
  });

  it("clearing the box removes the search and goes to page 1", () => {
    search.value = "page=2&q=ada";
    render(<UserSearchFilters initialQuery="ada" />);
    fireEvent.change(screen.getByLabelText("Search users by name or email"), { target: { value: "" } });
    settle();
    expect(replace).toHaveBeenCalledWith("/admin/users?");
  });

  it("does not search again for a change that is only whitespace", () => {
    search.value = "page=2&q=ada";
    render(<UserSearchFilters initialQuery="ada" />);
    fireEvent.change(screen.getByLabelText("Search users by name or email"), { target: { value: "ada " } });
    settle();
    expect(replace).not.toHaveBeenCalled();
  });

  it("a filter pill still starts over on page 1", () => {
    search.value = "page=3";
    render(<UserSearchFilters />);
    fireEvent.click(screen.getByRole("button", { name: "Staff" }));
    expect(replace).toHaveBeenCalledWith("/admin/users?role=staff");
  });
});

describe("the awaiting-approval filter", () => {
  it("turns on, keeping the other filters and going to page 1", () => {
    search.value = "page=3&role=user";
    render(<UserSearchFilters role="user" />);
    fireEvent.click(screen.getByRole("button", { name: "Awaiting approval" }));
    expect(replace).toHaveBeenCalledWith("/admin/users?role=user&awaiting_approval=true");
  });

  it("turns off again, and shows as pressed while on", () => {
    search.value = "awaiting_approval=true";
    render(<UserSearchFilters awaitingApproval />);
    const pill = screen.getByRole("button", { name: "Awaiting approval" });
    expect(pill.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(pill);
    expect(replace).toHaveBeenCalledWith("/admin/users?");
  });
});

describe("the All status pill", () => {
  it("clears the awaiting-approval filter, and is not shown as pressed while it is on", () => {
    search.value = "role=user&awaiting_approval=true";
    render(<UserSearchFilters role="user" awaitingApproval />);
    const all = screen.getByRole("button", { name: "All" });
    expect(all.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(all);
    expect(replace).toHaveBeenCalledWith("/admin/users?role=user");
  });

  it("is pressed with no status and no awaiting-approval filter", () => {
    render(<UserSearchFilters />);
    expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
  });
});
