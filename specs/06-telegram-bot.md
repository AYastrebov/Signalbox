# Spec 06 — Telegram Bot Integration

**Status:** planned · **Priority:** P2 · **Difficulty:** XL · **Depends on:** API-side write endpoints (see Dependencies)

## Goal

A self-hosted Telegram bot that connects to one or more docker-amneziawg API servers and gives the operator:

- **Push notifications**: peer comes online / goes offline, handshake gap > threshold, traffic spike, API unreachable.
- **Quick actions** via inline buttons: list peers, fetch peer config, fetch peer QR, restart tunnel, enable/disable peer, add a new peer.
- **Multi-operator support**: a small allow-list of Telegram user IDs that the bot accepts commands from.

The "feel" target is the popular 3x-ui bot — a single chat window where the operator can both watch and act.

## Non-goals

- Hosting the bot inside the docker-amneziawg container. Different lifecycle, different risk surface — keep it separate.
- A general-purpose bot framework. This bot does one thing.
- End-user (peer) self-service via Telegram. The bot is for the operator(s) only.
- Replacing the panel UI. The bot is for short-lived interactions; the panel is for sit-down work.

## Where it lives

A new component in this repository (not a separate repo): `bot/` directory at the panel repo root.

```
docker-amneziawg-web-panel/
├── frontend/        SPA (existing)
├── bot/             new — Telegram bot
└── specs/
```

Rationale: panel and bot consume the same API contract, share TypeScript types from `frontend/src/types/api.ts`, and benefit from one set of release notes. A monorepo with two top-level apps is enough — no need for a workspace tool like turborepo or nx at this size.

## Tech stack

| Choice | Why |
|---|---|
| **TypeScript** | Reuses types from `frontend/src/types/api.ts` (move to `shared/types/api.ts` and re-export from both apps). |
| **Node.js (LTS)** | Same runtime as the SPA build, one less language to maintain. |
| **`grammy`** | Modern Telegram bot framework, good TS support, scenes/conversations API for multi-step flows. Alternative: `telegraf` — too dated; `node-telegram-bot-api` — too low-level. |
| **SQLite via `better-sqlite3`** | Local state (subscriptions, notification dedupe, allow-list). Fits in a single file mounted as a volume. No external DB. |
| **`node-cron`** | Polling cadence for notification rules. |

## Dependencies on the API repo

The bot needs **write actions** on the docker-amneziawg API. Today the API is read-only. Required endpoint additions, in priority order:

1. `POST /api/v1/peers` — add peer (body: `{ name }`).
2. `DELETE /api/v1/peers/:id` — remove peer.
3. `PATCH /api/v1/peers/:id` — enable / disable peer (toggles via temporary AllowedIPs strip or `wg set` `remove`/re-add).
4. `POST /api/v1/tunnels/:name/restart` — bounce a tunnel.

Notification-only features (online/offline detection, handshake gaps, traffic spikes) work with the existing read-only API and can ship before the writes land. **Phase the bot accordingly:**

- **Phase A (read-only)**: notifications + read-only commands (`/peers`, `/peer <id>`, `/config <id>`, `/qr <id>`, `/status`).
- **Phase B (writes)**: `/add`, `/remove`, `/enable`, `/disable`, `/restart`.

Phase A is shippable without touching the API at all. Phase B unblocks once the API grows write support.

## UX (Telegram chat surface)

### Commands

| Command | Phase | Description |
|---|---|---|
| `/start` | A | Welcome + allow-list check. |
| `/servers` | A | List registered servers with active marker. Inline buttons to switch. |
| `/status` | A | Active server's health: tunnels, online peers, uptime, last handshake. |
| `/peers` | A | Paged list of peers, inline buttons for `Config`, `QR`, `Stats`. |
| `/peer <id\|name>` | A | Single peer detail. |
| `/config <id>` | A | Sends the `.conf` file as a document attachment. |
| `/qr <id>` | A | Sends the QR PNG. |
| `/watch <rule>` | A | Subscribe this chat to a notification rule (see Notifications). |
| `/mute <rule>` | A | Pause a rule for a duration. |
| `/add <name>` | B | Adds a peer, returns config + QR. |
| `/remove <id>` | B | Confirm via inline button, then delete. |
| `/enable <id>` / `/disable <id>` | B | Toggle peer access. |
| `/restart <tunnel>` | B | Bounce a tunnel. |
| `/help` | A | Lists commands. |

Long-running actions show a "typing..." indicator while in flight (`bot.api.sendChatAction(chatId, 'typing')`).

