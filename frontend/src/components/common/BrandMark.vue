<script setup lang="ts">
// One inbound fanning out to two outbounds — the shape of every shoes route.
withDefaults(defineProps<{ size?: number }>(), { size: 28 })
</script>

<template>
  <svg aria-hidden="true" class="brand-mark" :width="size" :height="size" viewBox="0 0 28 28" fill="none">
    <path d="M7.5 20H11c4.5 0 3.5-12 8-12h1.5" stroke="var(--accent)" stroke-width="1.6" stroke-linecap="round"/>
    <path d="M7.5 20h13" stroke="var(--accent)" stroke-width="1.2" stroke-linecap="round" stroke-dasharray="1.5 2.5" opacity="0.45"/>
    <circle cx="5" cy="20" r="2.5" fill="var(--accent)"/>
    <circle cx="23" cy="8" r="2.5" stroke="var(--accent)" stroke-width="1.6"/>
    <circle cx="23" cy="20" r="2" stroke="var(--accent)" stroke-width="1.2" opacity="0.45"/>
  </svg>
</template>
