# 3x-ui reference notes (for shoes-panel / shoes-admin)

Source: shallow clone of MHSanaei/3x-ui (main, Nov 2026) at `scratchpad/refs/3x-ui`. Module `github.com/mhsanaei/3x-ui/v3`. All paths are relative to that checkout. Best map: `docs/architecture.md`. Read-only review; nothing was built or run.

Current stack: Go + Gin + GORM, SQLite by default (`/etc/x-ui/x-ui.db`), Postgres optional (`XUI_DB_TYPE`). React 19 + AntD SPA embedded via `go:embed`. Xray runs as a supervised child process, with mtg-multi for MTProto. AmneziaWG and TUIC run in-process.

## 1. Data model and config pipeline
- Models: `internal/database/model/model.go` (about 24 models). Core tables: `inbounds`, `clients` (`ClientRecord`), `client_inbounds` (many-to-many join with `FlowOverride`), `client_traffics` (`internal/xray/client_traffic.go`), `inbound_client_ips`, `outbound_traffics`, `settings` (key/value), `users`, `api_tokens` (SHA-256), `hosts` (subscription address/SNI overrides), `nodes`, plus node baseline and reset-queue tables. There is also `history_of_seeders`, which records one-off migrations so they run only once.
- History: clients used to live only as a JSON array inside `inbounds.settings`. That caused a lot of pain (one email shared across inbounds, slow scans). They have since been normalised into `clients` + `client_inbounds`. The `Client` struct (model.go:946) is still the in-memory JSON shape that gets rendered into Xray settings. Inbound `Settings`/`StreamSettings`/`Sniffing` stay as opaque JSON strings.
- Pipeline (`internal/web/service/xray.go`, `GetXrayConfig`): a template (`xrayTemplateConfig` setting) is merged with enabled inbounds and their enabled clients to build the full config. `tryHotApply` (`internal/xray/hot_diff.go`) pushes deltas over the Xray gRPC API (add/remove inbound or user). A structural change falls back to a full restart (`internal/xray/process.go`). Restarts are debounced through a `SetToNeedRestart` flag that a 30 s cron consumes. A 1 s job restarts Xray if it died.
- For shoes: there is no gRPC API, so every change means rewrite YAML, run `shoes check`, then SIGHUP. Copy the debounce/coalesce idea (dirty flag plus a short window).

## 2. Clients
- Fields (`model.go:946`): `id`/`password`/`auth` (per protocol), `email` (unique human key, used everywhere as the stats key), `flow`, `limitIp`, `totalGB` (bytes, despite the name), `expiryTime` (ms; a negative value means "N days counted from first use"), `enable`, `tgId`, `subId`, `group`, `comment`, and the reset fields `reset` (days), `resetDay`, `resetWeekday`, `resetMax`, `trafficReset` (never/hourly/daily/weekly/monthly) + `trafficResetDay`, plus `created_at`/`updated_at`.
- Enforcement: the panel enforces limits, not the core. The 5 s traffic job adds deltas, then marks depleted or expired clients `enable=false` and removes them from the running core via gRPC (`service/client_traffic.go`, `inbound_disable.go`). Inbounds have their own `total`/`expiryTime` and are disabled by the same kind of SQL (`inbound_disable.go:17`).
- A reset re-enables a client only when the quota disabled it, never when an operator did (`quotaDisabledInboundCond`; tests in `bulk_traffic_test.go`). Copy this distinction: store *why* something is disabled.
- `DelDepleted` bulk action: `service/client_bulk.go:1524`.
- IP limit: `job/check_client_ip_job` (every 10 s) parses Xray **access logs** for client IPs (30-min window). Enforcement originally went through fail2ban (`x-ui.sh` sets up a jail on a log file). It is fragile and depends on access logs being on.

