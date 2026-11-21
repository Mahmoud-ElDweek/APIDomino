import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import ProductCard from "../src/components/ProductCard.vue";

describe("ProductCard", () => {
  it("renders name and price", () => {
    const wrapper = mount(ProductCard, { props: { name: "Domino Set", price: 19.99 } });
    expect(wrapper.find("h2").text()).toBe("Domino Set");
    expect(wrapper.find(".price").text()).toBe("19.99 EUR");
  });
});
