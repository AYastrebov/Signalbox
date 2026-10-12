# Spec 21 — Config editor (via shoes-admin)

**Status:** planned · **Priority:** P2 · **Difficulty:** L · **Depends on:** shoes `docs/specs/2026-10-12-shoes-admin.md` (sidecar), [16-clash-api-client.md](16-clash-api-client.md)

## Goal

Let an operator change what shoes does without SSH: edit the panel-owned config file, validate it with shoes' own validator, see a diff, apply it, and roll back if needed. The file the panel writes is `panel.shoes.yaml`, which shoes loads next to the operator's hand-written config. The panel never touches the hand-written files.

## Why a separate file

shoes concatenates several config files (`shoes main.yaml panel.shoes.yaml`). Owning one file means:

- **Comments and layout in the operator's YAML survive.** A serde round-trip would strip them.
- **Clear blast radius.** The panel can only add things: listeners, groups, rules, users. Removing what the operator wrote by hand needs SSH, on purpose.
- **Cross-references still work.** A panel listener can use a `client_group` or `rule_group` defined in `main.yaml`, because shoes-admin validates the concatenation.

## Non-goals

- Editing the operator's hand-written files. They are shown read-only for context, if shoes-admin exposes them.
- Structured forms for every protocol. That's [22](22-inbounds-and-users.md). This spec is the raw editor and the apply/rollback pipeline that 22 builds on.
- Multi-writer conflict resolution beyond optimistic concurrency.

## Panel ↔ shoes-admin contract (summary)

The shoes-admin spec (`docs/specs/2026-10-12-shoes-admin.md` in shoes, section "The admin API") is authoritative. The panel uses JSON over HTTP under the prefix `/api/v1`, with a bearer admin token.

- **Scopes:** `read` sees everything except credentials; `admin` is required for routes marked *secret* and for writes.
- **Concurrency:** writes carry `If-Match: "<revision>"`. A stale revision returns **412**, with the current revision in `ETag`.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/status` | `{admin_version, engine: {reachable, version, features, reload}, revision}`. `reload` is the engine's `ReloadStatus`. |
| `GET` | `/api/v1/config/files` | `[{path, role: "operator"\|"panel", sha256, loaded_sha256}]`. Operator file contents are never returned. |
| `GET` | `/api/v1/config/panel` | `text/yaml` render of `panel.shoes.yaml` (*secret*) |
| `POST` | `/api/v1/config/validate` | Candidate panel YAML → `200 {ok, warnings, listeners}` or `422 {errors}`. Validates the full concatenation with the operator files and writes nothing. |
| `PUT` | `/api/v1/config/panel` | `text/yaml` with `If-Match` → `200 {revision, reload}`, `422 {errors}`, or `409` if the engine rejected the reload and shoes-admin rolled back (*secret*) |
| `GET` | `/api/v1/config/revisions` | `[{revision, at, token_name, summary, applied}]` |
| `GET` | `/api/v1/config/revisions/{n}` | The YAML at that revision (*secret*) |
| `POST` | `/api/v1/config/revisions/{n}/restore` | Same responses as `PUT /config/panel` |
| `POST` | `/api/v1/engine/reload` | `202`; forwards to shoes' new `POST /shoes/reload` |

Reload outcome comes from shoes itself: the new `GET /shoes/reload` on the controller reports generation, trigger, outcome, error text and per-file SHA-256. shoes-admin waits for the engine to report the new file's hash before answering a `PUT`. The panel shows the `reload` object it gets back and doesn't need to poll in the common case.

The registry gains an optional **admin endpoint** per server: `adminUrl` plus `adminToken`, sealed in the vault the same way as the controller secret. If it is absent, every write UI is hidden and the panel stays a read-only monitor. Capabilities come from `engine.features` and the status response; the panel never infers them from version strings.

## UX

**Route:** `/config`.

- **Editor:** CodeMirror 6, lazy-loaded so the main bundle stays as it is, with YAML highlighting, line numbers and fold.
  - Theme from CSS tokens.
  - Autocomplete for group, rule-group and PEM names from `/config/context`, and for protocol `type:` values.
- **Validate** runs debounced (800 ms) after typing and on demand.
  - Errors show as gutter markers plus a list. Clicking an error jumps to its line.
  - Errors without a line number attach to the top of the file, with the message verbatim. shoes' messages are written to be read (shoes #46).
- **Review & apply:**
  - Opens a side-by-side diff against the live revision.
  - Shows a warning when the change affects listeners: "Applying restarts the listeners it touches; their open connections drop." Until shoes has per-server reload (multi-user spec, item 3) the warning reads "**all** listeners restart."
  - Apply sends `PUT` with `If-Match`. On **412** the editor shows "Someone else changed the config" and offers reload/merge.
- **After apply:** shoes-admin answers once the engine has reported the reload.
  - **200** gives a toast: "Applied revision 14; shoes reloaded."
  - **409** means the engine refused the config and shoes-admin already rolled back. Show the engine's error text verbatim, with the YAML still in the editor so it can be fixed.
  - **Engine unreachable or reload status unknown** shows "shoes-admin couldn't confirm the reload. Check that shoes runs with the `clash-api` feature and isn't started with `--no-reload`.
- **History:** a drawer with revisions; for each one, view, diff against current, or restore (`POST …/restore`).
- **Unsaved changes** are kept as a local draft (localStorage, per server) and restored on return, with a banner.

## Architecture

```
views/ConfigView.vue
components/config/YamlEditor.vue (lazy CodeMirror), ValidationList.vue, DiffDialog.vue, HistoryDrawer.vue, ReloadStatus.vue
composables/useAdminApi.ts      separate client: adminUrl/adminToken, /api/v1 prefix, If-Match/ETag handling
stores/server.ts                + adminUrl?, adminToken? (vault-sealed)
mock/admin.ts                   in-memory shoes-admin with revisions, validation of a few known mistakes, reload simulation
```

Settings → Servers gains an "Admin endpoint (optional)" section with its own Test button (spec 16 pattern).

## Implementation steps

1. Vault and registry: `adminUrl` and `adminToken`; form fields and test.
2. `useAdminApi` and the mock shoes-admin.
3. Lazy `YamlEditor`; validate loop; error gutter.
4. Diff dialog, apply with `If-Match`, reload outcome display (200/409/412/422).
5. History drawer and drafts.
6. Hide every write UI when the admin endpoint isn't configured.

## Acceptance criteria

- [ ] The CodeMirror chunk loads only on `/config`, and the main bundle grows by less than 5 KB gzip.
- [ ] A YAML error, a shoes validation error and a reload failure each produce a distinct, actionable message.
- [ ] A stale revision can't overwrite a newer one.
- [ ] Rollback restores the previous revision and shoes reloads it.
- [ ] Usable on a tablet (768 px). On a phone, the editor is read-mostly with apply disabled below 600 px, behind a "use a larger screen" note.

## Open questions

- **Streams.** shoes-admin open question 1: should it relay `/connections` and `/logs`, or does the panel keep talking to the controller directly with the Clash secret? The panel already does the latter. Prefer keeping it, with the controller and shoes-admin as two separately scoped credentials per server.
- Should the YAML editor offer a "structured view" toggle, or leave that entirely to spec 22? Leaning toward spec 22 only.
