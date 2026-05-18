# Spec 12 — Browser Notifications

**Status:** planned · **Priority:** P2 · **Difficulty:** S · **Related:** [06-telegram-bot.md](06-telegram-bot.md)

## Goal

Native browser notifications for peer state changes when the panel tab is open in the background — a read-only counterpart to the Telegram bot. Operator pins the tab, gets a desktop toast when a peer goes offline / a tunnel goes silent.

Zero backend, zero new container — just the Notifications API and the WebSocket data already streaming.

## Non-goals

- Push notifications when the tab is closed. That needs a service worker + a push service (FCM / VAPID), substantial scope. Document as a future option.
- Per-peer subscription granularity in the UI. The user enables a *rule*; the rule applies to all peers / tunnels on the active server.
- Notification history within the panel. The browser's own notification center handles that.
- Audio alerts.

## UX

### Permission flow

User opens **Settings → Notifications**:

```
Browser notifications

Status: Not enabled
[ Enable notifications ]
```

Clicking the button calls `Notification.requestPermission()`. On grant, the section unlocks rule toggles. On deny, the section shows guidance on how to re-enable in the browser settings and disables the toggles.

Never call `requestPermission()` automatically — only in response to an explicit user action. Browsers penalize and operators dislike unsolicited prompts.

### Rule toggles

```
Notify me when…

☑ A peer goes offline       (handshake gap > 5 min)
☑ A peer comes back online
☐ A tunnel has no handshakes for 15 min
☑ The server becomes unreachable
☑ The server recovers
```

Each toggle is independent. Mute durations available via a small "snooze" menu next to each toggle: snooze 1h / 4h / 24h.

### Notification body

```
[●] Peer offline
    laptop-andrey · no handshake for 5 min
```

Click → opens the panel tab in the foreground and routes to that peer's detail page. The `Notification` instance's `onclick` calls `window.focus()` + `router.push('/s/<id>/peers/<peerId>')`.

## Architecture

### Composable: `useBrowserNotifications` (`src/composables/useBrowserNotifications.ts`)

```ts
type Permission = 'granted' | 'denied' | 'default' | 'unsupported'
type RuleId = 'peer.offline' | 'peer.online' | 'tunnel.silent' | 'server.down' | 'server.up'

export function useBrowserNotifications() {
  const permission = ref<Permission>(initial())
  async function request(): Promise<Permission>
  function notify(opts: { title: string; body: string; tag: string; onClick?: () => void }): void
  return { permission, request, notify }
}
```

`tag` is critical: setting `tag` on `new Notification()` collapses duplicates (e.g. an online/offline flap doesn't spam). Tag scheme: `<serverId>:<rule>:<entity>`.

### Rule engine

Reuses the rule definitions from the Telegram bot spec but runs in-browser. Lives in a Pinia store `useNotificationRulesStore`:

State:

- `rules: Ref<Record<RuleId, { enabled: boolean; snoozeUntil?: number }>>` (persisted to localStorage via the settings store).

Logic:

- On every WebSocket frame (or stats fetch), `evaluateRules(prevSnapshot, currentSnapshot)` runs.
- For each enabled, non-snoozed rule, diff snapshots and emit `notify({ … })` for each transition.

The rule engine is a pure function — input two snapshots + rule state, output a list of notifications. Easy to unit-test with Vitest.

### Components

```
src/components/settings/
  SettingsNotifications.vue       section card in the Settings view
  NotificationRuleRow.vue         per-rule toggle + snooze menu
```

The Settings view (spec 04) hosts this section. When `permission !== 'granted'`, the rule rows are visible but disabled, with a banner above them prompting to enable.

### Dedupe with the Telegram bot

If the operator also runs the Telegram bot (spec 06), both will fire on the same events. That's fine and intentional — different surfaces, different latencies. No coordination needed.

### State persistence and snooze

Rule on/off + snooze deadlines persist in `localStorage` under `panel.notifications.v1`. Snoozes expire client-side; if the tab is closed during a snooze it resumes when reopened, based on the wall clock.

## Implementation steps

1. **`useBrowserNotifications`** with the Permission API wrapper and a `notify` helper that handles `tag`-based collapsing.
2. **`useNotificationRulesStore`** + rule evaluation function (Vitest tests).
3. **Hook evaluator** into the stats stream — wherever `useTrafficHistoryStore` already consumes WS frames, fire `evaluateRules` afterwards.
4. **`SettingsNotifications.vue`** section + `NotificationRuleRow.vue` component.
5. **i18n** strings for notification titles and bodies.

## Risks & open questions

- **`Notification` API only works on secure contexts.** `https://` or `http://localhost`. Detect and hide the section gracefully on insecure-context deployments (LAN over `http://`), with a one-line explanation.
- **Browsers throttle background-tab notifications.** Chrome rate-limits to a handful per minute per origin; Safari is stricter. Acceptable — operators with a noisy fleet should use Telegram.
- **Tab focus** behavior: `notification.onclick` then `window.focus()` works in Chromium, doesn't in Firefox where the user has to click into the tab manually. We send the route push regardless; on next focus they land on the right page.
- **i18n at notification time.** The title/body are translated via `t()` at the moment of firing — works because `vue-i18n`'s global instance is available outside of components.
- **Mute persistence** in a private window: localStorage is per-session, so mutes vanish with the window. Acceptable.

## Acceptance criteria

- [ ] Section visible in Settings on a secure-context deployment, hidden otherwise with a clear note.
- [ ] Permission prompt fires only on user click.
- [ ] Toggle changes persist across reload.
- [ ] Snoozing a rule prevents notifications until the deadline; toggling off clears the snooze.
- [ ] Notification click focuses the tab and routes to the relevant peer / dashboard.
- [ ] Same `(rule, entity)` does not fire twice within a single state (no flap-storm).
- [ ] Rule evaluator covered by Vitest unit tests.
- [ ] All UI copy translated via spec 08.
