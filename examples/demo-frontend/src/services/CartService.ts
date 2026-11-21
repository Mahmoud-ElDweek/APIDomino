import type { Product } from "../api/products";

export interface CartLine {
  productId: number;
  name: string;
  unitPrice: number;
  quantity: number;
}

export class CartService {
  private readonly lines = new Map<number, CartLine>();

  addToCart(product: Product, quantity = 1): CartLine {
    const existing = this.lines.get(product.id);
    if (existing) {
      existing.quantity += quantity;
      return existing;
    }
    const line: CartLine = { productId: product.id, name: product.name, unitPrice: product.price, quantity };
    this.lines.set(product.id, line);
    return line;
  }

  items(): CartLine[] {
    return [...this.lines.values()];
  }

  total(): number {
    return this.items().reduce((sum, l) => sum + l.unitPrice * l.quantity, 0);
  }
}
