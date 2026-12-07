<script setup lang="ts">
// A link as a QR code, drawn here in the browser as inline SVG, so the link never leaves the
// page (specs/29-share-links.md). Dark modules on a light plate in both themes: a scanner needs
// the contrast, so these two colours are fixed and not theme tokens. The quiet zone is the
// standard's four modules. The accessible name says whose code it is, never the link.
import qrcode from 'qrcode-generator'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{ text: string; label: string }>()
const { t } = useI18n()

const QUIET = 4

const code = computed(() => {
  // Type 0 picks the smallest version that fits; M recovers 15 % of a damaged code.
  const qr = qrcode(0, 'M')
  qr.addData(props.text, 'Byte')
  try {
    qr.make()
  } catch {
    // Past what the largest code holds, 2331 bytes: a config with long signature packets.
    return null
  }
  const n = qr.getModuleCount()
  let d = ''
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) d += `M${c + QUIET} ${r + QUIET}h1v1h-1z`
    }
  }
  return { size: n + QUIET * 2, d }
})
</script>

<template>
  <svg v-if="code" class="qr" :viewBox="`0 0 ${code.size} ${code.size}`" role="img" :aria-label="label" shape-rendering="crispEdges" data-test="share-qr">
    <rect class="qr-plate" :width="code.size" :height="code.size" />
    <path class="qr-modules" :d="code.d" />
  </svg>
  <p v-else class="qr-none" data-test="share-qr-none">{{ t('listeners.share.tooLong') }}</p>
</template>

<style scoped>
.qr {
  display: block;
  width: min(100%, 17rem);
  height: auto;
  border-radius: var(--radius-sm);
}

.qr-none {
  margin: 0;
  font-size: 0.82rem;
  color: var(--text-secondary);
}

/* Fixed, not theme tokens: a QR code is read by a camera, dark on light. */
.qr-plate {
  fill: #fff;
}

.qr-modules {
  fill: #000;
}
</style>
