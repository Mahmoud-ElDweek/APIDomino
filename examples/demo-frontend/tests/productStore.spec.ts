import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProductStore } from "../src/stores/product";
import { mockApi } from "./helpers/mockFromSpec";

describe("product store", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mockApi("GET", "/products/{id}");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("loads a product and clears the loading flag", async () => {
    const store = useProductStore();
    await store.load(42);
    expect(store.loading).toBe(false);
    expect(store.error).toBeNull();
    expect(store.product?.name).toBe("Domino Set");
    expect(store.product?.price).toBe(19.99);
  });
});
