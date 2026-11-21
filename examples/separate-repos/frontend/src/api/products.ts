import { client } from "./client";
import type { components } from "./schema";

export type Product = components["schemas"]["ProductDto"];

export async function getProduct(id: number): Promise<Product> {
  const { data, error } = await client.GET("/products/{id}", { params: { path: { id } } });
  if (error || !data) throw new Error(`Product ${id} could not be loaded`);
  return data;
}
