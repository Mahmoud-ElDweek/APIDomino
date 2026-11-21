<script setup lang="ts">
import { storeToRefs } from "pinia";
import { onMounted } from "vue";
import { useProductStore } from "../stores/product";

const props = defineProps<{ productId: number }>();
const store = useProductStore();
const { product, loading } = storeToRefs(store);

onMounted(() => store.load(props.productId));
</script>

<template>
  <p v-if="loading">Loading...</p>
  <section v-else-if="product" class="product-details">
    <h1>{{ product.name }}</h1>
    <p class="sku">Product #{{ product.id }}</p>
    <p class="price">{{ product.price.toFixed(2) }} EUR</p>
  </section>
</template>