## 3. Traffic stats
- `job/xray_traffic_job.go` runs every 5 s. It calls the Xray StatsService with reset=true (`internal/xray/api.go`) to get per-inbound, per-outbound and per-user (`user>>>email>>>traffic>>>uplink`) deltas. `service/traffic_writer.go` batch-adds them to `client_traffics` and `inbounds.up/down`. It also sets `LastOnline`.
- Periodic resets are cron jobs (`job/periodic_traffic_reset_job.go`: hourly, daily, weekly, monthly), keyed off `Inbound.TrafficReset` and per-client cycles. Manual reset buttons exist per client, per inbound and globally.
- Online clients come from Xray's online-users stats (gRPC).
- For shoes: no per-user counters exist. Derive per-listener (and, where auth is visible, per-user) bytes by polling `/connections`: track each connection id's upload/download, and when an id disappears credit its final delta. Sample every 1-5 s. Store per-day buckets in SQLite, unlike 3x-ui, which only keeps lifetime totals and has no history (a long-standing complaint).

## 4. Subscriptions
- A separate HTTP server, `internal/sub/` (own port/domain/TLS via the `subPort`/`subPath`/`subDomain` settings). Routes are in `sub/controller.go:347`:
  - `{subPath}/:subid` serves raw base64 links.
  - `{subJsonPath}/:subid` serves Xray JSON (feature flag).
  - `{subClashPath}/:subid` serves Clash/Mihomo YAML.
  - `/:subid/hwid-status` exists too.
- `subId` is a random 16-char per-client token. Everyone with the same subId gets links from every inbound they belong to. There is no auth; the token is the bearer.
- User-agent detection (`controller.go:478-562`): a browser (`Accept: text/html`) gets an HTML info page (`subpage.html`: usage, expiry, QR codes, per-app import buttons). Otherwise configurable UA regexes auto-serve Clash or JSON; the default is raw.
- Headers (`ApplyCommonHeaders`, controller.go:945):
  - `Subscription-Userinfo: upload=..; download=..; total=..; expire=..` (`sub/calendar_expire.go:20`)
  - `Profile-Update-Interval` (hours)
  - `Profile-Title: base64:...`
  - `Support-Url`
  - `Profile-Web-Page-Url`
  - `Announce: base64:...`
  - routing headers for Happ/Incy clients
- Templates: JSON/Clash outputs can be customised (`docs/custom-subscription-templates.md`). `remark_vars.go` expands variables in remarks such as traffic left and days left. `Host` rows (`sub/host_sub.go`) override address/SNI/path per inbound for CDN/fronting.

## 5. Share links / QR
- Two code paths: the panel's copy/QR uses `service/client_link.go` + `util/link/outbound.go`, and subscriptions use `sub/service.go` (about 2.5k lines). On top of that, the frontend (`frontend/src/lib/xray/`) and the docs site (`docs/lib/xray/`) each have their own implementation, so three to four implementations must agree. Their CLAUDE.md admits this is the top source of bugs (for example XHTTP+Reality links).
- vless/trojan links take the form `scheme://id@host:port?type=&security=&sni=&fp=&pbk=&sid=&spx=&flow=&path=&host=&serviceName=#remark`. vmess is base64(JSON v2). ss is SIP002 `ss://base64(method:pass)@host:port`.
- `ShareAddrStrategy` (`node`/`listen`/`custom`) picks the host that goes into the link.
- QR codes are rendered client-side in the SPA.
- For shoes: build links in **one** place (shoes-admin, Rust). The panel only displays the strings and renders QR codes from them. Golden tests per protocol x transport.