Inline buttons use `callback_data` namespaces: `peer:<id>:config`, `peer:<id>:qr`, `tunnel:<name>:restart`, etc., to keep handler dispatch table-driven and easy to grep.

### Notification rules

Each subscription is `(chat_id, server_id, rule)`. Built-in rules:

- `peer.online` / `peer.offline` — fires when a peer transitions across an "online" threshold (handshake within last 3 minutes by default).
- `peer.handshake.gap` — fires when a previously-online peer has had no handshake for N minutes (default 15, configurable).
- `peer.traffic.spike` — fires when a peer's rx/tx delta over a 5-minute window exceeds T (default 5 GB, configurable).
- `server.down` — fires when the API or WebSocket disconnects for >M consecutive polls.
- `server.up` — fires when a previously-down server comes back.

Notifications are deduped per `(chat_id, rule, entity_id)` — at most one notification per state transition. Stored in SQLite (`notifications_state` table).

A rendered notification:

```
🔴 server "berlin": peer "laptop-andrey" went offline
last handshake 17 min ago — IP 10.13.13.7
[ View peer ]   [ Mute 1h ]   [ Mute 24h ]
```

## Architecture

```
bot/
├── src/
│   ├── index.ts                  bootstrap, env validation, signal handling
│   ├── bot.ts                    grammy instance wiring
│   ├── commands/
│   │   ├── status.ts
│   │   ├── peers.ts
│   │   ├── peer.ts
│   │   ├── watch.ts
│   │   └── ...
│   ├── callbacks/                inline-button handlers (table-driven dispatcher)
│   ├── notifications/
│   │   ├── poller.ts             single cron-driven loop
│   │   ├── rules/
│   │   │   ├── peer-online.ts
│   │   │   ├── handshake-gap.ts
│   │   │   └── ...
│   │   └── dispatcher.ts         debounce + dedupe + format + send
│   ├── api/
│   │   ├── client.ts             typed fetch client mirroring frontend's useApi
│   │   └── types.ts              re-export from ../../shared/types/api.ts
│   ├── db/
│   │   ├── schema.sql
│   │   └── index.ts              better-sqlite3 wrapper
│   ├── config.ts                 env loading + validation (zod)
│   └── auth/                     allow-list + per-server token resolution
├── Dockerfile
├── package.json
├── tsconfig.json
└── README.md
```

### Configuration

A YAML file mounted at `/app/config.yaml`, validated with zod on boot. Example:

```yaml
telegram:
  token: ${TELEGRAM_BOT_TOKEN}
  allowedUserIds: [12345678, 98765432]
servers:
  - id: berlin
    name: Berlin
    url: https://vpn.example.com:8081
    token: ${BERLIN_API_TOKEN}
  - id: tokyo
    name: Tokyo
    url: https://vpn.tokyo.example.com:8081
    token: ${TOKYO_API_TOKEN}
notifications:
  defaultRules: [peer.online, peer.offline, server.down]
  pollIntervalSeconds: 30
  handshakeGapMinutes: 15
  trafficSpikeBytes: 5368709120
```

`${VAR}` expansion is supported for secrets, so the actual token never lives in the YAML on disk.

### Database schema

```sql
CREATE TABLE subscriptions (
  id INTEGER PRIMARY KEY,
  chat_id INTEGER NOT NULL,
  server_id TEXT NOT NULL,
  rule TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(chat_id, server_id, rule)
);

CREATE TABLE notifications_state (
  chat_id INTEGER NOT NULL,
  server_id TEXT NOT NULL,
  rule TEXT NOT NULL,
  entity_id TEXT NOT NULL,           -- peer id, tunnel name, etc.
  last_state TEXT NOT NULL,          -- 'online' | 'offline' | 'up' | 'down' | ...
  last_fired_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, server_id, rule, entity_id)
);

CREATE TABLE mutes (
  chat_id INTEGER NOT NULL,
  server_id TEXT NOT NULL,
  rule TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, server_id, rule)
);
```

All writes go through prepared statements; one connection per process.

### Polling loop

Single cron job ticks at the configured interval. For each server:

1. Fetch `/api/v1/server`, `/api/v1/tunnels`, `/api/v1/peers` in parallel.
2. Build a `ServerSnapshot` (current view).
3. For each enabled rule, diff against the previous snapshot stored in SQLite.
4. Emit notifications via the dispatcher, which respects mutes and dedupe.

Snapshots are kept in memory only (last + current). SQLite holds just the *fired* state, not the full timeline.

### Security

