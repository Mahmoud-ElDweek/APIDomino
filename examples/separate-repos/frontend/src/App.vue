<script setup lang="ts">
import ProductCard from "./components/ProductCard.vue";
import ProductDetails from "./components/ProductDetails.vue";
</script>

<template>
  <main>
    <ProductDetails :product-id="42" />
    <ProductCard name="Featured domino" :price="9.5" />
  </main>
</template>
