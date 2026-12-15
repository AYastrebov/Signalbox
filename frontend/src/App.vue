<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import SidebarNav from './components/sidebar/SidebarNav.vue'
import HubHealth from './components/common/HubHealth.vue'
import UpdateBanner from './components/common/UpdateBanner.vue'
import { useHubStatusWatch } from './composables/useHubStatusWatch'
import { getAppMode } from './lib/app-mode'

const route = useRoute()
const hub = getAppMode() === 'hub'
if (hub) useHubStatusWatch()
const isBlank = computed(() => route.meta.blank === true)
</script>

<template>
  <div class="app-layout" :class="{ 'blank-layout': isBlank }">
    <SidebarNav v-if="!isBlank" />
    <main class="main-content" :class="{ 'full-width': isBlank }">
      <HubHealth v-if="hub && !isBlank" />
      <RouterView v-slot="{ Component }">
        <Transition name="fade" mode="out-in">
          <component :is="Component" />
        </Transition>
      </RouterView>
    </main>
    <UpdateBanner />
  </div>
</template>

<style scoped>
.app-layout {
  display: flex;
  min-height: 100vh;
}

.blank-layout {
  display: block;
}

.main-content {
  flex: 1;
  /* A flex item defaults to its content's min width; wide tables must not stretch the page. */
  min-width: 0;
  margin-left: var(--sidebar-width);
  padding: 32px 40px;
  max-width: 1200px;
}

.main-content.full-width {
  margin-left: 0;
  max-width: none;
  padding: 0;
}

/* Large monitors: bump max-width and outer padding so content uses the
   available real estate instead of sitting in a 1200 px column. */
@media (min-width: 1920px) {
  .main-content {
    max-width: 1440px;
    padding: 40px 56px;
  }
}

@media (min-width: 2560px) {
  .main-content {
    max-width: 1680px;
    padding: 48px 72px;
  }
}

@media (min-width: 3440px) {
  .main-content {
    max-width: 2000px;
    padding: 56px 88px;
  }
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

  .main-content.full-width {
    padding-top: max(16px, env(safe-area-inset-top, 0px));
  }
}

@media (max-width: 480px) {
  .main-content {
    padding-right: max(12px, env(safe-area-inset-right, 0px));
    padding-left: max(12px, env(safe-area-inset-left, 0px));
  }
}
</style>
