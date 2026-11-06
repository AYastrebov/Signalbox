# Protocol forms, stage 3 (exits) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Exits page for `client_group` entries (one-server exits and groups of exits) with client forms for every shoes 0.3.6 client protocol, and a listener routing choice that sends traffic through an exit or a chain of exits.

**Architecture:** The hub's entries routes, name check and pipeline gain the `client_group` kind; nothing else on the hub changes. The panel adds the client half of the registry overlay, a group form (`EntryForm` with `kind: 'client_group'`, side `client`), an Exits page that shares the Listeners page's machinery through a new `useEntriesPage` composable, and two new modes in `RouteChoice`.

**Tech Stack:** Vue 3.5 + TypeScript, vue-i18n 11, Vitest 5; Rust 1.99.1 (axum, serde_json, saphyr). No new dependencies.

**Spec:** [`specs/27-protocol-forms.md`](../../../specs/27-protocol-forms.md), sections "Stage 3", "Acceptance criteria" (the Stage 3 lines) and "Implementation steps (stage 3)". The rest of the spec (Config model, Forms, Hub API, Adopt) still applies unchanged. Branch: `feat/27-protocol-forms-stage3`. Tracking issue: #70.

## Global Constraints

- Target the pinned shoes `v0.3.6` (`deploy/shoes-pins.env`). Check every shoes fact with `git -C ~/VibeCode/shoes show v0.3.6:<path>`, never master. Cite the source path in a comment beside each field rule.
- Field names, types, enums and defaults come only from `schema/shoes-config.v0.3.6.json`. The overlay adds labels, layout and rules, never a field the schema lacks.
- No new npm or cargo dependencies. Stay on rustls with `ring`.
- Every visible string goes through `t()`, in English and Russian (`frontend/src/i18n/locales/{en,ru}/forms.json`, `listeners.json`, `nav.json`, new `exits.json`). Glossary: exit «выход», group «группа», chain «цепочка», selector «селектор», URL test «URL-тест», load balance «балансировка». Hub and shoes messages are shown verbatim.
- Every form and page is usable at 375 px, with 44 × 44 px touch targets (`.touch-target` for compact links), labelled inputs, `aria-hidden` SVGs.
- `components/forms/` and `forms/validate.ts` load only from lazy routes (`npm run check:bundle`). The entry validator is compiled ahead of time (`npm run gen:validator`), never in the browser (the hub's CSP refuses `new Function`).
- The panel never writes `main.yaml`. `main.yaml` rows are read-only, with no Adopt.
- Each task ends with its checks green: panel `cd frontend && npm run lint && npm test` (plus `npm run build && npm run check:bundle` for tasks that add components or routes); sidecar `cd sidecar && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` (cargo is at `/opt/homebrew/opt/rustup/bin`).
- Commits are conventional, signed, authored `Andrey Yastrebov <ayastrebov@gmail.com>`, and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never bypass signing.

## Review Focus

1. **A group referenced only from the YAML editor or `main.yaml`.** The reference picker, the hop checks and the "used by" list read every source, so a hop naming a `main.yaml` group is checked against that group's members. Test in Task 9.
2. **An adopted group written the short way** (`client_proxy:` alias, a single member not in a list, a member that's a plain string). The form keeps that shape until the operator adds a second member, and a save with no edits is a no-op. Test in Task 6.
3. **Type switch and back.** Selector → URL test → selector restores `default`. URL test → fallback → URL test restores `url`/`interval`. Neither switch leaves a refused key behind. Test in Task 6.
4. **Drafts on two pages.** An unsaved new exit and an unsaved new listener don't overwrite each other, and the Listeners page doesn't drop exit drafts as "rows that are gone". Test in Task 7.
5. **Renaming a group that other entries use, or a selector member.** The form warns, listing the entries (by source), and that renaming a selector member drops its stored pick. Test in Task 8.

---

### Task 1: The hub takes client groups (sidecar)

**Files:**
- Modify: `sidecar/src/http/entries.rs` (`require_listener` at ~158, `label` at ~172)
- Modify: `sidecar/src/http/status.rs` (feature list at ~19)
- Test: `sidecar/tests/entries.rs`, `sidecar/tests/http_status.rs`

**Interfaces:**
- Produces: `POST/PUT entries`, `POST entries/check`, Adopt and Edit as YAML accept `client_group` entries. `/status` features include `"forms-exits"`. Default messages: `Add exit <name>`, `Change exit <name>`, `Disable exit <name>`, `Enable exit <name>`, `Delete exit <name>`, `Move exit <name>`, `Adopt exit <name>` (the existing verbs, with the noun `exit` for this kind).

- [ ] **Step 1: Write the failing tests.** `client_group_entries_have_forms` in `tests/entries.rs`: add `{client_group: "nl", client_proxies: [{name: "nl-1", address: "203.0.113.7:443", protocol: {type: "socks"}}]}`, expect 200 and a revision message `Add exit nl`; edit it, expect `Change exit nl`; adopt a custom `client_group` item, expect `Adopt exit <name>`; `to-yaml` it back, expect 200. `rule_group_entries_still_wait` posts a `rule_group` and expects 422 with `Forms for rule_group entries come in a later stage`. In `tests/http_status.rs`, assert `features` contains `forms-exits`.
- [ ] **Step 2: Run them.** `cargo test --test entries client_group` fails with 422.
- [ ] **Step 3: Implement.** Rename `require_listener` to `require_form_kind`, accepting `"server" | "tun" | "client_group"`. In `label`, use the noun `exit` for `client_group`, with its name from the `client_group` key. Add `"forms-exits"` to the feature list. Update the doc comment ("Stage 3 adds client groups, the Exits page").
- [ ] **Step 4: Run the sidecar checks.** All pass.
- [ ] **Step 5: Commit** `feat(sidecar): client groups in the entries routes`.

### Task 2: Inline client names in the name check (sidecar)

**Files:**
- Modify: `sidecar/src/panel_config/names.rs`
- Test: unit tests in `names.rs`; `sidecar/tests/config_managed.rs`

**Interfaces:**
- Produces: `pub fn inline_client_names(entry: &Value) -> Vec<String>`: the explicit `name` of every inline client in the entry, in the order shoes' `client_visit::visit_configs` visits them (`src/config/client_visit.rs` at v0.3.6). That covers group members; policy rule-group rules' `client_chain(s)`; server and TUN `rules` (and `override_rules` on targets); the server protocol's nested chains (Reality `dest_client_chain`, ShadowTLS handshake `client_chain`); DNS server specs' `client_chain`; and WireGuard `peer_client_chain` inside a client. A chain hop is a client when it's an object with `protocol`; `{pool: [...]}` and `{chain: [...]}` are walked into, and strings are group references. `defined_names` also returns each as `("name", value)`, in the control namespace.

- [ ] **Step 1: Write the failing tests.** `inline_member_clashes_with_server_name` (a managed group member named `edge`, a custom server named `edge`: one problem naming both); `inline_rule_client_clashes_with_group` (a listener rule whose `client_chain` is `[{name: "nl", protocol: {type: "direct"}}]`, plus `client_group: nl`); `pool_and_wireguard_chain_clients_are_named` (`inline_client_names` returns names from a `{pool}` hop and a WireGuard `peer_client_chain`); `group_references_are_not_names` (string hops define nothing); `unnamed_inline_clients_never_clash`. For the custom text, `custom_inline_names_clash`: two YAML items whose nested clients share a name report the clash with the second item's line.
- [ ] **Step 2: Run them.** `cargo test names` fails.
- [ ] **Step 3: Implement** `inline_client_names` over `serde_json::Value`. For custom items, `yaml_names` gets the nested names from the item loaded the way `GET entries` loads it (`load_unresolved` + `resolve_scalar`), reporting the item's first line. Rewrite the module doc's last sentence: nested client names are checked now, derived names (`inbound-N`, `tun-N`, `client-N-k`) still aren't.
- [ ] **Step 4: Run the sidecar checks.** All pass.
- [ ] **Step 5: Commit** `feat(sidecar): inline client names share the control namespace`.

### Task 3: Panel types, validator and mock hub for client groups

**Files:**
- Modify: `tools/gen-entry-validator.mjs`, regenerating `frontend/src/forms/entry-validator.generated.{js,d.ts}`
- Modify: `frontend/src/forms/validate.ts`, `frontend/src/mock/hub.ts`
- Test: `frontend/src/forms/__tests__/entry-validator.spec.ts`, `validate.spec.ts`, `frontend/src/mock/__tests__/hub-entries.spec.ts`

**Interfaces:**
- Produces: `export type EntryKind = 'server' | 'tun' | 'client_group'`. `validateEntry(entry, 'client_group')` validates against `$defs/clientGroupEntry` through a generated `validateClientGroupEntry`. The mock hub accepts `client_group` entries, lists `forms-exits`, names them `Add exit <name>` etc., and mirrors Task 2's inline-name clashes (a 422 with the hub's message shape).

- [ ] **Step 1: Write the failing tests.** In `entry-validator.spec.ts`, the generated `validateClientGroupEntry` agrees with a runtime ajv compile on a valid group, on `type: 'fallback'` without `health_check`, and on an unknown key. In `validate.spec.ts`, `validateEntry({client_group: 'a'}, 'client_group')` reports the missing `client_proxies` at path `client_proxies`. In `hub-entries.spec.ts`, `accepts client groups and names their revisions` and `refuses an inline client named like a listener`.
- [ ] **Step 2: Run them.** `npx vitest run src/forms src/mock` fails.
- [ ] **Step 3: Implement.** Add `clientGroupEntry` to the generator's list and run `npm run gen:validator`. Add it to `VALIDATORS`. In `mock/hub.ts`, extend the kind gate at ~506 and the revision labels, add `forms-exits` to the mock status features, and add inline client names to the mock's name check.
- [ ] **Step 4: Run the panel checks**, including `npm run build && npm run check:bundle` (the validator chunk grows; it must stay off the entry chunk).
- [ ] **Step 5: Commit** `feat(panel): client group validator and mock hub`.

### Task 4: The client registry

**Files:**
- Modify: `frontend/src/forms/registry/types.ts`, `index.ts`, every `server/*.ts` whose type shoes also has as a client (vless, vmess, trojan, shadowsocks, snell, socks, http, anytls, naiveproxy, portforward, wireguard, tls, websocket, xhttp)
- Create: `frontend/src/forms/registry/client/direct.ts`, `client/reality.ts`, `client/shadowtls.ts`, `client/group.ts`
- Modify: `frontend/src/i18n/locales/{en,ru}/forms.json`
- Test: `frontend/src/forms/registry/__tests__/coverage.spec.ts`

**Interfaces:**
- Produces, in `types.ts`: `ProtocolSpec.clientWrappers?: Parent[]` (the wrappers it may sit in on the client side; none means top level only), `ProtocolSpec.noUdp?: true` (the client can't carry UDP; the form shows `forms.client.noUdp`), and `ProtocolSpec.hop0?: true` (`direct` and WireGuard; also XHTTP when its transport is QUIC, which Task 5 checks).
- Produces, in `index.ts`:
  - `CLIENT_PROTOCOLS: ProtocolSpec[]`, every `clientProtocol` type in the 0.3.6 schema, in picker order: `direct, vless, vmess, trojan, shadowsocks, snell, anytls, naiveproxy, socks, http, wireguard, portforward, tls, reality, shadowtls, websocket, xhttp`;
  - `clientProtocolsFor(parent?: Parent): ProtocolSpec[]` and `clientProtocolSpec(type: string): ProtocolSpec | undefined` (aliases included: `ss`, `socks5`, `ws`, `splithttp`, `noop`, `naive`);
  - `CLIENT_FIELDS: FieldSpec[]` (`name`, `address`, `protocol`, `transport`, `bind_interface`, `tcp_settings`, `quic_settings`);
  - `CLIENT_QUIC_SETTINGS_FIELDS`, `CLIENT_GROUP_FIELDS` (`client_group`, `type`, `client_proxies` + alias `client_proxy`, `default`, `url`, `interval`, `timeout`, `tolerance`, `lazy`, `health_check`), and `HEALTH_CHECK_FIELDS`.
- The client wrap rules from the spec: every client protocol except `direct` and WireGuard may sit inside `tls`, `reality`, `shadowtls`, `websocket` and `xhttp` (`validate.rs:1306-1343`).
- `noUdp`, read from each client handler's UDP support at v0.3.6 and cited per spec. `socks` is certain (CONNECT only, research §3). Check http, trojan, naiveproxy and portforward in the source; protocols with `udp_enabled` take it as a field instead.

- [ ] **Step 1: Extend the coverage test.** Walk `$defs/client`, every branch of `$defs/clientProtocol` (by `type`), `$defs/clientQuicSettings`, `$defs/clientGroupEntry` and its `health_check`. Fail on an unplaced property or a missing en/ru label, as the server walk does. Add `client picker offers only legal nesting`: `clientProtocolsFor('tls')` excludes `direct` and `wireguard`, and `clientProtocolsFor()` includes all 17.
- [ ] **Step 2: Run it.** `npx vitest run src/forms/registry` fails, listing the unplaced client properties.
- [ ] **Step 3: Fill `fields.client`** for each shared spec, add the client-only specs and group fields, and write the labels and help in both locales. Main fields: the ones a working client needs (address, credentials, `sni_hostname`, Reality `public_key`/`short_id`); the rest go under "More options". WireGuard's client `private_key` takes the `generate` widget with `wireguard-keypair`; its public half shows through `PublicKey` (`kind: 'wireguard'`), as on the server.
- [ ] **Step 4: Run the panel checks.** All pass.
- [ ] **Step 5: Commit** `feat(panel): client side of the registry`.

### Task 5: Field rules for clients, groups and chains

**Files:**
- Create: `frontend/src/forms/exit-rules.ts`
- Test: `frontend/src/forms/__tests__/exit-rules.spec.ts`

**Interfaces:**
- Consumes: `FieldProblem` from `forms/rules.ts`; `clientProtocolSpec` from Task 4.
- Produces:
  - `clientRules(client: Obj, path: string): FieldProblem[]`;
  - `clientGroupRules(entry: Obj, groups: Map<string, Obj>): FieldProblem[]`, where `groups` maps every client group name from every source to its entry;
  - `chainRules(hops: unknown[], groups: Map<string, Obj>, path: string): FieldProblem[]`;
  - `groupReferences(entry: Obj): string[]`, every group name the entry refers to, through the same walk as Task 2, with strings in chain positions;
  - `expandGroup(name: string, groups: Map<string, Obj>): Obj[]`, the inline clients a name reaches, recursively, guarded against cycles.
- Message keys are under `forms.problem.exit.*`. Each rule carries its `v0.3.6` citation in a comment.

- [ ] **Step 1: Write the failing tests**, one `it` per refused case, each asserting the path and `messageKey`:
  - `clientRules`:
    - `address` is required unless `direct`;
    - `transport: 'udp'` is only for WireGuard;
    - `quic_settings` needs `transport: 'quic'`;
    - `direct` or WireGuard can't sit inside a wrapper;
    - vision needs VLESS directly inside, without native encryption;
    - VLESS-level `vision` needs encryption and refuses `h2mux`;
    - Reality needs `sni_hostname`. A missing `short_id` is not a problem, since shoes only warns (`validate.rs`, "default short_id (all zeros)"): the Reality client card shows the note `forms.client.realityShortId` instead, tested in Task 6;
    - Snell refuses the 2022 ciphers;
    - a client TLS `cert` needs a `key`, and the reverse;
    - `key_exchange_groups` aren't allowed with `shadowtls_password`.
  - `clientGroupRules`:
    - `default` only for a selector, and it must name a member;
    - `url`, `interval`, `timeout`, `tolerance` and `lazy` only for a URL test, with `url` required; `interval` 1–86400; `timeout` 1–60000 and at most `interval`·1000;
    - `health_check` only for a fallback and required there, with `timeout_ms` 1–32767;
    - the probe URL: http(s), no credentials or fragment, at most 2048 bytes, not loopback, link-local, `198.18.0.0/15`, unspecified or multicast;
    - selector inline members need a `name`;
    - selector and URL test members must be distinct; fallback members non-empty and distinct;
    - a fallback can't use a WireGuard exit with more than one `peer_client_chain` path, nor NaiveProxy behind more than one prefix;
    - a self-reference, a cycle through another group, and an unknown reference;
    - a sound group of each type passes.
  - `chainRules`:
    - `direct`, WireGuard and XHTTP over QUIC past hop 0, after expanding the named group;
    - QUIC `key_exchange_groups` only at hop 0;
    - an unknown group in a hop;
    - an empty chain;
    - a sound two-hop chain passes.
- [ ] **Step 2: Run them.** `npx vitest run src/forms/__tests__/exit-rules.spec.ts` fails.
- [ ] **Step 3: Implement**, with en/ru messages.
- [ ] **Step 4: Run the panel checks.** All pass.
- [ ] **Step 5: Commit** `feat(panel): field rules for exits and chains`.

### Task 6: The group form

**Files:**
- Modify: `frontend/src/components/forms/EntryForm.vue`, `ProtocolSection.vue`, `context.ts`
- Create: `frontend/src/components/forms/MembersSection.vue`, `ClientCard.vue`
- Test: `frontend/src/components/forms/__tests__/stage3.spec.ts`

**Interfaces:**
- Consumes: Tasks 3–5.
- Produces:
  - `EntryForm` accepts `kind: 'client_group'` (with `side: 'client'`) and a new prop `clientGroups?: Map<string, Obj>` (every group from every source, this one's previous version excluded). It runs `validateEntry(…, 'client_group')`, `clientGroupRules` and, per inline member, `clientRules`.
  - `FormContext` gains `clientGroups: Map<string, Obj>`.
  - `ProtocolSection` picks `clientProtocolsFor`/`clientProtocolSpec` and `$defs/clientProtocol` when `form.side === 'client'`.
  - `MembersSection` props: `{ value: unknown; segments: string[]; selector: boolean }`, emitting `update`. It holds cards that are either a group reference (a select over `[...form.clientGroups.keys(), 'direct']`) or a `ClientCard` (props `{ value: Obj; segments: string[] }`). Members can be reordered and removed.

- [ ] **Step 1: Write the failing tests** in `stage3.spec.ts`:
  - `a one-server exit renders its client and saves the group unchanged` (a no-op save emits a deep-equal value);
  - `keeps a single member single and the client_proxy alias until a second member is added` (Review Focus 2);
  - `type switch drops refused keys and restores them on switching back` (selector `default`, URL test `url`/`interval`, fallback `health_check`; Review Focus 3);
  - `reference picker lists groups from every source plus direct`;
  - `client picker inside TLS has no direct or WireGuard`;
  - `selector member without a name is flagged`;
  - `URL test opens with the generate_204 probe` (`https://www.gstatic.com/generate_204`, interval 300);
  - `fallback opens with health_check { url: generate_204, interval_secs: 300 }`;
  - `WireGuard client generates its own keys and shows the public half`;
  - `noUdp protocols say so` (SOCKS shows `forms.client.noUdp`).
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.** The type switch keeps dropped values in the form's memory, as stage 1's protocol switch does (`0ed40fa`). Unknown keys on a member card go to that card's Other fields, as on a target card.
- [ ] **Step 4: Run the panel checks**, plus build and bundle.
- [ ] **Step 5: Commit** `feat(panel): client group form with members and inline clients`.

### Task 7: Share the Listeners page's machinery

**Files:**
- Create: `frontend/src/composables/useEntriesPage.ts`
- Modify: `frontend/src/views/ListenersView.vue`, `frontend/src/composables/useEntryDraft.ts`
- Test: `frontend/src/views/__tests__/ListenersView.spec.ts` (unchanged and still passing), `frontend/src/composables/__tests__/useEntriesPage.spec.ts`

**Interfaces:**
- Produces: `useEntriesPage(opts: { page: 'listeners' | 'exits'; kinds: EntryKind[]; noun: (kind: EntryKind) => string })`. It returns what ListenersView's script holds today for:
  - the form: `editing`, `formValue`, `openForm`, `openRow`, `openNew`, `closeForm`, `discard`;
  - drafts and their conflicts: `newDraft`, `resumeNew`, `discardNew`, `conflict`, `useConflictDraft`, `dropConflictDraft`;
  - review and apply: `review`, `pending`, `impact`, `ask`, `confirm`, `save`;
  - row actions and Adopt: `rowAction`, `startAdopt`;
  - focus return;
  - `rows` filtered to `kinds`.

  Keep the names; the view keeps its template and the listener-only parts (presets, ports, TUN names, connections).
- Draft keys get the page as a namespace: `useEntryDraft('<page>:new' | '<page>:<id>', user)`. Existing `new` and `<id>` keys are read once as `listeners:` keys, so a draft saved before the upgrade survives. The page drops only drafts in its own namespace whose row is gone.

- [ ] **Step 1: Write the failing tests** in `useEntriesPage.spec.ts`: `exit and listener new drafts don't collide`, `the listeners page keeps exit drafts`, and `an old unprefixed new draft opens on the Listeners page` (Review Focus 4).
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Move the code** out of `ListenersView.vue` into the composable without changing behaviour.
- [ ] **Step 4: Run the panel checks.** `ListenersView.spec.ts` passes unchanged, along with the new tests.
- [ ] **Step 5: Commit** `refactor(panel): share the entries page between Listeners and Exits`.

### Task 8: The Exits page

**Files:**
- Create: `frontend/src/views/ExitsView.vue`, `frontend/src/components/exits/ExitList.vue`, `ExitRow.vue`, `AddExitDialog.vue`, `exit-info.ts`
- Create: `frontend/src/i18n/locales/{en,ru}/exits.json` (and the line in `locales/en/index.ts`)
- Modify: `frontend/src/router/index.ts` (lazy `/exits`, name `exits`), `frontend/src/components/sidebar/SidebarNav.vue` (nav item, `group: 'configure'`, `feature: 'forms-exits'`, between Listeners and Config), `nav.json`
- Test: `frontend/src/views/__tests__/ExitsView.spec.ts`, `frontend/src/components/exits/__tests__/AddExitDialog.spec.ts`

**Interfaces:**
- Consumes: Tasks 5–7; `useProxies()` (`proxies`, `load`) for live picks; the `/proxies#proxy-<name>` deep link.
- Produces, in `exit-info.ts`:
  - `clientGroups(rows: EntryRow[]): Map<string, Obj>`;
  - `usedBy(rows: EntryRow[], name: string): EntryRow[]`, through `groupReferences`;
  - `memberLine(member: unknown): string` (`nl · VLESS · Reality · 203.0.113.7:443`, or the group name);
  - `oneServerExit(name: string, client: Obj): Obj` → `{ client_group: name, client_proxies: [{ ...client, name: `${name}-1` }] }`.
- The row shows:
  - the name and type label;
  - member lines;
  - the live pick: the selector's `now`, the URL test's `now` with its last delay, the fallback's `now`;
  - "used by …", as links to the Listeners page or the editor.
- Panel rows open the form. Custom rows offer Adopt behind `forms-adopt`. `main.yaml` rows are read-only.
- Delete and rename warnings list `usedBy` from every source. A rename also says that the selector's stored pick is dropped (`exits.renameSelector`).

- [ ] **Step 1: Write the failing tests:**
  - `lists client groups from every source in render order with their members`;
  - `shows the selector pick from /proxies with a link to the Proxies page`;
  - `adds a one-server exit named <group>-1 and saves through the review dialog` (the message `Add exit nl`);
  - `adds a URL test group of existing exits`;
  - `adopts a client group from the YAML editor and moves it back`;
  - `warns before deleting a group a listener uses, naming it` and `warns on renaming a selector member` (Review Focus 5);
  - `hides the page without forms-exits`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement**, with mobile list-then-form and desk side-by-side, as on the Listeners page.
- [ ] **Step 4: Run the panel checks**, plus build and bundle.
- [ ] **Step 5: Commit** `feat(panel): exits page`.

### Task 9: Routing a listener through exits

**Files:**
- Modify: `frontend/src/components/forms/RouteChoice.vue`, `frontend/src/components/listeners/AddListenerDialog.vue`, `frontend/src/views/ListenersView.vue` (pass `clientGroups`)
- Create: `frontend/src/components/forms/ChainEditor.vue`
- Test: `frontend/src/components/forms/__tests__/RouteChoice.spec.ts` (create), `frontend/src/components/listeners/__tests__/AddListenerDialog.spec.ts`

**Interfaces:**
- Consumes: `chainRules`, `FormContext.clientGroups`.
- Produces: `RulesMode = 'direct' | 'block' | 'group' | 'exit' | 'chain' | 'custom'`. The values written:
  - exit: `[{ masks: '0.0.0.0/0', action: 'allow', client_chain: name }]`;
  - chain: `[{ masks: '0.0.0.0/0', action: 'allow', client_chain: [hop, …] }]`, where a hop is a group name or `{ pool: [names] }`.

  `rulesMode` recognises exactly these shapes, with `mask` or `masks`, and `action` absent or `'allow'`. Anything else stays custom. `ChainEditor` props: `{ hops: unknown[]; segments: string[] }`, emitting `update`. Each hop is a group picker or a pool of pickers, and they reorder. `AddListenerDialog` adds `Through exit <name>` routes, one per client group, writing the exit value.

- [ ] **Step 1: Write the failing tests:**
  - `writes and reopens the exit mode`;
  - `writes and reopens a two-hop chain with a pool`;
  - `a rule with another mask or with block stays custom, unchanged`;
  - `flags a hop-1 group whose members include direct`;
  - `checks a hop naming a main.yaml group against that group's members` (Review Focus 1);
  - `WireGuard listener's exit mode still writes explicit rules`;
  - `Add dialog offers Through exit for each client group`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement**, with en/ru labels under `forms.route.rules.exit|chain`.
- [ ] **Step 4: Run the panel checks**, plus build and bundle.
- [ ] **Step 5: Commit** `feat(panel): route a listener through an exit or a chain of exits`.

### Task 10: Fixtures through the pinned shoes

**Files:**
- Create: `frontend/src/forms/__tests__/exit-fixtures.spec.ts`, `sidecar/tests/fixtures/exits/*.json`, `sidecar/tests/fixtures/exits-refused/*.json`
- Modify: `sidecar/tests/e2e_config.rs`

**Interfaces:**
- A fixture is a JSON array of entries rendered after `main.yaml`'s controller entry. Accepted fixtures:
  - one per group type (round robin of one SOCKS server, a selector of two named VLESS + Reality members, a URL test, a fallback);
  - a listener through an exit;
  - a listener through a two-hop chain with a pool;
  - a one-server exit of each client protocol with a working sample (credentials made up, addresses in `203.0.113.0/24`).

  Refused fixtures carry `{ "entries": [...], "expect": "<substring of shoes' error>" }`, one per refused case in the spec's Stage 3 list. The panel test builds each fixture with the same helpers the forms use (`oneServerExit`, the RouteChoice writers), asserts that the panel's own rules agree (no problems for an accepted fixture, the matching `messageKey` for a refused one), and writes the files under `UPDATE_EXIT_FIXTURES=1`.

- [ ] **Step 1: Write the panel test** and generate the fixtures: `UPDATE_EXIT_FIXTURES=1 npx vitest run src/forms/__tests__/exit-fixtures.spec.ts`.
- [ ] **Step 2: Write the e2e tests.** `exits_pass_shoes_check` runs each accepted fixture through `shoes check`. `exit_refusals_match_shoes` expects each refused fixture to fail, with stderr containing `expect`. Both skip without `SHOES_BIN`, as `presets_pass_shoes_check` does.
- [ ] **Step 3: Run** `SHOES_BIN=<pinned 0.3.6 shoes> cargo test --test e2e_config`. Every fixture behaves as its file says. Where shoes disagrees with a panel rule, fix the rule and its test, not the fixture.
- [ ] **Step 4: Commit** `test: exits and chains checked by the pinned shoes`.

### Task 11: Docs and the design pass

**Files:**
- Modify: `specs/27-protocol-forms.md` (status; tick the Stage 3 criteria with how each is checked; anything that diverged), `ROADMAP.md` (M3 line), `AGENTS.md` (status sentence), `frontend/AGENTS.md` (layout: `components/exits/`, `ExitsView`, `useEntriesPage`, `exit-rules.ts`; the routes count), `.claude/skills/shoes-panel/SKILL.md` and `references/architecture.md`, `references/component-patterns.md`, `CHANGELOG.md` (`[Unreleased]`)

- [ ] **Step 1: The design pass.** Run every new form and the Exits page in Chromium against the mock hub (`VITE_MOCK_HUB=true`) at 375 and 1280 px, in en/ru and both themes, with every "More options" open and members added. Check for horizontal overflow, controls under 44 px, unlabelled inputs and console errors, and look at the screenshots. Then run `.claude/skills/impeccable/scripts/impeccable detect --json` over the changed components. Fix what it finds in the owning component, with a test where the fix is behavioural.
- [ ] **Step 2: Update the docs** listed above, so none of them is wrong about stage 3.
- [ ] **Step 3: Run every check:** panel lint, test, build, bundle; sidecar fmt, clippy, test with `SHOES_BIN`; `shellcheck deploy/*.sh tools/*.sh`.
- [ ] **Step 4: Commit** `docs: stage 3 of the protocol forms`, push, and open the PR (`Refs #70`, the stage 3 acceptance table, the checks run). Report it to the owner, who merges.
