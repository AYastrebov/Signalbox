# Spec 19 — Outbounds and rules

**Status:** planned · **Priority:** P1 · **Difficulty:** S · **Depends on:** [16-clash-api-client.md](16-clash-api-client.md)

## Goal

Two read-only views that explain the routing config as shoes understands it:

- **Outbounds:** every exit and every group, with live and lifetime traffic.
- **Rules:** the ordered rule list, with the exit each rule sends to and how much traffic is matching it right now.

## Non-goals

- **Changing group selection.** shoes returns 405 on `PUT /proxies/{name}` today, and groups are load-balanced rather than selectors. When shoes adds selection, a follow-up adds a picker; detect support with an `OPTIONS` call or by version.
- **Latency tests.** `/proxies/{name}/delay` returns 405. If shoes implements it, add a "test" button per outbound.
- **Editing rules.** That's [21](21-config-editor.md).

## UX

### Outbounds (`/outbounds`)

- **Groups** come first, as cards. Each card shows:
  - name, type, UDP badge;
  - members as chips, each with its live share of the group's traffic;
  - combined lifetime bytes.
- **Exits** follow, as a grid of cards. Each card shows:
  - name and a protocol badge (`Vless`, `Hysteria2`, `WireGuard`, …), plus a UDP badge;
  - live ↓/s and ↑/s, computed from `/connections` frames whose `chains[0]` is this exit;
  - open connections;
  - lifetime bytes from `/proxies` (`upload`/`download`), refreshed every 5 s;
  - membership: which groups contain it.
- **Rule references:** clicking an exit lists the rules that route to it, linking to the Rules view.
- **Hidden:** `GLOBAL` (shoes synthesises it; it isn't user config) unless "show internal" is toggled.
- **Card click:** jumps to Connections filtered by that exit.

### Rules (`/rules`)

- An ordered table: `#`, type, payload, target. The target is a chip coloured by kind: group, exit, `REJECT`, or `chain`.
- **Live hit column:** open connections whose `rule` and `rulePayload` match, and their combined rate. A rule with traffic gets a subtle accent bar.
- **Rule sets:** `RuleSet` payloads (`"3 masks, sets: geosite-ru"`) are shown as-is, with a note that the full mask list lives in the config. The editor in spec 21 can expand them.
- **Search:** filters by payload or target.
- **Listener origin:** shoes concatenates every listener's rules in start order and doesn't say which listener a rule belongs to. The UI states this ("Rules from all listeners, in listener start order") rather than guessing. The shoes-admin spec proposes tagging rules with their listener.

## Architecture

```
views/OutboundsView.vue, views/RulesView.vue
components/outbounds/GroupCard.vue, ExitCard.vue, ProtocolBadge.vue
components/rules/RulesTable.vue, RuleTargetChip.vue
composables/useProxies.ts   GET /proxies on mount + every 5 s while visible (document.visibilityState)
```

Live rates reuse `utils/rates.ts` from spec 18. Add both routes to the sidebar.

## Implementation steps

1. `useProxies` with visibility-aware polling.
2. Outbounds view: groups, exits, protocol badges.
3. Rules view: table, live hits, search.
4. Cross-links: outbound → connections, outbound → rules, rule target → outbound.
5. Mock: enough rules and exits to show every target kind.

## Acceptance criteria

- [ ] Every exit and group in the mock shows correct lifetime bytes and live rates.
- [ ] REJECT rules are visually distinct by text and pattern, not colour alone.
- [ ] Polling stops while the tab is hidden.
- [ ] Usable at 375 px.
