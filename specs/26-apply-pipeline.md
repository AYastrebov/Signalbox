# Spec 26 — Apply pipeline and YAML editor

**Status:** implemented · **Priority:** P1 · **Difficulty:** L · **Depends on:** [25](25-sidecar-foundation.md) (shipped in v0.1.0)

Milestone 2 of [24-deep-integration.md](24-deep-integration.md) (§4, §12). shoes behavior it relies on: [research/shoes-runtime.md](research/shoes-runtime.md) (CLI, reload, output lines).

## Goal

From the panel, an operator can change what the hub's shoes runs, and the panel never claims success it hasn't seen. The hub:

1. checks every candidate with `shoes check`;
2. swaps the file atomically and reloads shoes with SIGHUP;
3. confirms the reload from shoes' own output;
4. rolls back on failure;
5. records every attempt as a revision that can be restored.

The operator edits in a YAML editor with schema-driven autocomplete.

**Who the editor is for.** It's the tool for advanced scenarios: anything the protocol forms (M3 onward) don't cover, or that an expert would rather type. It isn't the main way to configure shoes. The pipeline is: forms, users, sharing and enforcement in M3–M5 will all apply through it.

## Non-goals

- Protocol forms, the schema registry UI and Adopt (M3), users and limits (M4), sharing (M5), remote agents (M6).
- Operator files other than `main.yaml`. shoes still runs `main.yaml panel.shoes.yaml`, and extra operator files come with Adopt in M3.
- Scheduled applies ("apply at <time>"). They matter for automated user churn (M4); in M2 every apply is a deliberate click.
- Merging two people's concurrent edits. A stale edit is refused; the editor offers to reload or to keep a copy of the user's text.
- A phone editor. Below 600 px the editor is read-only.

## Anti-goals

- **Reporting success for a reload shoes didn't confirm.** "Unconfirmed" is its own outcome.
- **Losing what an operator wrote.** Comments and formatting in the editor's text survive save, apply and restore. Hand edits found on disk are imported, never silently overwritten.
- **Locking the operator out.** If a config makes shoes exit or crash-loop, the panel must still be able to apply a fix. The hub doesn't depend on shoes being up.

## Config model

`panel.shoes.yaml` is rendered by the hub and never edited on disk. It has two parts, in this order:

1. **Managed entries:** rendered from database rows. Forms and users add these from M3 onward. M2 ships the slot, and it is empty.
2. **Custom entries:** the editor's text, stored **verbatim** (comments included) as one YAML document whose top level is a block sequence of mappings, one shoes config entry per item.

Rendering writes a header comment and the managed entries, then a `# --- custom entries (YAML editor) ---` marker followed by the custom text unchanged. If both parts are empty, the file is `[]`.

**Custom text rules** (each violation is a 422 with a message naming the line):
- It must parse as YAML, and its top level must be a block sequence of mappings (or empty). A flow sequence (`[ … ]`) or a bare mapping is refused, because it can't be concatenated after the managed entries.
- It holds one YAML document: a second document, a leading `---` marker or a `%` directive is refused, because each would split the file into documents once managed entries precede it.
- It may not define `clash_api_address`. The controller lives in `main.yaml`, and a second controller would bypass the hub's proxy.
- Everything else is shoes' call, made by `shoes check`: unknown keys, name clashes across files, references between entries.

**main.yaml** is shown read-only beside the editor, so references to it resolve in the operator's head. The controller `secret` is replaced with `••••••` in every response.

