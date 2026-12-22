import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { CatalogueResults } from "./catalogue-results";
import { EMPTY_CATALOGUE } from "@/lib/repository/catalogue";
import type { CatalogueFilterState, CatalogueResponse } from "@/lib/repository/types";
import { FACETS, filters, modelInputItem, response, snapshotItem } from "./catalogue.fixtures";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup(
  result: CatalogueResponse,
  state: CatalogueFilterState = filters(),
  flags: { isLoading?: boolean; error?: boolean } = {}
) {
  const onChange = vi.fn();
  const onClearAll = vi.fn();
  const onRetry = vi.fn();
  const onToggleTag = vi.fn();
  const onToggleKeyword = vi.fn();
  const view = render(
    <CatalogueResults
      result={result}
      filters={state}
      facets={FACETS}
      isLoading={flags.isLoading ?? false}
      error={flags.error ?? false}
      onChange={onChange}
      onClearAll={onClearAll}
      onRetry={onRetry}
      onToggleTag={onToggleTag}
      onToggleKeyword={onToggleKeyword}
      onToggleSubcategory={vi.fn()}
    />
  );
  return { ...view, onChange, onClearAll, onRetry, onToggleTag, onToggleKeyword };
}

describe("CatalogueResults header", () => {
  it("shows the count in a polite live region", () => {
    setup(response([snapshotItem(), modelInputItem()], { totalCount: 12 }));
    const count = screen.getByText("12").closest("[aria-live]")!;
    expect(count.getAttribute("aria-live")).toBe("polite");
    expect(count.textContent).toBe("12 results");
  });

  it("says result in the singular and names the search", () => {
    setup(response([snapshotItem()], { totalCount: 1 }), filters({ searchQuery: "storage" }));
    const count = screen.getByText("1").closest("[aria-live]")!;
    expect(count.textContent).toBe("1 result for ‘storage’");
  });

  it("does not say 'results for' a search that holds no word, such as a lone quote", () => {
    setup(response([snapshotItem()], { totalCount: 11 }), filters({ searchQuery: "'" }));
    const count = screen.getByText("11").closest("[aria-live]")!;
    expect(count.textContent).toBe("11 results");
  });

  it("holds the count, the sort and the view switch in one bar at the top of the results column", () => {
    const { container } = setup(response([snapshotItem()]));
    const section = container.querySelector("section")!;
    const bar = section.firstElementChild!;
    expect(bar.querySelector("#catalogue-results")).not.toBeNull();
    expect(bar.querySelector("#catalogue-sort")).not.toBeNull();
    expect(bar.contains(screen.getByRole("group", { name: "View" }))).toBe(true);
    // The search box is in the page's band, not here.
    expect(section.querySelector("#catalogue-search")).toBeNull();
  });

  it("shows the active-filter chips only when a filter is on", () => {
    const { rerender } = setup(response([snapshotItem()]));
    expect(screen.queryByRole("list", { name: "Active filters" })).toBeNull();
    rerender(
      <CatalogueResults
        result={response([snapshotItem()])}
        filters={filters({ tag: ["publication"] })}
        facets={FACETS}
        isLoading={false}
        error={false}
        onChange={vi.fn()}
        onClearAll={vi.fn()}
        onRetry={vi.fn()}
        onToggleTag={vi.fn()}
        onToggleKeyword={vi.fn()}
        onToggleSubcategory={vi.fn()}
      />
    );
    expect(screen.getByRole("list", { name: "Active filters" })).toBeTruthy();
  });
});

