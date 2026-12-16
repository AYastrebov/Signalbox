<script setup lang="ts">
// The certificates that have no entry of their own: a listener names the file by path, or holds
// the PEM text (spec 36). Read-only here; each links to where it can be changed.
import { useI18n } from 'vue-i18n'
import type { Certificate } from '../../types/hub'
import type { UseRef } from '../config/entry-link'
import CertificateValidity from './CertificateValidity.vue'

export interface DirectCertificate {
  key: string
  certificate: Certificate
  usedBy: UseRef[]
}

defineProps<{ items: DirectCertificate[]; label: string }>()
const { t } = useI18n()
</script>

<template>
  <ul class="direct" :aria-label="label">
    <li v-for="item in items" :key="item.key" class="direct-row" data-test="direct-certificate">
      <p class="direct-name">{{ item.certificate.path ?? t('certificates.pem.text') }}</p>
      <CertificateValidity :certificate="item.certificate" />
      <p class="direct-used">
        <span class="direct-label">{{ t('exits.usedBy.label') }}</span>
        <span v-for="(u, i) in item.usedBy" :key="u.key"
          ><RouterLink v-if="u.to" :to="u.to" class="direct-link touch-target">{{ u.text }}</RouterLink><span v-else>{{ u.text }}</span
          ><template v-if="i < item.usedBy.length - 1">,</template></span
        >
      </p>
    </li>
  </ul>
</template>

<style scoped>
.direct {
  margin: 0;
  padding: 0;
  list-style: none;
}

.direct-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
}

.direct-row:last-child {
  border-bottom: none;
}

.direct-name {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.direct-used {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  margin: 0;
  font-size: 0.78rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.direct-label {
  color: var(--text-muted);
}

.direct-link {
  color: var(--accent);
  font-family: var(--font-mono);
  text-decoration: none;
}

.direct-link:hover {
  text-decoration: underline;
}

@media (max-width: 480px) {
  .direct-row {
    padding: 12px 8px;
  }
}
</style>
