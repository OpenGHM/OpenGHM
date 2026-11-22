import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ModelInput } from "@/lib/repository/types";

vi.mock("@/lib/repository/actions", () => ({ fetchModelInputById: vi.fn() }));

import { fetchModelInputById } from "@/lib/repository/actions";
import { fakeDataset } from "@/lib/workspace/fixtures";
import {
  effectiveModelInputIds,
  useCatalogueModelInputs,
} from "@/lib/workspace/use-catalogue-model-input";

const fetchMock = vi.mocked(fetchModelInputById);
const entry = { id: "mi-1", about: { name: "Network" } } as ModelInput;
const other = { id: "mi-2", about: { name: "Climate" } } as ModelInput;

beforeEach(() => {
  fetchMock.mockReset();
});
afterEach(cleanup);

describe("useCatalogueModelInputs", () => {
  it("is undefined while looking, then one answer per id, in order", async () => {
    fetchMock.mockImplementation(async (id) => (id === "mi-1" ? entry : other));
    const { result } = renderHook(() => useCatalogueModelInputs(["mi-1", "mi-2"]));
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toEqual([entry, other]));
    expect(fetchMock).toHaveBeenCalledWith("mi-1");
    expect(fetchMock).toHaveBeenCalledWith("mi-2");
  });

  it("is null for an id the catalogue does not hold", async () => {
    fetchMock.mockResolvedValue(null);
    const { result } = renderHook(() => useCatalogueModelInputs(["mi-1"]));
    await waitFor(() => expect(result.current).toEqual([null]));
  });

  it("is null for an id whose lookup fails, and keeps the others", async () => {
    fetchMock.mockImplementation(async (id) => {
      if (id === "mi-1") throw new Error("down");
      return other;
    });
    const { result } = renderHook(() => useCatalogueModelInputs(["mi-1", "mi-2"]));
    await waitFor(() => expect(result.current).toEqual([null, other]));
  });

  it("is empty at once for no ids, and looks nothing up", () => {
    const { result } = renderHook(() => useCatalogueModelInputs([]));
    expect(result.current).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads different ids as looking again, never as the old answer", async () => {
    fetchMock.mockResolvedValueOnce(entry).mockReturnValueOnce(new Promise(() => {}));
    const { result, rerender } = renderHook(({ ids }) => useCatalogueModelInputs(ids), {
      initialProps: { ids: ["mi-1"] },
    });
    await waitFor(() => expect(result.current).toEqual([entry]));
    rerender({ ids: ["mi-2"] });
    expect(result.current).toBeUndefined();
  });
});

describe("effectiveModelInputIds", () => {
  it("is the draft's own list, else the snapshot's own list, else none", () => {
    const snapshot = fakeDataset();
    expect(effectiveModelInputIds(["mine", "yours"], snapshot)).toEqual(["mine", "yours"]);
    expect(effectiveModelInputIds([], snapshot)).toEqual(["fake-model-input-id"]);
    expect(effectiveModelInputIds(null, snapshot)).toEqual(["fake-model-input-id"]);
    expect(effectiveModelInputIds(null, null)).toEqual([]);
  });
});