## 6. Auth and security
- A single admin (bcrypt; `LoginEpoch` invalidates sessions), cookie sessions + CSRF (`middleware/validate.go`), optional TOTP 2FA (`service/setting.go:678-706`), API tokens with scopes (monitor/node-sync/node-admin/admin), LDAP sync, and a Telegram/Discord login-attempt alert through the eventbus.
- `webBasePath`: the installer randomises the port, username, password and base path (`install.sh`; `XUI_INIT_WEB_BASE_PATH`). The panel can serve TLS itself with a cert path, and the `x-ui.sh` menu offers acme.sh / Let's Encrypt including IP certs. `webDomain` adds a domain validator.
- Criticism and incidents:
  - historic default `admin/admin` on port 2053 with no base path led to mass-scanned, hijacked panels (Censys/Shodan show thousands)
  - panel served over plain HTTP, with the installer only *recommending* SSH tunnel or TLS
  - a scraping / SQLi-era report and "Xray config exposes admin" issues; `SECURITY.md` now exists
  - the subscription server leaks the panel version/fingerprint
  - the Telegram bot holds a full DB backup (credentials included) in chat
- They added SSRF guards (`service/url_safety.go`), security headers + HSTS, and a 10 MiB body limit.

## 7. Multi-server
- Yes. In `internal/web/runtime/`, every operation goes through the `Runtime` interface: `Local` uses gRPC, `Remote` uses HTTPS to another full 3x-ui install.
- Per-node TLS mode is verify/skip/pin/mtls. Scoped bearer tokens are used, nodes get a 5 s heartbeat, and dirty flags drive anti-entropy reconcile. Traffic is merged with GUID baselines (`service/inbound_node.go`), and a reset queue (`NodePendingReset`) holds resets until the node confirms them.
- This is the most complex part of the code base. Lesson: if multi-node is ever needed, a node should be a dumb agent (shoes-admin) behind one Runtime-like trait from day one.

## 8. UX
Copy:
- the inbound list with clients expandable inline: per-client usage bar, expiry countdown, online dot, enable toggle, copy link, QR, and reset-traffic per row
- bulk add N clients with a prefix
- "add days / add GB" actions
- the subscription info page shown to end users when the link is opened in a browser
- `Subscription-Userinfo` headers, so client apps show quota and expiry
- "expire N days after first connection"
- export/import of the whole DB from the UI
- an OpenAPI doc for the REST API (`/panel/api/openapi.json`)
- reality "scan target" helper
- port-conflict check
- a dashboard with CPU/RAM/net and Xray version switcher
- a raw config editor kept as an escape hatch

Avoid:
- storing clients as a JSON blob inside the inbound row; they later had to normalise it, with painful migrations
- `email` as the identity key, with renames breaking stats
- `totalGB` holding bytes, and other misleading field names
- several divergent link builders
- IP-limit through log parsing + fail2ban
- enormous god-services (2k+ lines)
- the giant protocol form that exposes every core knob (users get lost; prefer presets + "advanced")
- no traffic history
- restarting the core on every edit (pre-hot-diff era); debounce instead
- insecure defaults: default creds, no TLS, guessable path

## 9. Ops
- `install.sh` downloads the release tarball and installs under `/usr/local/x-ui`. It randomises the credentials, port and path, then prints the access URL.
- `x-ui.sh` is an interactive management menu: start/stop, reset credentials, SSL via acme.sh, fail2ban IP-limit, BBR, update, logs.
- systemd units: `x-ui.service.debian|rhel|arch`, plus the Windows service in `windows_files/`.
- Docker: `Dockerfile`, `docker-compose.yml` (network_mode host, with `/etc/x-ui` and cert volumes), `DockerEntrypoint.sh`, and `DockerInit.sh`, which fetches the Xray and mtg binaries.
- Backups:
  - DB export/import endpoints (`controller/server.go`, `database/dump_sqlite.go`)
  - a Telegram bot that sends the DB plus config to admins on a schedule (`service/tgbot/tgbot_report.go:108 SendBackupToAdmins`)
  - an `x-ui migrate-db` CLI that converts SQLite to Postgres
- Migrations: GORM AutoMigrate plus hand-written idempotent data migrations in `internal/database/db.go` / `migrate_data.go`, recorded in `history_of_seeders`. There is a test per migration (many `*_migration_test.go`).
- For shoes-admin: use rusqlite with `PRAGMA user_version`-numbered SQL migrations plus a test per migration.
