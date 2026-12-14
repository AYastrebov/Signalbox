<script setup lang="ts">
/** The sidebar's 18 px line icons, by name. */
defineProps<{ name: string }>()
</script>

<template>
  <svg aria-hidden="true" v-if="name === 'grid'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <rect x="1" y="1" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
    <rect x="10.5" y="1" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
    <rect x="1" y="10.5" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
    <rect x="10.5" y="10.5" width="6.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'connections'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <path d="M2 5h9.5M2 5l2.5-2.5M2 5l2.5 2.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M16 13H6.5M16 13l-2.5-2.5M16 13l-2.5 2.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M11.5 5c1.5 0 2 1 2 2v1M6.5 13c-1.5 0-2-1-2-2v-1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'proxies'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <circle cx="3.5" cy="9" r="2" stroke="currentColor" stroke-width="1.4"/>
    <circle cx="14.5" cy="3.5" r="2" stroke="currentColor" stroke-width="1.4"/>
    <circle cx="14.5" cy="9" r="2" stroke="currentColor" stroke-width="1.4"/>
    <circle cx="14.5" cy="14.5" r="2" stroke="currentColor" stroke-width="1.4"/>
    <path d="M5.5 9h7M5.2 8l7.4-3.6M5.2 10l7.4 3.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'rules'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <path d="M2 4h3M2 9h3M2 14h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
    <path d="M8 4h8M8 9h6M8 14h7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'logs'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <rect x="1.5" y="2" width="15" height="14" rx="2" stroke="currentColor" stroke-width="1.4"/>
    <path d="M4.5 6.5l2 1.75-2 1.75" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M8.5 10.5h5M4.5 13h9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'listeners'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <circle cx="4" cy="9" r="2.5" stroke="currentColor" stroke-width="1.4"/>
    <path d="M6.5 9H16M12.5 5.5L16 9l-3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'users'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <circle cx="7" cy="6" r="2.75" stroke="currentColor" stroke-width="1.4"/>
    <path d="M2 15c0-2.75 2.25-4.5 5-4.5s5 1.75 5 4.5M12 3.5a2.75 2.75 0 010 5M13.5 11c1.6.7 2.5 2.1 2.5 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'exits'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <path d="M2 9h8.5M7 5.5L10.5 9 7 12.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="14" cy="9" r="2.5" stroke="currentColor" stroke-width="1.4"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'routing'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <circle cx="3.5" cy="9" r="1.75" stroke="currentColor" stroke-width="1.4"/>
    <path d="M5.25 9H8c1.5 0 2-4.5 4-4.5h3M8 9c1.5 0 2 4.5 4 4.5h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'certificates'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <rect x="2" y="3" width="14" height="9.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
    <path d="M5 6.5h5M5 9h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
    <circle cx="12.5" cy="11.5" r="2" stroke="currentColor" stroke-width="1.4"/>
    <path d="M11.5 13.3V16l1-0.7 1 0.7v-2.7" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'global'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <path d="M3 4.5h1.4M7.6 4.5H15M3 9h6.9M13.1 9H15M3 13.5h3.4M9.6 13.5H15" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
    <circle cx="6" cy="4.5" r="1.6" stroke="currentColor" stroke-width="1.4"/>
    <circle cx="11.5" cy="9" r="1.6" stroke="currentColor" stroke-width="1.4"/>
    <circle cx="8" cy="13.5" r="1.6" stroke="currentColor" stroke-width="1.4"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'config'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <path d="M5.5 5L2 9l3.5 4M12.5 5L16 9l-3.5 4M10.5 3.5l-3 11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'settings'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <circle cx="9" cy="9" r="2.5" stroke="currentColor" stroke-width="1.4"/>
    <path d="M14.5 9.5a5.5 5.5 0 00-11 0" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M9 2v2M9 14v2M2 9h2M14 9h2M4.05 4.05l1.41 1.41M12.54 12.54l1.41 1.41M4.05 13.95l1.41-1.41M12.54 5.46l1.41-1.41" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'activity'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <path d="M1.5 9.5h3l2-5.5 3.5 10 2-4.5h4.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>
  <svg aria-hidden="true" v-else-if="name === 'more'" class="nav-icon" width="18" height="18" viewBox="0 0 18 18" fill="none">
    <circle cx="3.5" cy="9" r="1.5" fill="currentColor"/>
    <circle cx="9" cy="9" r="1.5" fill="currentColor"/>
    <circle cx="14.5" cy="9" r="1.5" fill="currentColor"/>
  </svg>
</template>

<style scoped>
.nav-icon {
  flex-shrink: 0;
}
</style>
