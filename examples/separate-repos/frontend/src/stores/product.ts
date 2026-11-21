import { defineStore } from "pinia";
import { ref } from "vue";
import { getProduct, type Product } from "../api/products";

export const useProductStore = defineStore("product", () => {
  const product = ref<Product | null>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);

  async function load(id: number): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      product.value = await getProduct(id);
    } catch (err) {
      error.value = (err as Error).message;
    } finally {
      loading.value = false;
    }
  }

  return { product, loading, error, load };
});
