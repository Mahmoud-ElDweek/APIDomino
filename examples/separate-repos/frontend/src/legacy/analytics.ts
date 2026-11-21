import axios from "axios";

/** Legacy tracking code: untyped axios call, so the compiler cannot see what it reads. */
export async function trackProductView(id: number): Promise<string> {
  const res = await axios.get("/products/" + id);
  const productKey = res.data.id;
  return `product-view:${productKey}`;
}
