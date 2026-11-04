<script setup lang="ts">
import { ref, computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useServerStore, type ServerInput } from '../../stores/server'
import DataCard from '../common/DataCard.vue'
import ServerForm from './ServerForm.vue'
import ConfirmDestructive from './ConfirmDestructive.vue'

const serverStore = useServerStore()
const { servers, activeServerId } = storeToRefs(serverStore)

const showAdd = ref(false)
const editingId = ref<string | null>(null)
const deletingId = ref<string | null>(null)
// The decrypted secret of the server being edited. In passphrase mode the
// stored token is ciphertext; the form must show (and re-seal) the plain one.
const editingToken = ref('')
const editError = ref<string | null>(null)

const editingServer = computed(() => {
  if (!editingId.value) return undefined
  const s = servers.value.find((sv) => sv.id === editingId.value)
  if (!s) return undefined
  return { id: s.id, name: s.name, url: s.url, token: editingToken.value }
})

async function startEdit(id: string) {
  editError.value = null
  try {
    editingToken.value = (await serverStore.getResolvedToken(id)) ?? ''
    editingId.value = id
  } catch (e) {
    editError.value = `Couldn't decrypt this server's secret: ${(e as Error).message}`
  }
}

function cancelEdit() {
  editingId.value = null
  editingToken.value = ''
}

async function addServer(input: ServerInput) {
  // The async variant seals the secret in passphrase mode; the sync one doesn't.
  await serverStore.addServerAsync(input)
  showAdd.value = false
}

async function updateServer(input: ServerInput) {
  if (!editingId.value) return
  await serverStore.updateServerAsync(editingId.value, { name: input.name, url: input.url, token: input.token })
  cancelEdit()
}

function removeServer() {
  if (deletingId.value) {
    serverStore.removeServer(deletingId.value)
    deletingId.value = null
  }
}

function confirmDelete(id: string) {
  deletingId.value = id
}

function setActive(id: string) {
  serverStore.setActive(id)
}
</script>

<template>
  <DataCard title="Servers">
    <div class="servers-section">
      <p v-if="editError" class="edit-error" role="alert">{{ editError }}</p>
      <div v-if="servers.length === 0" class="empty-state">
        No servers configured.
      </div>

      <div v-else class="server-list">
        <div
          v-for="server in servers"
          :key="server.id"
          class="server-row"
          :class="{ active: server.id === activeServerId }"
        >
          <div class="server-info" @click="setActive(server.id)">
            <span class="server-name">{{ server.name }}</span>
            <span class="server-url">{{ server.url }}</span>
          </div>
          <div class="server-actions">
            <button
              v-if="server.id !== activeServerId"
              class="action-btn"
              title="Set active"
              @click="setActive(server.id)"
            >
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none">
                <circle cx="7" cy="7" r="4" stroke="currentColor" stroke-width="1.3" opacity="0.5"/>
                <circle cx="7" cy="7" r="2" fill="currentColor"/>
              </svg>
            </button>
            <span v-else class="active-badge">Active</span>
            <button class="action-btn" title="Edit" @click="startEdit(server.id)">
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none">
                <path d="M2 10l1-1 6-6 1.5 1.5-6 6-1 1H2v-1.5z" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
            <button class="action-btn danger" title="Delete" @click="confirmDelete(server.id)">
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none">
                <path d="M2 4h10M5 4V2.5a1 1 0 011-1h2a1 1 0 011 1V4M5.5 7v3M8.5 7v3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
              </svg>
            </button>
          </div>

          <ServerForm
            v-if="editingId === server.id"
            :open="true"
            :initial="editingServer"
            submit-label="Update"
            :id-prefix="`server-edit-${server.id}`"
            @submit="updateServer"
            @cancel="cancelEdit"
          />
        </div>
      </div>

      <button v-if="!showAdd" class="add-btn" @click="showAdd = true">
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none">
          <line x1="7" y1="2" x2="7" y2="12" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          <line x1="2" y1="7" x2="12" y2="7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
        </svg>
        Add server
      </button>

      <ServerForm
        v-if="showAdd"
        :open="true"
        submit-label="Add"
        id-prefix="server-add"
        @submit="addServer"
        @cancel="showAdd = false"
      />
    </div>

    <ConfirmDestructive
      :open="deletingId !== null"
      title="Delete server"
      description="This server will be removed from the registry. You can re-add it later."
      confirm-text="delete"
      @confirm="removeServer"
      @cancel="deletingId = null"
    />
  </DataCard>
</template>

<style scoped>
.servers-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.edit-error {
  font-size: 0.8rem;
  color: var(--danger);
}

.empty-state {
  font-size: 0.85rem;
  color: var(--text-muted);
  padding: 12px 0;
}

.server-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.server-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  transition: border-color 0.2s;
}

.server-row.active {
  border-color: var(--border-accent);
}

.server-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  cursor: pointer;
  flex: 1;
  min-width: 0;
}

.server-name {
  font-weight: 500;
  font-size: 0.9rem;
  color: var(--text-primary);
}

.server-url {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  color: var(--text-muted);
  word-break: break-all;
}

.server-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s, border-color 0.2s;
}

.action-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.action-btn.danger:hover {
  color: var(--danger);
  border-color: var(--danger-border);
}

.active-badge {
  font-size: 0.65rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--accent);
  background: var(--accent-glow);
  border: 1px solid var(--border-accent);
  padding: 2px 8px;
  border-radius: 3px;
}

.add-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-elevated);
  color: var(--text-secondary);
  font-family: var(--font-display);
  font-size: 0.82rem;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s, border-color 0.2s;
  align-self: flex-start;
  min-height: 40px;
}

.add-btn:hover {
  border-color: var(--border-accent);
  color: var(--text-primary);
  background: var(--bg-hover);
}

@media (max-width: 540px) {
  .server-row {
    padding: 10px 12px;
  }

  .server-actions {
    gap: 4px;
  }
}

@media (max-width: 768px), (pointer: coarse) {
  .action-btn {
    width: 44px;
    height: 44px;
  }

  .add-btn {
    min-height: 44px;
  }
}
</style>
