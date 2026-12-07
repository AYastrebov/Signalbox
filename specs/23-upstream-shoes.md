# Spec 23 — Target upstream shoes

**Status:** implemented · **Priority:** P0 · **Difficulty:** M · **Issue:** #31

> **Superseded in part (2026-12-07).** The hub now runs a release of the owner's fork (`deploy/shoes-pins.env`), upstream master plus AmneziaWG, Phobos and `shoesScopeTotals`. Unlike the fork this spec left, it keeps upstream's controller, so the rest still holds.

## Goal

Build the panel against **upstream shoes** ([cfal/shoes](https://github.com/cfal/shoes), docs at [shoes-rs.github.io](https://shoes-rs.github.io/)), not the AYastrebov fork. The fork's panel-related work (the `clash-api` Cargo feature, `/metrics`, per-outbound counters) has drifted from upstream. Upstream now ships its own Clash-compatible controller, different in shape, and that is the controller people actually run.

## What upstream gives us (shoes 0.3.6)

- **The controller is always compiled in.** There's no Cargo feature: release binaries work as they are. FFI/mobile builds reject controller entries, so mobile is unaffected by construction.
- **Config is a top-level entry,** not a `clash_api:` block:
  - `- clash_api_address: …` with a required `secret` and exact-match `cors_origins`;
  - `clash_api_path` for a Unix socket;
  - optional `cache_file_path` for persisted selections;
  - optional `connection_notes`.
- **Reads:**
  - `/version`, `/configs` (rule mode only);
  - `/proxies` and `/group`, with Selector/LoadBalance/URLTest/Relay/Reject nodes and URL-test health;
  - `/rules`, projected per inbound;
  - `/connections`, with a config generation per flow and optional setup notes;
  - `/traffic`, which now also carries totals;
  - `/memory`;
  - `/logs`, with an optional structured format.
- **Writes the panel can use today:**
  - selector switching (`PUT /proxies/:name`);
  - node and group delay tests;
  - closing connections.
- **Gone compared with the fork:** `/metrics`, the `untracked` count, per-outbound byte counters on proxies, the log backlog, and the `category[tag]: [ts LEVEL target]` log payload.
- **Config changes:** shoes watches its config files and reloads after 5 s of quiet, or immediately on SIGHUP. `shoes check <file>` validates a config without starting anything. The CLI takes several config files.

The full reference is in [.claude/skills/shoes-panel/references/clash-api.md](../.claude/skills/shoes-panel/references/clash-api.md).

## What changed in the panel

| Area | Change |
|---|---|
| `types/api.ts` | Rewritten to the upstream shapes captured from a running 0.3.6: `Proxy` union with Relay/Reject/URLTest, `Rule.shoes.inbound`, UUID connection ids, `shoesGeneration`, `notes`, `TrafficFrame` totals, structured `LogFrame`. |
| `useApi` | Removed `fetchMetrics`. Added `selectProxy`, `testDelay` and `testGroupDelay`. `fetchGroups` returns an array. |
| `streams.ts` | Logs subscribe with `format=structured`. Memory ignores the initial `inuse: 0`. |
| `utils/logs.ts` | No payload parsing left: entries are `{seq, level, time, message}`. |
| Mock | Simulates an upstream instance: named listeners, selector + url-test + load-balance groups, per-inbound rules, selector PUT, delay probes with history, upstream status codes (404 for wrong methods, 501 for Mihomo-only controls, 204 for unknown connection ids). New contract test in `mock/__tests__/server.spec.ts`. |
| Dashboard | The Listeners card lists every listener from `/rules`, idle ones included. The Instance card drops Untracked and TUN, and adds Config generation, which goes up on every reload. |
| Server forms | The secret is required. Welcome copy points to `clash_api_address` and `cors_origins`. |

## Effect on the roadmap

**Phase 1 (observe) gets bigger, with no backend work.** Upstream supports selector switching and latency tests, so spec 19 becomes "Proxies and rules": groups with a member picker, URL-test health, latency tests and history. That's the zashboard feature set, built into the panel.

**Phase 2 (configure) no longer needs changes to the shoes engine.** `shoes-admin` becomes a standalone sidecar that lives outside the shoes repo:

- **Config ownership:** it writes `panel.shoes.yaml`. shoes is started with `shoes main.yaml panel.shoes.yaml`.
- **Validation:** it runs `shoes check` against the full file set before an atomic rename.
- **Reload:** shoes reloads by itself. The sidecar can send SIGHUP to skip the 5 s debounce.
- **Confirmation:** the panel confirms a reload by watching `shoesGeneration` go up, and the logs for a failure.

The old fork-side specs (`docs/specs/2026-10-12-shoes-admin.md` and `…-multi-user-and-per-user-stats.md` on the unpushed fork branch `docs/admin-and-multi-user-specs`) are superseded. Their sidecar API (`/api/v1/*`) still holds, minus `POST /shoes/reload`.

**Phase 3 (users and sharing) needs a decision.** Upstream inbounds take one credential each, except AnyTLS and VMess, which accept user lists. There are two ways forward:

- **(a) One named inbound per user,** each on its own port. This works today. Per-user traffic then comes from `/connections` grouped by `inboundName`.
- **(b) Upstream PRs to cfal/shoes** adding multi-user VLESS/Trojan/Hysteria2 and per-user stats.

Start with (a). Propose (b) upstream if the per-port model doesn't hold up.

## Verification

- `vue-tsc`, `npm test` (16 tests) and `npm run build` pass.
- Run against a real upstream build (cfal/shoes `79cfce6`, debug) with two named SOCKS listeners, a selector and a url-test group:
  - the dashboard showed live traffic, RSS, generation 1 and the idle second listener;
  - no console errors;
  - no horizontal scroll at 375 px.
- Selector PUT, leaf and group delay, and the 400/401/403/404/501 responses were checked with curl and match the mock.
