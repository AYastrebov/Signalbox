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

@media (max-width: 1024px) {
  .main-content {
    padding: 28px 28px;
  }
}

@media (max-width: 768px) {
  .main-content {
    margin-left: 0;
    /* Top offset clears the horizontal sidebar bar (~68px with new padding +
       36px logo). Side padding honors notched safe-area insets. */
    padding-top: calc(76px + env(safe-area-inset-top, 0px));
    padding-right: max(16px, env(safe-area-inset-right, 0px));
    padding-bottom: calc(28px + env(safe-area-inset-bottom, 0px));
    padding-left: max(16px, env(safe-area-inset-left, 0px));
  }
}

@media (max-width: 480px) {
  .main-content {
    padding-right: max(12px, env(safe-area-inset-right, 0px));
    padding-left: max(12px, env(safe-area-inset-left, 0px));
  }
}
</style>
