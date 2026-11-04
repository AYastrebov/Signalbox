# Multi-node proxy panels: Marzban, Marzneshin, Remnawave — lessons for shoes-panel

Clones (depth 1, read-only) under `scratchpad/refs/`: `Gozargah_Marzban`, `Gozargah_Marzban-node`,
`marzneshin_marzneshin`, `marzneshin_marznode`, `remnawave_backend` (the real panel; `remnawave/panel` is only the
docs site), `remnawave_node`. Paths below are relative to `refs/`. Items marked (docs) come from my knowledge of the
projects' docs, not from code I checked here.

## 1. Panel ↔ node protocol

| | Marzban | Marzneshin | Remnawave |
|---|---|---|---|
| Transport | REST over HTTPS + WS `/logs` (or legacy rpyc) — `Gozargah_Marzban-node/rest_service.py`; stats are read **directly from xray's gRPC API port** on the node (`app/xray/node.py`, `api_port`) | gRPC (grpclib), bidi/streaming — `marzneshin_marznode/marznode/service/service.proto` (`SyncUsers(stream)`, `RepopulateUsers`, `FetchUsersStats`, `RestartBackend`, `StreamBackendLogs`) | HTTPS REST (NestJS), JSON — `remnawave_node/src/modules/{xray-core,handler,stats}/*.controller.ts` |
| Direction | Panel → node | Panel → node | Panel → node |
| Auth | Panel has one self-signed cert (DB table `TLS`, `app/db/crud.py:get_tls_certificate`); admin copies it to node as `SSL_CLIENT_CERT_FILE`; node does mTLS with it as CA. Node cert self-generated (`certificate.py`, RSA-4096, 100-yr). **Panel does not verify the node cert** (`ssl.CERT_NONE`, `SANIgnoringAdaptor` in `app/xray/node.py`). REST additionally needs a `session_id` from `/connect`. | mTLS: node self-generates keypair, trusts panel's client cert file (`marznode/marznode.py:33-51`); has `INSECURE` mode that disables TLS altogether. | Strongest: panel runs an internal CA (`remnawave_backend/src/common/utils/certs/generate-certs.util.ts`, `modules/keygen`). Enrollment = one `SECRET_KEY` env blob = base64 JSON `{caCertPem, nodeCertPem, nodeKeyPem, jwtPublicKey}` (`remnawave_node/src/common/utils/decode-node-payload/decode-node-payload.ts`). Node serves TLS 1.3 with `requestCert + rejectUnauthorized` (`src/main.ts:~87`) **and** requires a JWT signed by the panel's private key (`common/guards/jwt-guards`); bad auth → socket destroyed. Optional SNI check. |
| Enrollment | Manual: copy panel cert to node, add node address/port in panel | Same pattern | Create node in UI → copy `SECRET_KEY` → paste into node compose `.env` |
| Panel offline | Node keeps running last xray config (until it restarts; it holds nothing on disk). No limits enforced, no stats collected. Marzban node: a *new* `/connect` from anyone with the cert **stops the core** and takes over (`rest_service.py:connect`). | marznode keeps users in `MemoryStorage` (`marznode/storage/memory.py`); restart = empty user set until panel reconnects. Panel monitor loop (`app/marznode/grpclib.py:_monitor_channel`) every 10 s; on reconnect does `_sync()` = `FetchBackends` + full `RepopulateUsers`. | Node keeps running xray; restart → idle until panel calls `/start` with full config. Panel health-checks and re-pushes. |

## 2. Where state lives / push vs pull

All three: **panel is the single source of truth, nodes are (nearly) stateless executors; config is pushed.**
- Marzban: panel renders the *entire* xray JSON per node, ships it on `/start`/`/restart`; user add/remove via xray gRPC `AlterInbound` on the node's API port (`app/xray/operations.py`).
- Marzneshin: split ownership — node owns its **backend config** (xray/hysteria/sing-box file on disk, `xray_config.json`), panel owns **users** and fetches inbounds from the node (`FetchBackends`) — inbounds are *discovered*, not defined in the panel. Panel can edit the node config remotely (`FetchBackendConfig`/`RestartBackend`).
- Remnawave: panel owns "Config Profiles" (xray JSON templates) assigned to nodes; push via `/start` with `internals.hashes` (per-inbound user-set hashes, `@remnawave/hashed-set`) — node skips core restart if hashes match (`remnawave_node/src/modules/xray-core/xray.service.ts:152-193`). Incremental `ADD_USERS/REMOVE_USERS` without restart (`handler.controller.ts`).

