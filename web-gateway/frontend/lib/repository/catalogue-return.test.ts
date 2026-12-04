import { beforeEach, describe, expect, it } from "vitest";
import { catalogueReturnHref, recalledCatalogueQuery, rememberCatalogueQuery } from "./catalogue-return";

describe("catalogue return", () => {
  beforeEach(() => window.sessionStorage.clear());

  it("is the plain catalogue when nothing is stored", () => {
    expect(catalogueReturnHref()).toBe("/repository");
  });

  it("returns the stored query on /repository", () => {
    rememberCatalogueQuery("q=wbm&tag=climate");
    expect(recalledCatalogueQuery()).toBe("q=wbm&tag=climate");
    expect(catalogueReturnHref()).toBe("/repository?q=wbm&tag=climate");
  });

  it("drops a leading ? and keeps only the query", () => {
    rememberCatalogueQuery("?view=list");
    expect(catalogueReturnHref()).toBe("/repository?view=list");
  });

  it("clears the memory when the filters are cleared", () => {
    rememberCatalogueQuery("q=a");
    rememberCatalogueQuery("");
    expect(catalogueReturnHref()).toBe("/repository");
  });

  it("survives sessionStorage being unavailable", () => {
    const real = window.sessionStorage;
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() {
        throw new Error("denied");
      },
    });
    try {
      expect(() => rememberCatalogueQuery("q=a")).not.toThrow();
      expect(catalogueReturnHref()).toBe("/repository");
    } finally {
      Object.defineProperty(window, "sessionStorage", { configurable: true, value: real });
    }
  });
});
