<script setup lang="ts">
import { onMounted, ref } from "vue";
import { getPricing, type Pricing } from "../api/products";

const props = defineProps<{ productId: number }>();
const pricing = ref<Pricing>();
const error = ref("");

onMounted(async () => {
  try {
    pricing.value = await getPricing(props.productId);
  } catch (err) {
    error.value = (err as Error).message;
  }
});
</script>

<template>
  <p v-if="error" class="error">{{ error }}</p>
  <form v-else-if="pricing" class="price-editor" @submit.prevent>
    <h1>{{ pricing.name }}</h1>
    <label>Price (EUR) <input v-model.number="pricing.price" type="number" step="0.01" /></label>
  </form>
  <p v-else>Loading...</p>
</template>