- **Allow-list enforcement** — global middleware that drops any update whose user id is not in `telegram.allowedUserIds`. Wrong users get no response (not even an error message) to avoid leaking that the bot exists.
- **Sensitive payloads** — `.conf` files and QR PNGs go in DMs only, never in groups. The bot refuses commands from group chats by default; opt-in per-server via a `allowedChatIds` field if needed.
- **Webhook vs. polling** — start with long polling (no inbound port required, runs anywhere). Add webhook mode (with HMAC secret check) later as an env-flagged option for users running behind a TLS-terminating proxy.
- **Token storage** — only in the env-resolved config; never logged. The dispatcher's error formatter scrubs `Authorization` headers and any base64 strings longer than 32 chars.

### Logging

Structured JSON logs to stdout (`pino`). Three levels: `info` for command activity, `warn` for handled errors (API timeout, unknown peer), `error` for unexpected exceptions. No request bodies logged.

## Build & release

A separate Docker image: `ghcr.io/ayastrebov/docker-amneziawg-bot`. Build workflow lives in this repo alongside the panel's workflow (spec 02).

Same multi-arch matrix (`linux/amd64`, `linux/arm64`). Image size target: ≤80 MB (node-alpine base + `better-sqlite3` native bindings).

Tag scheme matches the panel (spec 03). The bot's `package.json` `version` field stays in lockstep with the panel for simplicity — one tag, two images.

`docker-compose` example mounts a single volume for the SQLite file:

```yaml
services:
  awg-bot:
    image: ghcr.io/ayastrebov/docker-amneziawg-bot:latest
    environment:
      - TELEGRAM_BOT_TOKEN=...
      - BERLIN_API_TOKEN=...
    volumes:
      - ./bot-config.yaml:/app/config.yaml:ro
      - ./bot-data:/app/data
    restart: unless-stopped
```

## Implementation steps

Phase A (no API changes):

1. **Skeleton** — repo layout, `grammy` bootstrap, allow-list middleware, `/start` + `/help` commands.
2. **Config + db** — zod-validated YAML loader, SQLite schema + migrations.
3. **API client** — typed fetch with timeout + retry, shared types extracted to `shared/types/api.ts`.
4. **Read-only commands** — `/servers`, `/status`, `/peers`, `/peer`, `/config`, `/qr`.
5. **Subscriptions** — `/watch` and `/mute`, plus the cron-driven poller and `peer.online`/`peer.offline`/`server.down`/`server.up` rules.
6. **Handshake gap + traffic spike** rules.
7. **Dockerfile + GH Actions workflow** mirroring panel's build.

Phase B (after API write support lands):

8. **Write commands** — `/add`, `/remove`, `/enable`, `/disable`, `/restart`, each gated behind an inline confirmation button.
9. **Permission scopes** (future) — per-operator allow / read / write tiers in the YAML.

## Risks & open questions

- **API write endpoint design isn't this spec's job.** The API repo needs its own short spec for the four endpoints listed under Dependencies. Track separately.
- **Rate limits.** Telegram throttles to ~30 messages/sec per bot, ~1/sec per chat. With many subscribers + a noisy fleet, notifications must queue + coalesce. The dispatcher's per-chat queue handles this.
- **State drift** between snapshots when polling is slow. Mitigation: timestamp each snapshot with the API's response time; ignore transitions where snapshots are more than `interval × 3` apart.
- **Operator UX for inline buttons after restart.** Old `callback_data` payloads still work (no expiry from Telegram's side), but the bot state may not. Keep handlers stateless — derive everything from the callback payload + the database.
- **Long messages.** `/peers` on a 100-peer server overflows the 4096-char Telegram message limit. Paginate with `[Prev] [Next]` buttons, 10 per page.
- **Where the bot runs.** Operators may not want a second container. Document a docker-compose recipe that runs panel + bot side-by-side, and a "bot-only" recipe for those who skip the panel.

## Acceptance criteria

Phase A:

- [ ] Bot replies to `/start` only for allow-listed user ids.
- [ ] `/status` returns server health within 2 s.
- [ ] `/peers` paginates correctly past 10 entries.
- [ ] `/config` and `/qr` send valid files private-chat only.
- [ ] Subscribing to `peer.online` fires exactly once per online transition, deduped across restarts.
- [ ] `server.down` fires within 3× poll interval; `server.up` fires on recovery.
- [ ] Bot restart preserves subscriptions and notification dedupe state.
- [ ] Image published to GHCR with multi-arch tags matching the panel.

Phase B:

- [ ] `/add laptop` returns a working config and QR.
- [ ] `/remove`, `/disable`, `/enable`, `/restart` all require an inline-button confirmation.
- [ ] Write actions are audit-logged (chat id, command, result) to stdout.
