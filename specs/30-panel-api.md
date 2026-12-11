# Spec 30 — Panel API and MCP

**Status:** built (its MCP tools replaced by [34](34-mcp-code-mode.md)): stage 1 [#127](https://github.com/AYastrebov/shoes-panel/pull/127), stage 2 [#128](https://github.com/AYastrebov/shoes-panel/pull/128), stage 3 [#129](https://github.com/AYastrebov/shoes-panel/pull/129), stage 4 [#130](https://github.com/AYastrebov/shoes-panel/pull/130), stage 5 [#131](https://github.com/AYastrebov/shoes-panel/pull/131); released in 0.4.1 · **Priority:** P1 · **Difficulty:** L · **Depends on:** [26](26-apply-pipeline.md) (shipped), [27](27-protocol-forms.md) (merged), [29](29-share-links.md) (merged) · **Part of:** milestone 7 of [ROADMAP](../ROADMAP.md), and [24](24-deep-integration.md) §8's API tokens

The model is awg-manager (`~/VibeCode/awg-manager`: `openapi.md`, `internal/mcp/`, `internal/storage/mcp_keys.go`), including the fixes it needed after it shipped. What the hub has today, route by route, is under "The hub today" below.

## Goal

Scripts and AI agents manage a hub without a browser:

- an operator creates a named **API token** in Settings, sees it once, and can make it read-only or revoke it;
- the hub's existing `/api/v1` routes accept that token, are described by an **OpenAPI** document the hub serves, and the panel's hub types are generated from it;
- an optional **MCP server** on the hub lets an agent read status and logs, list and change listeners, exits, routing, certificates and global settings, reload shoes and restore revisions, through the same checks, revisions and audit as the panel. It never hands out credentials.

## Non-goals

- Users and per-user tokens (M4). Every token belongs to the one admin account.
- OAuth, token expiry dates, IP allowlists. The 401 leaves room for OAuth (see "Auth").
- MCP over stdio or SSE, and MCP sessions. One transport: stateless Streamable HTTP.
- Managing tokens with a token. Tokens are created and revoked only from a signed-in session.
- A public Swagger UI page. The document is served; viewers are the reader's choice.

## Anti-goals

- **A read-only token that can read secrets.** awg-manager's first read-only scope still reached its config-export tools, which hand out private keys (its 1f5f216e). Here a read token gets every entry with its secrets replaced, and can't call Share, `generate` or a write.
- **A scope that widens on downgrade.** awg-manager stored a new `readOnly` field without bumping the file version, so an older build dropped it on the next write and turned the key into full access. Here a token's scope is a row value with a scope version, and the hub refuses tokens whose version it doesn't know (see "Tokens").
- **A cookie that authenticates a token client, or a token that rides on a browser.** A request with an `Authorization` header is judged by that header alone; the cookie is ignored. The hub sends no CORS headers, so a page elsewhere can't send one.
- **MCP tools that call the HTTP API.** Tools call the same service layer as the handlers, so there is one place each rule lives.
- **The controller secret in any response.** As today.

## The hub today

From an inventory of `sidecar/src` on master (958d3bf):

- **One auth seam.** Every protected handler takes the `Session` extractor (`http/auth.rs:79-104`); there is no router-level middleware. The proxy also keeps `session.raw_token` to re-check the session every 15 s and close WebSockets when it ends.
- **The same-origin guard** (`auth.rs:304-326`) applies to non-GET/HEAD requests under `/<p>/api/`. It refuses a mismatched `Origin`, `Sec-Fetch-Site: cross-site`, and a body that isn't JSON. A request without `Origin` (curl) passes.
- **The login limiter** is per peer IP, 5 tries in 15 minutes, with no `X-Forwarded-For`.
- **`If-Match`** (`"<id>"`, `"0"` for none; 428 when missing, 412 when stale) guards `PUT /config`, reload, restore and every entries write.
- **Audit** (`accounts::audit`) records an actor (the session's username) and an action (`config_*`, `entry_*`, `login*`, `password_*`). Share and generate are never audited.
- **Entries are returned in full.** `GET /entries` returns every row with passwords, UUIDs and private keys as written; only the controller secret in `main.yaml` is masked. That's fine for the admin's own browser and wrong for a read token.
- **Lists.** Revisions paginate (`before`, `limit`, at most 100). `GET /entries` returns everything.
- **Service seams.** `Pipeline` (`check`, `apply`, `reload`, `view`, `status`, `resolve_drift`), `store` (revisions), `share::share`, `generate::generate`. The entries logic (building the next managed rows and custom text, add, replace, remove, move, adopt, to-yaml) is private to `http/entries.rs`, and the apply-result-to-audit mapping is `pub(super)` in `http/apply_response.rs`.
- **Migrations** are at version 3 (`0003_managed.sql`).

## Tokens

**Format.** `shp_` followed by 32 random bytes in unpadded base64url (47 characters). The prefix makes a leaked token recognisable to a scanner and to the operator. The plaintext appears once, in the response that creates it.

**Storage.** Migration 4 adds:

```sql
CREATE TABLE api_tokens (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,             -- 1..64 chars, no control characters, unique
  token_hash    BLOB NOT NULL UNIQUE,      -- SHA-256 of the whole token
  scope         TEXT NOT NULL,             -- 'read' | 'admin'
  scope_version INTEGER NOT NULL,          -- 1; see below
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER                    -- at most one write a minute per token
);
CREATE TABLE hub_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- 'mcp_enabled'
```

SHA-256 without a KDF is enough for 256 random bits; the lookup is by hash, so there is no per-row compare loop. Revoking deletes the row. A token that's lost can't be shown again, only replaced.

**Scopes.** `read`: every GET route except the ones that hand out credentials, entries with secrets masked (see "Secrets"), GET only through the controller proxy, and the read-only MCP tools. `admin`: everything a signed-in session can do except managing tokens and changing the password. `scope_version` is 1 for both. A build that meets a version it doesn't know refuses the token (401, logged once a minute), rather than guessing: a later build that adds a scope can't have its tokens widened by an older one. The refused database rule (`db.rs`, newer `user_version`) already covers whole-database downgrades; this covers the row.

**Last used** is written at most once a minute per token, from the request path, without blocking the response. It answers "is this token still in use", as in awg-manager.

**Routes** (session only; a token gets 403):

| | |
|---|---|
| `GET /api/v1/tokens` | id, name, scope, created, last used. Never the hash. |
| `POST /api/v1/tokens` `{name, scope}` | `{token, row}`, `no-store`. Audited `token_created` with the name. |
| `DELETE /api/v1/tokens/{id}` | Audited `token_revoked`. A token in use is refused on its next request; open controller WebSockets close on the next 15 s re-check. |
| `GET`/`PUT /api/v1/settings/mcp` | `{enabled}`. Audited `mcp_enabled` / `mcp_disabled`. |

## Auth

The `Session` extractor becomes `Actor`: `Actor::Session { account_id, username, raw_token }` or `Actor::Token { id, name, scope }`. Every handler that takes `Session` takes `Actor`; the handlers that must stay session-only (password, tokens, MCP setting, logout, `/auth/me`) take `Session`, which refuses a token with 403.

- **One header.** A request with exactly one `Authorization: Bearer <token>` header is a token request; the scheme is case-insensitive. More than one `Authorization` header, another scheme, or an empty token is a 401. A token request never looks at the cookie.
- **The same-origin guard stays** for every request. A token client sends no `Origin`; a browser can't add `Authorization` to a cross-origin request without a CORS preflight the hub never answers.
- **401** carries a plain `WWW-Authenticate: Bearer`. No `resource_metadata` yet: MCP clients must fetch that URL, and its document must name an authorization server, which the hub doesn't have until OAuth exists.
- **Failed token throttle.** Its own per-IP limiter, apart from the login one: 20 failures a minute, then 429 with `Retry-After`. Loopback peers are exempt, because behind a reverse proxy every client is 127.0.0.1 and the throttle would become a lever for locking everyone out. The 256-bit token protects that path. Loopback rejections are logged at most once a minute.
- **Audit actor.** `token:<name>` (with `#<id>` in the detail), so the History panel and the audit log say which token made a change.
- **Scope checks** sit in one function, `Actor::require(Need)`, called by each handler with `Need::Read`, `Need::ReadSecrets` or `Need::Write`, so the rule is in the handler's first line and a test can walk the router to check every route names one.
- **The controller proxy.** A read token may GET and open streams; any other method is 403. Tokens get the same 15 s re-check as sessions.

## Secrets

A read token's `GET /entries`, `GET /config` (custom text and rendered YAML) and revisions see every secret replaced by `"••••••"`, by the same rule as the panel's review diff: `frontend/src/forms/secrets.ts` (registry `secret` widgets and secret generators, the controller `secret`, a PEM's `data`, inline PEM private keys, a `url` with credentials or a query).

The rule's key list lives in the panel's registry. `npm run gen:secret-keys` writes `schema/secret-keys.json` from `SECRET_KEYS`, the hub embeds it with `include_str!`, and a test in `secrets.spec.ts` fails while the file is stale (the pattern of `gen:validator`). The hub ports the three structural rules (PEM `data`, PEM private keys, URLs), each with a test shared through fixtures.

Routes that hand out credentials need `ReadSecrets`, which only `admin` has: `POST /entries/{id}/share`, `POST /entries/share` and `POST /generate/{kind}`. `GET /config/schema` holds none and needs only `Read`.

Text that comes from shoes or a provider (a check's problems, `shoes_message`, an ACME error) is data. MCP returns it in a named field, never as the tool's own sentence, and the server instructions say so.

## OpenAPI

The document is generated from the handlers with **utoipa** 5 (`utoipa-axum` for the routes), served at `GET /api/v1/openapi.json` (any actor, `no-store`), and covers every `/api/v1` route except the controller proxy, which links to shoes' own docs. Request and response types derive `ToSchema`; error bodies (`{message}`, `{message, live}`) are shared components. Bearer is the security scheme; the cookie is described too.

The panel's `src/types/hub.ts` becomes `hub.generated.ts` from that document (`npm run gen:hub-types`, openapi-typescript, run against a JSON the sidecar's test writes to `schema/hub-openapi.json`). Two tests fail on drift: the sidecar's (the served document equals the file) and the panel's (the generated types equal the file's output). This works without Actions too; `npm test` and `cargo test` catch it.

## MCP

> [Spec 34](34-mcp-code-mode.md) replaced the tools: agents now send code to `read` and `execute`, and what this section calls tools are the methods that code calls. The rest of this section stands, but for structured output, and for what 34 says of retries.

**Library.** rmcp 3.9 (the official Rust SDK) with `server`, `macros` and `transport-streamable-http-server` only: no TLS, `reqwest` or aws-lc in the tree (checked in a scratch crate on Rust 1.99.1; it shares `http` 1.5 and `tower-service` 0.3 with the hub).

**Mount.** `StreamableHttpService` with `NeverSessionManager` (stateless), nested at `/<p>/mcp` and `/<p>/mcp/`, so the SPA fallback never answers either. Off by default: with `mcp_enabled` false both paths are a bare 404, before auth. Auth is the token rules above; a session cookie never works here. Each `tools/call` has a deadline (30 s, 150 s for an apply that downloads) and is cancelled on shutdown. One log line per call: tool, token name, duration, outcome. Never arguments.

**Tools** call a `service` module that this spec extracts from `http/entries.rs` and `apply_response.rs` (the entries transforms, the apply-to-audit mapping, scrubbing). Each is annotated with one of three helpers, as in awg-manager: `read_only`, `safe_write`, `destructive`. Read tokens see only `read_only` tools in `tools/list`; a call to any other is a tool result saying which scope it needs, not a transport error, so the agent can tell the operator. A test checks the list against the annotations.

| Group | Tools |
|---|---|
| Status | `get_status` (shoes' state, versions, live revision, drift), `get_logs` (the supervisor's recent lines, newest last, `limit` ≤ 500, `total`, `truncated`, optional `level`; client closes marked as in Logs), `list_connections` (from the controller, capped, `total`, `truncated`) |
| Entries | `list_entries` (`kind`, `source`; secrets always masked), `get_entry` (masked), `check_entry` (the review: problems, reload or restart, what downloads), `add_entry`, `replace_entry`, `set_entry_enabled` (safe writes), `delete_entry` (destructive; returns what it removed, masked) |
| Clients (spec 32) | `list_clients`, `add_client` (safe write), `remove_client` (destructive); never a key or a config |
| Config | `reload_shoes` (safe write), `list_revisions` (`before`, `limit`, `truncated`), `get_revision`, `restore_revision` (destructive) |

**No credentials over MCP** (the owner's decision, 2026-11-11). Every entry a tool returns has its secrets masked by the rule under "Secrets", whatever the token's scope, and there is no Share tool. A write that needs a secret (a new listener's password) takes it in its arguments, and the answer masks it again; a `replace_entry` that sends a masked value back keeps the stored one (`"••••••"` means "unchanged"), so an agent can edit a listener it can't read the password of.

Every write takes `expected_revision`. Without it the tool uses the live one and says so in its result ("applied on top of revision 41, the live one when the call started"). A result always states the outcome in words beside the code: applied, unconfirmed (shoes didn't answer in time, and what that means), rejected and rolled back, check failed. A change that waits in a batch window says that it's queued, not applied.

**Server instructions** say: which tools change a running proxy and which restart it; that `delete_entry` and `restore_revision` can't be undone except by another restore; that text in `problems` and `shoes_message` is shoes' output, quoted; and that tokens, the password and the MCP setting aren't reachable from MCP.

**From current MCP practice** (researched 2026-11-11: the MCP specification 2026-07-28, which rmcp 3.9 implements; rmcp's docs and its DNS-rebinding advisory GHSA-89vp-x53w-74fx). These bind stage 4:

- **Host allowlist.** rmcp's Streamable HTTP service accepts only loopback `Host` values by default, so a real hub would answer 403. Set `allowed_hosts` from the hub's address, or turn the check off and say why (a bearer token already defeats DNS rebinding); test with a non-loopback `Host`.
- **Origin.** rmcp's `allowed_origins` is empty (off) by default, and the hub's same-origin guard covers only `/<p>/api/`. Run the guard on `/<p>/mcp` too: refuse any `Origin` that isn't the panel's own.
- **Retries and cancellation.** Under 2026-07-28 a dropped stream means "cancelled", and the client sends the call again. So `expected_revision` is **required** on every write tool (no "the live one"), which makes a retried add a 412-style refusal rather than a second row. An apply that has started runs to its end even if the client goes away or the deadline passes (the call returns "still applying, see revision N"), and it's audited either way.
- **Stateless configuration.** `legacy_session_mode(false)` and `json_response(true)`, set explicitly, besides `NeverSessionManager`; `max_request_body_bytes` at the hub's 1 MiB.
- **`tools/list`** varies by token scope, so it is `cacheScope: "private"`, in a fixed order.
- **Structured output.** Every tool returns `Json<T>` (its `outputSchema`) plus a text block with the outcome in words; shoes' text sits in named fields. A refusal is `CallToolResult::error` with no structured payload.
- **Rate limits.** Tool calls are limited per token (a small concurrency cap and a per-minute budget), not only failed tokens.
- **Annotations.** `openWorldHint: false` except an apply that downloads; `idempotentHint` on `set_entry_enabled` and `reload_shoes`. The scope check on the server stays authoritative; clients treat hints as untrusted.
- **Pagination.** `list_entries` gets `limit`, `total` and `truncated` like the other lists.
- *As built:* the writes that can make shoes fetch a rule list from a URL (add, replace, enable, reload, restore) say `openWorldHint: true`, the rest `false`; reads stop after 30 s (`READ_WAIT`), writes wait 160 s for their apply, which goes on.

**Tests** use the hub's existing fake shoes (`tests/fixtures/fake-shoes.sh`), not a separate fake, so a tool sees the same reload answers as a handler. An MCP client from rmcp's `client` feature, a dev-dependency only, drives the server in-process.

## Panel

- **Settings → API tokens** (hub only, behind `/status` feature `api-tokens`): the list (name, scope, created, last used as "3 min ago"), Create (name, Read only / Admin), the new token in a dialog shown once with Copy and a warning that it won't be shown again, Revoke with `ConfirmDestructive`.
- **Settings → MCP** (feature `mcp`): the switch, the endpoint URL (`https://<host>/<p>/mcp`), and a copyable client snippet with a placeholder for the token, never a real one.
- English and Russian; 375, 768 and 1280 px.

## Acceptance criteria

- [x] A token made in Settings is shown once; `GET /tokens` never returns it or its hash; revoking it makes its next request a 401 and closes its controller WebSockets within 15 s. *`tests/tokens.rs`; `websocket_closes_when_its_token_is_revoked` (`tests/http_proxy.rs`).*
- [x] A read token: every GET route but the credential ones answers, with every secret in entries, config text and revisions masked; Share, `generate`, every write and every non-GET controller request are 403; `tools/list` holds only read-only tools, and a write tool's call says which scope it needs. *`a_read_token_reads_with_secrets_masked`, `a_read_token_reads_and_nothing_more`, `a_read_token_only_reads_the_controller`; MCP: `a_read_token_sees_and_calls_the_read_tools_only`.*
- [x] A row with an unknown `scope_version` is refused, not treated as admin. *`a_scope_this_build_does_not_know_is_refused` (HTTP and unit).*
- [x] A request with a Bearer header and a valid cookie but a bad token is a 401; a cookie alone never reaches `/mcp`. *`a_bad_token_with_a_good_cookie_is_refused`; `off_until_switched_on_then_a_token_only`.*
- [x] Failed tokens from one non-loopback IP are throttled with 429 and `Retry-After`; loopback isn't. *`failed_tokens_are_throttled_except_from_loopback`.*
- [x] A write by token is audited as `token:<name>`, and History names it. *`an_admin_token_writes_and_is_named_in_the_audit_and_revision`; MCP: `writes_mask_secrets_keep_them_and_name_the_token`.*
- [x] A test walks the router: every `/api/v1` route names its `Need`, appears in the OpenAPI document, and the document matches `schema/hub-openapi.json`; the panel's generated types match it. *Met differently: a route can't be served undescribed (`routes!`), each handler's extractor (`Reads`, `ReadsSecrets`, `Writes`, `Session`) is its `Need`, `every_operation_has_security_and_a_tag` checks the document, `the_committed_document_is_current` and `hub-generated.spec.ts` the files.*
- [x] `schema/secret-keys.json` matches the registry, and the hub's mask agrees with `maskSecrets` on shared fixtures. *`secrets.spec.ts` ("the files the hub reads"); `agrees_with_the_panel` (`sidecar/src/secrets.rs`).*
- [x] MCP off: `/mcp` and `/mcp/` are 404s without an auth hint. On: an add, a refused add, a delete and a restore through MCP give the same revisions, audit rows and outcomes as the same calls through HTTP, against the fake shoes. *`tests/mcp.rs`: off, token only, Origin; an add, a stale add, a masked add, a replace that keeps the secret, a delete and a restore, with their revisions and audit rows.*
- [x] `get_logs` and `list_connections` report `total` and `truncated`. *Their outputs (`LogsOut`, `ConnectionsOut`); `list_entries` and `list_revisions` too.*
- [x] No log line, audit row or revision contains a token, and no MCP log line contains arguments. *By construction: the hub logs a token's name only (and the `shp_` prefix of one with an unknown scope), audits `#id name`, and MCP's line has no arguments; `a_token_is_shown_once_and_listed_without_it` checks the audit row.*
- [x] The sidecar's tree still has no aws-lc (`cargo tree -i aws-lc-sys` finds nothing). *Checked after each stage.*
- [x] The Settings sections at 375, 768 and 1280 px, in both languages and themes. *Both sections at 375 and 768 px in English with the light theme and in Russian with the dark one, and at 1280 px in English, light (in the mock hub, a token made and MCP switched on): no horizontal overflow (after the `.settings-stack` fix), 44 px controls on phones, the Russian copy fits.*
- [x] The panel and sidecar checks in AGENTS.md pass. *Locally (Actions is blocked by billing).*

## Implementation steps

1. **Service extraction**, no behaviour change: the entries transforms and the apply mapping move from `http/` into `service/`, with the existing tests passing unchanged. *Built: `service/mod.rs` (`Hub`, the HTTP-free `Error`), `service/apply.rs` (scrubbing, `Audit`, `record`), `service/entries.rs` (`list`, `check`, `Edit` planned by a pure `plan` and applied by `edit`, `share`); `http/entries.rs` keeps bodies, `If-Match`, statuses and `no-store`. All 494 tests pass unchanged; `plan` has unit tests of its own.*
2. **Tokens and `Actor`**: migration 4, `accounts` functions, the routes, the extractor, `require`, the throttle, audit actors, the proxy rules. HTTP tests per route class. *Built: `tokens.rs` (format, hash, scope and its version, create, list, revoke, lookup with the once-a-minute touch), migration 4 (`api_tokens` only; `hub_settings` comes with MCP), `http/actor.rs` (`Actor`, `Need`, and the extractors `Reads`, `ReadsSecrets` and `Writes`, which a handler takes to say what it needs; `TokenLimiter`), `http/tokens.rs`, the proxy (read tokens GET, HEAD and streams; a revoked token's stream closes on the next re-check), `/status` feature `api-tokens`, and Settings → API tokens in the panel. **Until stage 3 masks secrets, `ReadsSecrets` routes refuse read tokens**: entries, the config text, revisions, both checks, Share and the generators. A read token gets status, the schema and the controller. The 401 carries a plain `WWW-Authenticate: Bearer`, without `resource_metadata` (see "MCP": clients must fetch that URL, and there's nothing to serve there before OAuth).*
3. **Secrets for read tokens**: `gen:secret-keys`, the hub's mask, the shared fixtures. *Built: the panel's `secrets.spec.ts` writes `schema/secret-keys.json` (the registry's list) and `schema/secret-cases.json` (34 cases decided by `isSecret`) under `npm run gen:secret-keys`, and fails while either is stale; `sidecar/src/secrets.rs` embeds the list, agrees with every case, masks an entry by path (`mask_entry`), YAML text line by line as the panel's fallback does (`mask_yaml`: a secret key's value and its block scalar, every `data:`, a URL that holds a secret, a PEM private key's lines, and a flow collection that names a secret key, whole), and scrubs known secret values (four characters or more) from shoes' messages (`scrub_values`); `service/reads.rs` applies it to the entries list, the config view (custom, rendered and main text, rows, the live summary) and revisions (their own secrets scrubbed from their message too). `GET entries`, `GET config`, `GET config/revisions` and `GET config/revisions/{id}` now take `Reads` and mask for a read token. Checks, Share and the generators stay `ReadsSecrets`.*
4. **OpenAPI**: utoipa on the routes, the served document, the drift tests, the panel's generated types replacing `types/hub.ts`. *Built with utoipa 6.0 and utoipa-axum 0.3 (no TLS crates). Each module's `routes()` is an `OpenApiRouter` and every handler a `#[utoipa::path]` registered through `routes!`, so no `/api/v1` route is served undescribed; only the controller proxy is added with a plain `.route`. `http/openapi.rs` frames the document (info, the `session` cookie and `token` bearer schemes with `read`/`admin` scopes, tags, the `{panel_path}` server variable) and serves it at `GET api/v1/openapi.json` (`Reads`, `no-store`, the server set to this hub's path). Tests: `schema/hub-openapi.json` is current (`UPDATE_HUB_OPENAPI=1 cargo test --lib openapi`), every operation names security and a tag, and no two types share a schema name (utoipa keeps one per name: `/entries/check` had been documented with the config check's body until the types were renamed). Response `Option` fields the hub always sends are `required` (nullable); fields it skips are optional, not nullable. The panel's types come from `tools/gen-hub-types.mjs` (`npm run gen:hub-types`), not openapi-typescript, whose releases need TypeScript 5 (the panel is on 6): it handles the document's subset of JSON Schema and refuses anything else. `src/types/hub.generated.ts` is its output, checked by `hub-generated.spec.ts`; `src/types/hub.ts` keeps the panel's names, each defined from the generated types (an entry narrowed from `unknown` to an object), so a changed field fails the type-check where the panel uses it.*
5. **MCP**: rmcp, the mount and switch, the tools, the instructions, the in-process client tests. *Built: `http/mcp.rs` with rmcp 3.9 (`server`, `macros`, `transport-streamable-http-server`; still no TLS crates). `StreamableHttpService` with `NeverSessionManager`, `legacy_session_mode(false)`, `json_response(true)`, `disable_allowed_hosts()` (why: in the module's doc), `enforce_origin_validation()` (any `Origin` is refused) and the 1 MiB body cap, at `/<p>/mcp` and `/<p>/mcp/`. A guard layer answers 404 while `hub_settings.mcp_enabled` (migration 5, `settings.rs`) is off, then requires a token (a cookie alone is a 401), and admits at most 4 calls at once and 120 a minute per token (429 with `Retry-After`). `list_tools` filters by scope (a read token: the read-only tools but `check_entry`) and is `cacheScope: private` for 2026-07-28 clients; `call_tool` refuses a write for a read token with a tool error naming the scope, and logs one line per call: tool, token name, outcome, duration. Fourteen tools, all `Result<Json<T>, String>` (an `outputSchema`, structured content plus the same JSON as text, `isError` for a refusal): `get_status`, `get_logs` (client closes hidden by default, `total`, `truncated`), `list_connections` (`proxy::controller_get_json`), `list_entries` (filters, `offset`/`limit`, `total`, `truncated`), `get_entry`, `check_entry`, `add_entry`, `replace_entry`, `set_entry_enabled`, `delete_entry` (returns what it removed), `reload_shoes`, `list_revisions`, `get_revision`, `restore_revision`. Every entry returned is masked; a write that sends the mask back keeps the stored secret (`secrets::unmask`), and a mask where nothing is stored is refused. Writes take `expected_revision` (required; 0 for none) and run in a spawned task that finishes even if the caller leaves; after 160 s the call says it's still applying. Reload and restore moved into `service/config.rs`, shared with the HTTP routes. Tests (`tests/mcp.rs`) drive the server as raw JSON-RPC over the in-process router rather than with rmcp's client, which pulls in reqwest.*
6. **Panel**: the two Settings sections, the mock hub's routes, locales, the design pass. *Built: Settings → API tokens (stage 2) and Settings → MCP server (`SettingsMcp.vue`: the switch, the endpoint, a client configuration with a placeholder, never a token), the mock hub's `/settings/mcp`, English and Russian; `GET`/`PUT /api/v1/settings/mcp` (session only, audited `mcp_enabled`/`mcp_disabled`, in the OpenAPI document) and `/status` feature `mcp`. The design pass found the Settings column widening the page at 375 px once a section held a code block (`.settings-stack` lacked `min-width: 0`); fixed.*
7. **Docs**: `ROADMAP.md`, the three `AGENTS.md` files, the skill references, `CHANGELOG.md`, a README section on tokens and MCP with a client example.

Steps 1–3 can ship on their own (tokens for scripts), then 4, then 5–6.

## Decisions to make

**Mine, open to challenge:**

- Two scopes, `read` and `admin`, as 24 §8 says. A third, write-without-secrets, isn't worth it: an agent that edits listeners needs their passwords.
- utoipa over a hand-written YAML: the document can't drift from the handlers, and the drift tests run without Actions. The cost is a derive on each request and response type.
- The MCP switch lives in the database, not `shoes-admin.toml`, so it changes without a restart; the panel shows it.
- Loopback is exempt from the token throttle, as in awg-manager.
- `shp_` (shoes-panel) as the token prefix.

**The owner's (answered 2026-11-11):**

1. **Credentials over MCP:** none, for now. MCP masks secrets for every token and has no Share tool (see "MCP"). HTTP with an admin token still reads entries in full, as the panel does.
2. **Tokens on the controller proxy:** no strong view; built as above (read: GET and streams; admin: everything), since scripts want connections and traffic.
3. **Order:** no strong view; built as one PR per implementation step, each mergeable on its own. When to release is decided as they land.
