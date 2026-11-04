# Spec 19 — Proxies and rules

**Status:** implemented ([#47](https://github.com/AYastrebov/shoes-panel/issues/47)) · **Priority:** P1 · **Difficulty:** M · **Depends on:** [16-clash-api-client.md](16-clash-api-client.md)

## Goal

Two views that explain, and partly control, routing as shoes understands it. Upstream shoes supports selector switching and latency tests, so this is the zashboard feature set built into the panel.

- **Proxies:**
  - every group and exit, with its health and live traffic;
  - switch selectors;
  - run latency tests.
- **Rules:** the rule list per listener, with each rule's target and how much traffic is matching it right now.

## Non-goals

- Editing rules or groups. That's [21](21-config-editor.md).
- Lifetime bytes per exit. shoes has no per-outbound counters; only open connections are measurable.
- Resetting a selector to its `default`. shoes answers `DELETE /proxies/:name` with 400.

## UX

### Proxies (`/proxies`)

**Groups come first, as cards.** Each card shows:

- name, a type badge (Selector / URL test / Load balance) and a UDP badge;
- members as rows: name, protocol badge, last delay (colour band plus number; "—" if unprobed, "timeout" if the last sample failed) and a small sparkline of `history`;
- live share of the group's traffic, from `/connections` frames whose `chains` contain the member.

Per group type:

- **Selector:**
  - the current member (`now`) is marked;
  - clicking another member does `PUT /proxies/:group {name}`, optimistically, and rolls back on error;
  - a note says the switch only affects new connections, and whether it persists (unknown to the API, so the note links to the docs on `cache_file_path`).
- **URL test:**
  - shows `health` (unprobed/healthy/dead/stale) as text plus a shape;
  - shows `now` and `udpNow` when they differ, and `testUrl`;
  - manual selection is disabled: shoes rejects it.
- **Load balance:** members only, no selection.

Group actions:

- **Test group:** runs `GET /group/:name/delay?url=<testUrl or default>&timeout=5000`.
  - Members missing from the result failed.
  - A group over 1024 members can't be probed: show shoes' message.
- **Test** on a member: runs `GET /proxies/:name/delay`. 504 shows "timeout"; 503 shows "failed".

**Exits follow**, as a grid. `Relay` nodes show their hops as a breadcrumb. `DIRECT` and `REJECT` are collapsed behind "show built-ins".

**Probe URL:** set in settings, default `https://www.gstatic.com/generate_204`. A URL-test group uses its own `testUrl`. shoes runs at most 16 probes at once, so the UI caps concurrent single-node tests at 8.

**Card click** jumps to Connections filtered by that proxy.

### Rules (`/rules`)

- **One section per listener** (`rule.shoes.inbound`), in config order.
  - Within a section, an ordered table: `#`, criteria (the `payload` after `"<inbound> (<scope>): "`), scope when not `root`, and target.
  - Inherited rules get an "inherited" tag.
- **Target chip** coloured by kind (group, exit, `DIRECT`, `REJECT`), and always labelled in text.
- **Live hit column:** open connections whose `rulePayload` equals the rule's `payload`, and their combined rate. A rule with traffic gets a small accent dot before its hit count. (It shipped as an edge bar first; that was replaced because the Impeccable detector flags it as a side-tab anti-pattern, and the hit cell already carries the signal.)
- **Search** filters by criteria or target.

## Architecture

```
views/ProxiesView.vue, views/RulesView.vue
components/proxies/GroupCard.vue, MemberRow.vue, ExitCard.vue, ProtocolBadge.vue, DelayBadge.vue
components/rules/RulesSection.vue, RuleTargetChip.vue
composables/useProxies.ts   GET /proxies on mount + every 5 s while visible; select() and test() update it in place
```

As built:

- **Badges and helpers:** there is also `DelaySparkline.vue`. The helpers live in `utils/delay.ts` (delay state and bands), `utils/proxyLoad.ts` (live load per proxy, per group member and per rule) and `utils/rules.ts` (sections, criteria, target kind).
- **Limiter:** `lib/limit.ts` is the probe limiter, shared app-wide at 8.
- **Probe URL:** a setting under Settings → Appearance ("Latency test URL", stored as `settings.probeUrl`).
- **The 8-probe cap counts probes, not requests.** shoes probes a group's members concurrently (up to 16), so a group test takes one limiter slot per member. Groups with more than 8 members are tested member by member through the limiter instead. That keeps the cap, at the cost of shoes' own group-probe bookkeeping for those groups.
- **One switch per group at a time.** Its members can't be picked until the pending switch settles, so a late failure can't roll back a later success. Queued tests are dropped when the view goes away, so they can't reach a server picked afterwards.
- **Delay display:** a manual test result shows *timeout* (504) or *failed* (503 or other) exactly. History alone can't tell them apart, since shoes records both as delay 0, so a failed last sample shows as *timeout*, as the spec says. A manual result holds only until a newer history sample arrives (an automatic URL-test probe, say). Member tests use the URL of the group whose card they're in; exits on their own use the setting.
- **URL-test groups:** the current member is marked *active* (not *selected*), and the UDP incumbent gets a *UDP* tag when it differs.
- **Mock:** a group test now moves a URL-test group to its fastest healthy member, and `jp-tuic` sometimes answers 504.

Live rates reuse `utils/rates.ts` from spec 18. Add both routes to the sidebar.

## Implementation steps

1. `useProxies`, with visibility-aware polling and optimistic `select()`.
2. Proxies view: group cards (selector picker, URL-test health), exits, protocol and delay badges.
3. Latency tests: per member and per group, with a concurrency cap and the probe URL setting.
4. Rules view: per-listener sections, live hits, search.
5. Cross-links: proxy → connections, rule target → proxy.
6. Mock: already has a selector, a URL-test group, a load-balance group, delay history and the 400/503 paths.

## Acceptance criteria

- [x] Switching a selector in the mock updates `now` and new connections follow it.
- [x] A failed switch rolls back, and shows shoes' message.
- [x] URL-test groups show health in text; their member rows aren't clickable for selection.
- [x] Latency tests show delay, timeout and failure distinctly, and never run more than 8 at once.
- [x] Rules are grouped by listener, and REJECT targets are distinct by text, not colour alone.
- [x] Polling stops while the tab is hidden.
- [x] Usable at 375 px.

Verified in headless Chromium against the mock at 375, 768 and 1280 px, with no horizontal page scroll:

- Switching `proxy` to `jp-tuic` stuck.
- A group test on `auto` reported Healthy, with one member failed.
- A rule's target chip opened `/proxies#proxy-auto` scrolled to the card.

Unit tests cover the rollback, the visibility-aware polling, the three probe outcomes, the 8-probe cap and the group-test refusal. The status codes come from upstream `src/clash_api/router.rs`: 400 `Must be a Selector`, 504 `Timeout`, 503 `delay test failed or unavailable`, and 400 `group exceeds probe member limit`.
