import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getProduct } from "../src/api/products";
import { CartService } from "../src/services/CartService";
import { mockApi } from "./helpers/mockFromSpec";

describe("CartService", () => {
  beforeEach(() => mockApi("GET", "/products/{id}"));
  afterEach(() => vi.unstubAllGlobals());

  it("keys cart lines by product id", async () => {
    const cart = new CartService();
    const product = await getProduct(42);
    cart.addToCart(product);
    cart.addToCart(product, 2);
    expect(cart.items()).toEqual([{ productId: 42, name: "Domino Set", unitPrice: 19.99, quantity: 3 }]);
  });

  it("computes the total", async () => {
    const cart = new CartService();
    cart.addToCart(await getProduct(42), 2);
    expect(cart.total()).toBeCloseTo(39.98);
  });
});