**Import and drift.** The hub stores the hash of the file it last wrote.
- **First start on M2:** if `panel.shoes.yaml` holds anything other than `[]`, its text becomes revision 1 ("Imported from disk") as the custom part. Installs where someone edited the file by hand lose nothing.
- **Later edits on disk:** if the file's hash stops matching, the hub reports **drift** (in `/status` and `GET /config`; `/status` answers from memory, and the hub looks at the file every 2 s, so an edit shows within a couple of seconds) and refuses to apply until the operator resolves it. Resolving is either "Check and apply the file on disk" or "Overwrite with revision N". shoes runs with `--no-reload`, so a hand edit isn't what it runs: Import strips the panel's header and marker lines, then puts the entries through the normal apply (validate, `shoes check`, swap, reload or restart, confirm) as a new revision, and its outcome is whatever shoes reports. Text the panel's rules refuse is a 422. A run that `shoes check` or a reload refuses leaves the drift standing, so Overwrite stays available. A run that stops shoes is rolled back to the live revision (the panel's empty file when none went live yet), not to the hand edit shoes never ran: shoes restarts on it, the drift clears and `.prev` is removed, while the edit stays in History as the failed revision's text. Overwrite applies the live revision again the same way.

## Apply pipeline

The pipeline is one worker task in the hub that owns `panel.shoes.yaml`; applies never run concurrently. Each run:

1. **Render** the candidate. If its hash equals the live file's hash, record nothing and return `unchanged`.
2. **Check.** Write the candidate as `.panel.shoes.yaml.candidate-<rand>` *in the config dir* (relative rule paths resolve against the file's directory), then run `shoes check main.yaml <candidate>` with a 15 s timeout.
   - Exit 1 → outcome `check_failed`, with shoes' stderr verbatim.
   - The temp file is removed either way.
3. **Swap.** Rename the current file to `panel.shoes.yaml.prev`, then the candidate over `panel.shoes.yaml`. Both are renames within one directory, so each is atomic.
4. **Reload.**
   - If shoes is `Ready`: send SIGHUP, and wait for the next relevant output event, up to 30 s.
   - If shoes isn't running (exited or crash-looping, for example because of the previous config): ask the supervisor to restart it now, skipping its backoff, and wait the same way. This is the recovery path for a config that kills shoes.
   - If the change needs a full restart (below): restart through the supervisor instead of sending SIGHUP.
5. **Confirm.** Read the result from the supervisor's `OutputEvent`s.

| shoes says | Outcome | Hub then | File left in place |
|---|---|---|---|
| `Servers ready` | `applied` | — | new |
| `Reload rejected; current servers retained: …` | `rejected` | restores `.prev` (shoes kept the old servers) | previous |
| `Reload rejected; previous servers restored: …` | `rejected` | restores `.prev` | previous |
| `shoes: Reload activation failed: …; rollback failed: …` (shoes exits) | `failed_restored` | restores `.prev` and restarts shoes; reports whether the restart reached `Servers ready` | previous |
| A restart (step 4) ends in a crash before `Servers ready` | `failed_restored` | restores `.prev` and restarts again | previous |
| nothing within 30 s | `unconfirmed` | nothing: shoes may be running the new file | new |

6. **Record** the revision: actor, time, message, custom text, rendered text and hash, outcome, and shoes' message. Write an `audit_log` row (`config_applied`, `config_rejected`, …).

shoes' answers carry no id, so an `unconfirmed` run's answer may still come and must not pass for the next run's. The hub keeps listening: before the next run reads any state it takes what arrived since, or waits up to 2 s for it. A late `Servers ready` upgrades the earlier revision to `applied`, and a late rejection marks it `rejected` and writes the revision now live back to disk (unless the file was edited by hand), since that is what shoes runs. Both are audited as `system`. Only then does the new run go on, so it compares against, rolls back to and signals over what shoes actually runs. An answer later still than the grace window can be taken by the next reload; that's accepted because shoes reloads from the file, so it does reach that file in the end, and a reload slower than 30 s plus the grace isn't something shoes does in practice.

Revisions that never went live (`check_failed`, `rejected`, `failed_restored`) are kept too, so the history explains what happened. The live revision is the latest `applied` or `unconfirmed` one.

**Restart-only changes.** shoes can't hot-reload these (research §§ fake DNS, TUN, global settings):
- fake-DNS ranges, capacity or `state_file`;
- managed-TUN topology.

The hub parses the old and new rendered files and compares just those fields, keying each entry by its identity (a TUN entry by `device_name`, then `device_fd`; any other by `name`, `address` or `dns_group`; the index when it has none or shares it), so adding or moving another entry isn't a change. When one changed, step 4 restarts shoes instead of sending SIGHUP. Which fields count is a list in code with a test per field; refine it as shoes documents more.

**Reload impact.** `POST /config/check` also returns an `impact`:
- `reload` or `restart`;
- the listeners whose sessions will drop. Every reload restarts every QUIC (Hysteria2, TUIC), WireGuard and TUN listener, not just the ones that changed.

The review dialog states it before Apply.

**Batching.** The worker coalesces apply requests: requests that arrive while a run is in progress, or within a batch window (default 3 s, `apply_batch_window_ms` in `shoes-admin.toml`), become one run against the latest desired state. The editor's Apply bypasses the window, so it runs at once or right after the current run. The window restarts with each new request, up to four windows from the batch's first one, so a steady stream still runs. Each request's `expected_live` is checked on its own: a stale one is refused while the rest of the batch applies. Every caller waits for the outcome of the run that included its change. M3+ automated changes use the window.

## Hub API

All routes sit under `/<p>/api/v1/`. They need a session, and mutating routes pass the existing same-origin guard. Request bodies are capped at 1 MiB, and errors are `{ "message": … }`.

| Route | Purpose |
|---|---|
| `GET config` | `{ live, custom_yaml, rendered_yaml, main_yaml (secret redacted), drift, schema_version }`. `live` is the revision summary. The ETag is the live revision id. |
| `POST config/check` `{ custom_yaml }` | Validate without applying: `{ ok, problems: [{ source: "yaml"\|"rules"\|"shoes", line?, entry?, message }], impact }`. Limited to one at a time per session (a newer request cancels the older); the panel debounces 800 ms. |
| `PUT config` `{ custom_yaml, message? }` + `If-Match: "<rev id>"` | Apply; responds after the outcome is known (≤ ~45 s). |
| `GET config/revisions?before=<id>&limit=` | Revision summaries, newest first. |
| `GET config/revisions/{id}` | Full revision: custom, rendered and shoes' message. |
| `POST config/revisions/{id}/restore` + `If-Match` | A new revision with that revision's custom text, applied. |
| `GET config/drift` | `{ written, on_disk }`: the file as the hub wrote it and as it is, to look at before choosing (added after 0.4.3). The controller secret is redacted; a read token gets every secret masked. 409 without drift. |
| `POST config/drift/import` · `POST config/drift/overwrite` | Resolve drift, as above. |

`PUT` and `restore` answer as follows:

| Status | When |
|---|---|
| 200 | `applied` or `unchanged` |
| 202 | `unconfirmed`. The body says so plainly. |
| 409 | `check_failed`, `rejected` or `failed_restored`. The body carries `outcome` and shoes' message verbatim. |
| 412 | Stale `If-Match`. The body holds the current live revision id. |
| 422 | The custom text breaks the rules above (bad YAML, not a sequence, `clash_api_address`). |
| 423 | Drift is unresolved. |

`/status` gains `config: { live_revision, outcome, drift }` and the feature flag `config-apply`. The panel shows the editor only when that flag is present.

**Mapping errors to lines.** shoes' errors name the file and `config[N]`. If N falls in the custom part, the hub converts it to the custom item's start line, using positions from its YAML parse, and returns `line`. Otherwise the message attaches to the top of the editor, verbatim (shoes' messages are written to be read).

## Storage

Migration `0002`:

- `config_revisions(id, created_at, actor, message, custom_yaml, rendered_yaml, rendered_hash, outcome, shoes_message, restored_from)`
- `config_state(id = 1, disk_hash)`

The live revision is the newest `applied` or `unconfirmed` row, derived by query.

Keep the latest 200 revisions and never delete the live one.

## Autocomplete schema

shoes publishes no schema. The hub serves one, and the panel uses it for completion, hover docs and inline key and type errors:

- **The schema:** `schema/shoes-config.v0.3.6.json` (JSON Schema 2020-12), hand-written against the pinned shoes version (`deploy/shoes-pins.env`) from shoes' `src/config/` types and docs. It covers every entry kind and the server- and client-side protocol fields. The hub embeds it and serves it at `GET config/schema`.
- **Contract test:** shoes' own `examples/*.yaml` at the pinned tag, vendored under `schema/fixtures/shoes-v0.3.6/` with shoes' MIT license, must all validate against the schema with no errors. When the shoes pin moves, the schema and fixtures move with it in the same PR; add that rule to `AGENTS.md`.
- **Schema completion:** the panel's own (`frontend/src/lib/schema-completion.ts`), not `codemirror-json-schema`'s, which misses a mapping's first key and every value behind a `$ref` (#66). It reads the key path from the text by indentation, so half-typed lines work. It follows `$ref`, `allOf`/`oneOf`/`anyOf` (dropping closed entry kinds that can't hold the keys present) and `if`/`then`/`else` against sibling values, so a protocol's keys appear once its `type` is set. It offers keys (required first, the ones present left out), enum, const and boolean values, and enum list items. The library still does hover and the schema lint.
- **Name completion:** groups, rule groups, PEMs, DNS groups and certificate sources defined anywhere (`main.yaml` and the editor's own text) come from the editor's parse plus `GET config`.
- **Final say:** schema errors are hints. `shoes check` decides, and a schema miss never blocks Apply.

M3's schema registry grows from this same file.

## Panel UX

The route is `/config`, labelled "Config" in the nav (en and ru). It appears in hub mode when `/status` has `config-apply`; in direct mode it isn't there. Follow `DESIGN.md` and run the design pass (`/impeccable`) before review.

- **Editor:** CodeMirror 6, lazy-loaded so the chunk loads only on `/config` (the main bundle grows by less than 5 KB gzip).
  - YAML mode, line numbers and folding, with the theme taken from CSS tokens.
  - Schema completion and hover, plus name completion.
- **Three tabs** (changed after 0.4.3: the editor alone hid what runs, and History's diffs showed only custom text, empty for anyone using the forms): **Running config** (`RunningConfig.vue`: `panel.shoes.yaml` from the config view's `rendered_yaml`, secrets masked by `forms/secrets.ts` until Show secrets, and `main.yaml`, secret redacted, read-only; an "In this file" list of the managed rows by the page that manages them, and the custom items), **Custom YAML** (the editor with **Problems** beside it, from `check`, with the line in the gutter; clicking jumps to it; an empty editor says where everything else is) and **History**. The page opens on Custom YAML when there is custom text or a draft, else on Running config.
- **Status strip:** shows the live revision ("Revision 14 · applied 3 min ago by admin") above every tab, and the drift banner with its two actions and, after 0.4.3, **Show what changed**, the diff of the two files. The check's result, the draft badge and Apply are on the Custom YAML tab, above the editor (changed after 0.4.3: they were in the strip, over tabs with nothing to apply). A phone, where the editor is read-only, has no Apply; from the other tabs, the Custom YAML tab itself says **Draft** or how many problems there are.
- **Review & apply:** a dialog with a diff of the rendered file against the live one, the impact sentence, an optional message, and Apply. While shoes confirms, the dialog shows "Checking…", "Reloading shoes…", then the outcome:
  - `applied`: a toast.
  - `check_failed`: the problems, and the dialog closes back onto the editor with the text intact.
  - `rejected` or `failed_restored`: shoes' message verbatim, plus "The previous config is running again."
  - `unconfirmed`: "shoes didn't confirm within 30 s. It may be running the new config. Check Logs." with a link to Logs.
- **412:** "Someone applied revision N while you were editing." The choices are "Load it" (keeping the user's text as a draft) or "Copy my text".
- **History:** each revision shows its outcome as text plus a shape, never color alone. Each offers **Changes** (the rendered file against the revision before, with the panel entries it added, changed or removed), **Compare with live** and Restore (through the same review dialog). All three diff `panel.shoes.yaml` without users (every revision, the live one included, comes from `GET config/revisions/{id}`, which leaves users out), with its secrets hidden until Show secrets.
- **Drafts:** unsaved text stays in `localStorage`, keyed per hub and live revision, and comes back with a banner. Discarding needs a confirmation.
- **Phones (< 600 px):** read-only, with a "Use a larger screen to edit" note. 768 px is fully usable.
- **All strings** go through vue-i18n (en and ru), and the lint must pass.

**Mock-first.** `mock/hub.ts` adds the config routes for `npm run dev` (`VITE_MOCK_HUB=true` turns on hub mode in development). It keeps in-memory revisions, recognises a few known mistakes (a duplicate name, a bad `type`), and simulates outcomes. `mock/__tests__` pins the status codes above.

## Testing

- **Sidecar unit tests:**
  - rendering (empty, managed only, custom only, both; verbatim comments);
  - the custom-text rules;
  - restart-only field detection;
  - impact;
  - mapping `config[N]` to a line;
  - the revision store and its retention.
- **Pipeline tests against `tests/fixtures/fake-shoes.sh`:**
  - Add `check` handling: valid, or invalid with a `shoes: …` message.
  - Add SIGHUP modes: ready, retained, restored, activation-failed (the fake exits) and silent.
  - Cover every row of the outcome table, plus the crash-loop recovery path, coalescing, `unchanged`, drift and stale `If-Match`.
- **Real-shoes e2e (`SHOES_BIN`):**
  1. Apply a SOCKS listener and see it accept a connection.
  2. Apply a config that `shoes check` refuses.
  3. Apply one that passes the check but fails at bind time, because the port is taken.
  4. Restore revision 1.
- **Schema:** the vendored examples validate.
- **Panel:**
  - view tests for the editor states and the review dialog outcomes;
  - the 412 flow;
  - drafts;
  - a bundle-size check for the lazy chunk.
- **Check on a server after release:** apply a test listener and remove it again.

## Implementation steps

1. Migration `0002`, the revision store, rendering and the custom-text rules.
2. The pipeline worker (check, swap, reload, confirm, roll back, coalesce) on top of the supervisor's output events; supervisor "restart now"; restart-only detection and impact.
3. First-start import and drift.
4. Hub routes, `/status` additions, and audit rows.
5. The schema, its vendored fixtures and the contract test; `GET config/schema`.
6. Panel: `mock/hub.ts`, the `useHubConfig` composable, then the lazy editor with problems and completion.
7. Panel: the review dialog, outcomes, history and restore, drift, drafts, and the phone read-only mode; i18n.
8. Docs: README (hub section), `AGENTS.md` (the schema pin rule), `ROADMAP.md`, `CHANGELOG.md`.

## Acceptance criteria

- [ ] An applied change is live only after shoes printed `Servers ready`. Every other row of the outcome table leaves the previous config running, except `unconfirmed`, which is reported as unconfirmed.
- [ ] A config that makes shoes exit can be fixed from the panel without SSH.
- [ ] Hand edits on disk are imported or reported as drift; nothing silently overwrites them.
- [ ] A stale editor can't overwrite a newer revision (412).
- [ ] Comments in the editor text survive apply and restore byte for byte.
- [ ] Ten apply requests within the batch window cost one reload.
- [ ] Every upstream example config at the pinned version validates against the schema.
- [ ] The CodeMirror chunk loads only on `/config`, and the main bundle grows by less than 5 KB gzip.
- [ ] The controller secret never appears in any config response.
- [ ] en and ru are complete, the lint passes, and the view works at 768 px and ≥1280 px (read-only at 375 px).

## Calls made in this spec (open to challenge)

- The editor edits a verbatim **custom** block that sits after the managed entries. It never edits rendered output, so forms and hand-written YAML coexist from M3 on.
- Drift **blocks** applies until it's resolved, rather than being overwritten automatically.
- Restart-only changes are applied with a supervised restart, not just warned about.
- A hand-written, version-pinned JSON Schema, tested against shoes' own examples, rather than generated from shoes' Rust types (that would need a shoes dependency or an upstream change).
- `PUT` waits for the outcome (up to about 45 s) instead of returning a job id to poll. Applies are rare and short, and one request keeps the panel simple.
- Retention of 200 revisions; a 30 s confirmation timeout and a 15 s check timeout; a 3 s batch window.