describe("CatalogueResults list", () => {
  it("lists snapshots and model inputs together as cards", () => {
    setup(response([snapshotItem(), modelInputItem()]));
    expect(screen.getByRole("link", { name: "Global Storage Run" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ancillary Data v1" })).toBeTruthy();
    expect(screen.getByText("Model Snapshot")).toBeTruthy();
    expect(screen.getByText("Model Input")).toBeTruthy();
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("has no commit control: the repository browses, it does not select", () => {
    setup(response([snapshotItem()]));
    expect(screen.queryByRole("button", { name: /select/i })).toBeNull();
  });

  it("pages through the results and goes back to the top of the list", () => {
    const scroll = vi.fn();
    const { onChange } = setup(
      response([snapshotItem()], { totalCount: 25, totalPages: 3 }),
      filters({ page: 2 })
    );
    document.getElementById("catalogue-results")!.scrollIntoView = scroll;
    expect(screen.getByRole("button", { name: "Page 2" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(onChange).toHaveBeenCalledWith({ page: 3 });
    expect(scroll).toHaveBeenCalled();
  });
});

describe("CatalogueResults views", () => {
  it("lays the cards out as a list by default, one per row", () => {
    const { container } = setup(response([snapshotItem(), modelInputItem()]));
    const list = container.querySelector("ul")!;
    expect(list.className).toContain("flex-col");
    expect(list.className).not.toContain("grid-cols");
    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(screen.getAllByText("Authors")).toHaveLength(2);
  });

  it("lays them out as an auto-fill grid in the grid view", () => {
    const { container } = setup(response([snapshotItem(), modelInputItem()]), filters({ view: "grid" }));
    const list = container.querySelector("ul")!;
    expect(list.className).toContain("grid");
    expect(list.className).toContain("sm:grid-cols-[repeat(auto-fill,minmax(280px,1fr))]");
    expect(screen.queryByText("Authors")).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });

  it("shows grid-shaped skeletons when a retry has no results to keep", () => {
    const { container } = setup(EMPTY_CATALOGUE, filters({ view: "grid" }), { isLoading: true, error: true });
    expect(container.querySelectorAll('[data-slot="card"][aria-hidden="true"]')).toHaveLength(6);
    expect(container.querySelector('[aria-busy="true"] .grid')).not.toBeNull();
  });
});

describe("CatalogueResults keyword chips", () => {
  it("passes the keyword filter to each card and reports a chip press, then keeps focus on the page", () => {
    const { onToggleKeyword } = setup(
      response([snapshotItem(), modelInputItem()]),
      filters({ keyword: ["storage"] })
    );
    // "storage" is a snapshot keyword, "network" a model input's.
    expect(
      screen.getByRole("button", { name: "Filter by keyword storage" }).getAttribute("aria-pressed")
    ).toBe("true");
    const network = screen.getByRole("button", { name: "Filter by keyword network" });
    expect(network.getAttribute("aria-pressed")).toBe("false");
    network.focus();
    fireEvent.click(network);
    expect(onToggleKeyword).toHaveBeenCalledWith("network");
    expect(document.activeElement).toBe(document.getElementById("catalogue-results"));
  });
});

describe("CatalogueResults tag chips", () => {
  it("passes the tag filter to each card and reports a chip press, then keeps focus on the page", () => {
    const { onToggleTag, onToggleKeyword } = setup(
      response([snapshotItem(), modelInputItem()]),
      filters({ tag: ["publication", "climate-forcing"] })
    );
    for (const name of ["Filter by tag Publication", "Filter by tag Climate forcing"]) {
      expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
    }
    const river = screen.getByRole("button", { name: "Filter by tag River network" });
    expect(river.getAttribute("aria-pressed")).toBe("false");
    river.focus();
    fireEvent.click(river);
    expect(onToggleTag).toHaveBeenCalledWith("river-network");
    expect(onToggleKeyword).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.getElementById("catalogue-results"));
  });
});

describe("CatalogueResults states", () => {
  it("shows delayed skeleton cards when a retry has no results to keep, and announces it", () => {
    const { container } = setup(EMPTY_CATALOGUE, filters(), { isLoading: true, error: true });
    expect(container.querySelectorAll('[data-slot="card"][aria-hidden="true"]')).toHaveLength(3);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(container.querySelector(".reveal-delayed")).not.toBeNull();
    expect(screen.getByText("Loading results")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Pagination" })).toBeNull();
    expect(container.querySelector("[data-slot=skeleton]")).not.toBeNull();
  });

  it("shows an empty card with Clear filters when filters leave nothing", () => {
    const { container, onClearAll } = setup(
      { ...EMPTY_CATALOGUE, facets: FACETS },
      filters({ tag: ["publication"] })
    );
    expect(screen.getByText("No results match these filters")).toBeTruthy();
    expect(container.querySelector(".rounded-card.bg-card")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onClearAll).toHaveBeenCalled();
    expect(screen.getByText("0").closest("[aria-live]")?.textContent).toBe("0 results");
  });

  it("says plainly when nothing has been published, without a Clear filters button", () => {
    setup({ ...EMPTY_CATALOGUE, facets: FACETS });
    expect(screen.getByText("Nothing has been published yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("shows an inline error with Retry, and not the empty card", () => {
    const { onRetry } = setup(EMPTY_CATALOGUE, filters(), { error: true });
    const alert = screen.getByRole("alert");
    expect(alert.className).toContain("destructive");
    expect(alert.textContent).toContain("could not be loaded");
    expect(screen.queryByText("No results match these filters")).toBeNull();
    expect(screen.queryByText("Nothing has been published yet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("CatalogueResults while a refetch is pending", () => {
  beforeEach(() => vi.useFakeTimers());

  const results = () => document.querySelector<HTMLElement>('[aria-busy="true"]');

  it("keeps the cards, the count and the pagination, with no skeleton and nothing dimmed at first", () => {
    const { container } = setup(
      response([snapshotItem(), modelInputItem()], { totalCount: 12, totalPages: 3 }),
      filters(),
      { isLoading: true }
    );
    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(screen.getByText("12").closest("[aria-live]")?.textContent).toBe("12 results");
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(screen.getByRole("navigation", { name: "Pagination" })).toBeTruthy();
    expect(results()).toBeNull();
    expect(screen.queryByText("Loading results")).toBeNull();
    expect(container.querySelector(".opacity-60")).toBeNull();
  });

  it("dims the results and marks them busy only once the wait passes 300 ms", () => {
    const { container } = setup(response([snapshotItem()], { totalCount: 5 }), filters(), {
      isLoading: true,
    });
    act(() => void vi.advanceTimersByTime(299));
    expect(results()).toBeNull();
    act(() => void vi.advanceTimersByTime(1));

    const busy = results()!;
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.className).toContain("opacity-60");
    expect(within(busy).getAllByRole("link")).toHaveLength(1);
    expect(screen.getByText("Loading results").className).toContain("sr-only");
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
  });

  it("undims at once when the results arrive", () => {
    const { rerender, container } = setup(response([snapshotItem()]), filters(), { isLoading: true });
    act(() => void vi.advanceTimersByTime(300));
    expect(results()).not.toBeNull();

    rerender(
      <CatalogueResults
        result={response([snapshotItem(), modelInputItem()], { totalCount: 2 })}
        filters={filters()}
        facets={FACETS}
        isLoading={false}
        error={false}
        onChange={vi.fn()}
        onClearAll={vi.fn()}
        onRetry={vi.fn()}
        onToggleTag={vi.fn()}
        onToggleKeyword={vi.fn()}
        onToggleSubcategory={vi.fn()}
      />
    );
    expect(results()).toBeNull();
    expect(container.querySelector(".opacity-60")).toBeNull();
    expect(screen.queryByText("Loading results")).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });
});

describe("CatalogueResults past the last page", () => {
  it("says the page is past the end, not that nothing is published, and offers the last page", () => {
    const { onChange } = setup(response([], { totalCount: 11, totalPages: 2 }), filters({ page: 3 }));
    expect(screen.queryByText("Nothing has been published yet")).toBeNull();
    expect(screen.queryByText("No results match these filters")).toBeNull();
    expect(screen.getByText("This page is past the last page")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Go to the last page" }));
    expect(onChange).toHaveBeenCalledWith({ page: 2 });
  });
});