## 3. Users across nodes

- Marzban: user has `proxies` (per protocol creds) + `inbounds` exclusion; "hosts" (per-inbound address/port/SNI/host overrides, placeholders like `{USERNAME}`, `{DATA_LEFT}`) are panel-side; templates via `app/routers/user_template.py`.
- Marzneshin: **one secret `key` per user** (`app/models/user.py:54`, `secrets.token_hex(16)`); node derives protocol creds deterministically: `uuid = xxh128(key)`, password = hex hash (`marznode/utils/key_gen.py`). Users bound to **Services** (= sets of inbounds); admins scoped to services. Hosts: `InboundHost` with `weight`, `is_disabled`, `chain` (chained/fragment hosts), `universal` hosts (`app/db/models.py:320-410`).
- Remnawave: user stores `vlessUuid`, `trojanPassword`, `ssPassword` explicitly (`prisma/schema.prisma:46`); **Internal Squads** = sets of inbounds a user gets; **External Squads** customize subscription templates per group; `HostsToNodes` maps hosts to nodes.

## 4. Traffic accounting and limits

- Collection: panel **polls** every N s and nodes return deltas (xray stats with reset). Marzban `app/jobs/record_usages.py` (`record_user_usages`, per-node `usage_coefficient` multiplier, also per-admin totals); Marzneshin `app/tasks/record_usages.py` via `FetchUsersStats`; Remnawave BullMQ queue `src/queue/_nodes/processors/record-user-usage.processor.ts` → `NodesUserUsageHistory`.
- Aggregation: sum across nodes into `used_traffic` on the user row; per-node daily history tables for charts.
- Enforcement: always **panel-side**: periodic `review_users` job flips status to `limited`/`expired` and pushes removal to all nodes (Marzban `app/jobs/review_users.py`). Lag = poll interval + review interval; overshoot possible.
- Resets: strategy enum (Remnawave `NO_RESET|DAY|WEEK|MONTH|MONTH_ROLLING`; Marzban `data_limit_reset_strategy`, hourly job `app/jobs/reset_user_data_usage.py`). `on_hold` (Marzban/Marzneshin: expiry starts at first connection).
- Device limits: Remnawave `hwidDeviceLimit` enforced at **subscription fetch** using `x-hwid` header (`src/common/utils/extract-hwid-headers/`, `HwidUserDevices` table) — not at the proxy. IP lists via node `GET_USER_IP_LIST` + nftables plugin to drop IPs.

## 5. Subscriptions

- URL: Marzban `/sub/{token}` — token = base64(username,ts)+10-char truncated `sha256(data+secret)` (not HMAC) or legacy JWT (`app/utils/jwt.py:47-75`); revocation via `sub_revoked_at`. Marzneshin `/sub/{username}/{key}` and `/{client_type}`, `/info`, `/usage` (`app/routes/subscription.py`) — **the URL contains the credential seed**. Remnawave `/{shortUuid}` with `subRevokedAt`, separate subscription-page service.
- Formats: base64 links (v2ray), Clash, Clash-Meta, sing-box, Outline, xray JSON (`Gozargah_Marzban/app/subscription/{clash,singbox,v2ray,outline}.py`).
- Client detection: UA regex chain (`Gozargah_Marzban/app/routers/subscription.py:80-110`, incl. version-gated v2rayN/NG); `Accept: text/html` → HTML landing page. Remnawave generalizes into DB-stored **subscription-response-rules** (match on headers → format/template) — `src/modules/subscription-response-rules`.
- Headers: `subscription-userinfo: upload=;download=;total=;expire=`, `profile-title` (base64), `profile-update-interval`, `support-url`, `profile-web-page-url`, `content-disposition`.
- Templating: Jinja templates for Clash/sing-box/xray (`marzneshin_marzneshin/app/templates/{sing-box,xray}.json`); Remnawave `SubscriptionTemplate` table edited in UI.
- Overrides: per-host address/port/SNI/host/path/ALPN/fingerprint, randomized address lists, placeholders.

## 6. Panel auth

