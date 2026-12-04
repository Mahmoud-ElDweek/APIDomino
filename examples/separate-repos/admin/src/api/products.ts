import { client } from "./client";
import type { components } from "./schema";

/** What the admin edits. It never reads the product's id field, only the id in the URL. */
export type Pricing = Pick<components["schemas"]["ProductDto"], "name" | "price">;

export async function getPricing(productId: number): Promise<Pricing> {
  const { data, error } = await client.GET("/products/{id}", { params: { path: { id: productId } } });
  if (error || !data) throw new Error(`Product ${productId} could not be loaded`);
  return { name: data.name, price: data.price };
}
