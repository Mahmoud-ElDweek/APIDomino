<script setup lang="ts">
/** Presentational card. Depends only on name and price, never on the product id. */
defineProps<{ name: string; price: number }>();
</script>

<template>
  <article class="product-card">
    <h2>{{ name }}</h2>
    <span class="price">{{ price.toFixed(2) }} EUR</span>
  </article>
</template>
