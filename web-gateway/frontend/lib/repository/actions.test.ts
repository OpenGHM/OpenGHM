import { beforeEach, describe, expect, it, vi } from "vitest";

const { get, getApiClient } = vi.hoisted(() => {
  const get = vi.fn();
  return { get, getApiClient: vi.fn(async () => ({ get })) };
});
vi.mock("@/lib/api-client", () => ({ getApiClient }));

import { fetchCatalogue, fetchMine, fetchSnapshots, fetchWbmCode } from "./actions";
import { EMPTY_CATALOGUE_FILTERS } from "./catalogue";

beforeEach(() => {
  get.mockReset();
  getApiClient.mockClear();
});

describe("fetchMine", () => {
  it("asks for the caller's own published items, with the session's client, and returns the body", async () => {
    const body = { items: [{ id: "snap-1", kind: "snapshot" }] };
    get.mockResolvedValue({ data: body });

    await expect(fetchMine()).resolves.toBe(body);

    expect(getApiClient).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledWith("/api/v1/repository/mine");
  });

  it("lets a failure through, a 401 included, for the page to decide on", async () => {
    const unauthorized = { response: { status: 401 } };
    get.mockRejectedValue(unauthorized);

    await expect(fetchMine()).rejects.toBe(unauthorized);
  });
});

describe("fetchWbmCode", () => {
  it("reads the public list of WBM code versions and returns the body", async () => {
    const body = {
      versions: [{ version: "21.0.0", treeHash: "a".repeat(64), status: "withdrawn", published: "2026-01-01", reason: "bad" }],
      current: [],
      latest: null,
      readable: true,
    };
    get.mockResolvedValue({ data: body });

    await expect(fetchWbmCode()).resolves.toBe(body);

    expect(getApiClient).toHaveBeenCalledWith({ allowAnonymous: true });
    expect(get).toHaveBeenCalledWith("/api/v1/wbm-code");
  });

  it("answers null when the call fails, so a page that only adds a sentence goes on without it", async () => {
    get.mockRejectedValue(new Error("down"));
    await expect(fetchWbmCode()).resolves.toBeNull();
  });
});

describe("fetchSnapshots", () => {
  it("is the catalogue's own query with the type fixed to snapshot, a page of twelve, and the filters unchanged", async () => {
    const body = { items: [], totalCount: 0, totalPages: 1, page: 1, facets: {} };
    get.mockResolvedValue({ data: body });

    const filters = {
      ...EMPTY_CATALOGUE_FILTERS,
      searchQuery: " wbm ",
      tag: ["tutorial", "publication"],
      yearStart: 2000,
      spatialResMax: 0.25,
      page: 2,
    };
    await expect(fetchSnapshots(filters)).resolves.toBe(body);

    expect(get).toHaveBeenCalledWith("/api/v1/repository/catalogue", {
      params: {
        sort: "relevance",
        page: 2,
        page_size: 12,
        q: "wbm",
        type: ["snapshot"],
        tag: ["tutorial", "publication"],
        year_start: 2000,
        spatial_res_max: 0.25,
      },
    });
  });

  it("sends the region box as north, south, east and west only when all four are set", async () => {
    get.mockResolvedValue({ data: {} });
    const box = { boxNorth: 10, boxSouth: -10, boxEast: -170, boxWest: 170 };
    await fetchCatalogue({ ...EMPTY_CATALOGUE_FILTERS, ...box });
    expect(get.mock.calls[0][1].params).toMatchObject({ north: 10, south: -10, east: -170, west: 170 });

    get.mockClear();
    await fetchCatalogue({ ...EMPTY_CATALOGUE_FILTERS, ...box, boxWest: null });
    const params = get.mock.calls[0][1].params;
    expect(["north", "south", "east", "west"].filter((k) => k in params)).toEqual([]);
  });

  it("replaces a type the filters hold, so the picker never lists a model input", async () => {
    get.mockResolvedValue({ data: {} });
    await fetchSnapshots({ ...EMPTY_CATALOGUE_FILTERS, type: ["model-input"] });
    expect(get.mock.calls[0][1].params.type).toEqual(["snapshot"]);
  });

  it("leaves the repository's own page size alone", async () => {
    get.mockResolvedValue({ data: {} });
    await fetchCatalogue(EMPTY_CATALOGUE_FILTERS);
    expect(get.mock.calls[0][1].params.page_size).toBe(10);
  });
});

describe("fetchCatalogue with a category the catalogue lacks", () => {
  const facets = { category: [{ value: "Soil", label: "Soil", count: 2 }] };

  it("asks again without it, so a mistyped link lists everything instead of nothing", async () => {
    get.mockResolvedValueOnce({ data: { items: [], facets } }).mockResolvedValueOnce({ data: { items: [1], facets } });
    const out = await fetchCatalogue({ ...EMPTY_CATALOGUE_FILTERS, category: ["nope", "Soil"] });
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[1][1].params.category).toEqual(["Soil"]);
    expect(out).toEqual({ items: [1], facets });
  });

  it("does not ask again for a known category, and cleans the search text", async () => {
    get.mockResolvedValue({ data: { items: [], facets } });
    await fetchCatalogue({ ...EMPTY_CATALOGUE_FILTERS, category: ["Soil"], searchQuery: "a\u0000b" + "c".repeat(500) });
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][1].params.q).toBe(("ab" + "c".repeat(500)).slice(0, 200));
  });
});
