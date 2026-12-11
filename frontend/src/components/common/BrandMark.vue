<script setup lang="ts">
// A semaphore signal with its arm raised (the line is clear) over a set of
// points: the signal an operator sets, and the route it opens.
withDefaults(defineProps<{ size?: number }>(), { size: 28 })
</script>

<template>
  <svg aria-hidden="true" class="brand-mark" :width="size" :height="size" viewBox="0 0 28 28" fill="none">
    <path d="M4.5 22.5h19M14.5 22.5c4 0 4-5.5 9-5.5" stroke="var(--accent)" stroke-width="1.4" stroke-linecap="round" opacity="0.45"/>
    <path d="M9 22.5V5.5" stroke="var(--accent)" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M9 9l10.5-4.7" stroke="var(--accent)" stroke-width="4" stroke-linecap="round"/>
    <circle cx="9" cy="15.5" r="2.5" fill="var(--accent)"/>
  </svg>
</template>