- Marzban: `Admin.is_sudo` binary; non-sudo admins see only their users; JWT; Telegram bot (`app/telegram`), Discord webhook, generic webhooks with retry (`app/jobs/send_notifications.py`), no audit log.
- Marzneshin: admins scoped by services, flags `all_services_access`, `modify_users_access`, `enabled` (`app/db/models.py:72`); webhooks (`app/webhooks.py`), notifications.
- Remnawave: `Admin.role`, **passkeys/WebAuthn** (`Passkeys` model), OAuth/Telegram login (docs), `ApiTokens` table for automation, webhooks with signature + Telegram notifications (docs). Subscription request history (`UserSubscriptionRequestHistory`) acts as a partial audit.

## 7. Ops

- Marzban: single container, SQLite default (`config.py:7`) or MySQL/MariaDB; Alembic (62 migrations). Node: compose with `network_mode: host`.
- Marzneshin: same stack, SQLite/MySQL, Alembic; marznode container with host net.
- Remnawave: backend + Postgres 18 + Valkey (Redis) + separate subscription-page container (`docker-compose-prod.yml`), Prisma migrations, BullMQ workers; node is one container with xray embedded (`network_mode: host`), configured purely by env. Backups: pg_dump scripts (community). Upgrades: image tag bumps; panel↔node API version check.

## 8. Recommendations for shoes-panel

**Copy:**
1. **Remnawave-style one-blob enrollment**: hub mints a per-agent CA-signed cert + hub public key; operator pastes one `SHOES_ADMIN_ENROLL=<base64>` into the agent. mTLS (TLS 1.3, `rejectUnauthorized`) + short-lived signed JWT on every request. Hub must **pin/verify the agent cert** (Marzban's `CERT_NONE` is the anti-pattern).
2. **Hash-gated config apply** (Remnawave `internals.hashes`): send desired config + content hash; agent skips SIGHUP if unchanged. Natural fit for "config revisions".
3. **Reconcile on reconnect** (Marzneshin `_sync`): monitor loop; on reconnect compare desired-state revision and repopulate. Idempotent "full desired state" API beats incremental deltas.
4. **Single user secret → derived per-node creds** (Marzneshin `key_gen.py`), but use HMAC-SHA256(user_secret, node_id‖protocol) rather than unkeyed xxh128 so one node's leak doesn't reveal others, and rotate by changing the secret.
5. **Service/Squad groupings** (user → set of listeners across nodes) and **host overrides** (public address/SNI per node, independent of listener bind address).
6. **Subscription**: opaque random token (not username, not credential seed), revocable (`sub_revoked_at`), `subscription-userinfo` + `profile-*` headers, `Accept: text/html` landing, DB-driven UA→format rules instead of hardcoded regex.
7. Per-node `usage_coefficient`, reset strategies enum, `on_hold`, threshold notifications with dedupe table (Marzban `NotificationReminder`).
8. Scoped admins (Marzneshin services + capability flags) and API tokens as separate table; webhooks signed with HMAC.

**Avoid:**
- Marzban node session takeover: any client with the cert calling `/connect` stops the core. Agent must never stop proxying because of control-plane events.
- Marzneshin `INSECURE` mode and node running without client cert (Marzban rpyc logs a warning and continues) — refuse to start without auth.
- Credential seed in the subscription URL (Marzneshin `/sub/{username}/{key}`) and truncated unkeyed-hash tokens (Marzban) — use 128-bit+ random tokens, compare in constant time.
- Panel-only enforcement with long poll lag; and losing in-flight deltas when the panel is down (xray stats are read-and-reset).
- Heavy infra (Postgres+Redis+queues) for a small fleet — Remnawave needs it at scale; SQLite is fine here.
- 1000 MB JSON body limit on the node (Remnawave `main.ts`) — cap bodies.

**Stateless vs stateful for our design:** the references are stateless because xray keeps per-user counters and the panel polls them. shoes has no per-user counters and needs a SIGHUP + file to apply config, so the agent must keep at least: last applied config + revision hash (so a restart restores service without the hub) and a local traffic/connection-derived accounting buffer (so nothing is lost while the hub is down; hub pulls with a cursor/ack instead of read-and-reset). Keep the **hub authoritative for desired state** (users, groups, templates, limits), with agents caching desired state and holding **observed** state (usage history, applied revision). Enforcement of expiry/quota should run on the agent too, from the cached desired state, so limits hold while the hub is offline.
