<script setup lang="ts">
import SidebarNav from './components/sidebar/SidebarNav.vue'
import { useTheme } from './composables/useTheme'

// Initialize theme (applies data-theme attribute to <html>)
useTheme()
</script>

<template>
  <div class="app-layout">
    <SidebarNav />
    <main class="main-content">
      <RouterView v-slot="{ Component }">
        <Transition name="fade" mode="out-in">
          <component :is="Component" />
        </Transition>
      </RouterView>
    </main>
  </div>
</template>

<style scoped>
.app-layout {
  display: flex;
  min-height: 100vh;
}

.main-content {
  flex: 1;
  margin-left: var(--sidebar-width);
  padding: 32px 40px;
  max-width: 1200px;
}

@media (max-width: 768px) {
  .main-content {
    margin-left: 0;
    padding: 80px 16px 24px;
  }
}
</style>
