import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProductDetails from "../src/components/ProductDetails.vue";
import { mockApi } from "./helpers/mockFromSpec";

describe("ProductDetails", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mockApi("GET", "/products/{id}");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows the product reference number", async () => {
    const wrapper = mount(ProductDetails, { props: { productId: 42 } });
    await flushPromises();
    expect(wrapper.find(".sku").text()).toBe("Product #42");
  });

  it("shows name and price", async () => {
    const wrapper = mount(ProductDetails, { props: { productId: 42 } });
    await flushPromises();
    expect(wrapper.find("h1").text()).toBe("Domino Set");
    expect(wrapper.find(".price").text()).toBe("19.99 EUR");
  });
});
