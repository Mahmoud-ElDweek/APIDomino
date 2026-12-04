import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import PriceEditor from "../src/components/PriceEditor.vue";

describe("PriceEditor", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("loads the product's name and price", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ name: "Domino Set", price: 19.99 }), { headers: { "Content-Type": "application/json" } }));
    const wrapper = mount(PriceEditor, { props: { productId: 42 } });
    await flushPromises();
    expect(wrapper.find("h1").text()).toBe("Domino Set");
    expect((wrapper.find("input").element as HTMLInputElement).value).toBe("19.99");
  });
});
