# AGENTS.md: frontend

The Vue panel. Repo-wide rules (commits, specs, releases, security) are in the [root AGENTS.md](../AGENTS.md).

## Stack

- Vue 3.5 with the Composition API (`<script setup lang="ts">`), TypeScript strict
- Vue Router 5 (lazy-loaded routes), Pinia 3 (setup stores)
- Vite 8, Vitest 5 (jsdom) with `@vue/test-utils`
- No UI or chart library: a custom CSS design system with dark and light themes, and a hand-written SVG chart

## Commands

```bash
npm install                                   # npm 11 (npm 10 crashes on vitest 5's peers)
npm run dev                                   # http://localhost:5173/, mock controller
npm test                                      # vitest run
npm run build                                 # vue-tsc -b + production build
npm run lint                                  # ESLint, scoped to i18n (raw text, keys, locale parity)
npm run check:bundle                          # after a build: entry budget, lazy chunks and locale areas, no eval (the hub's CSP)
npm run preview:csp                           # serve dist/ with the hub's Content-Security-Policy
npm run gen:validator                         # regenerate src/forms/entry-validator.generated.js from schema/
npx vue-tsc --noEmit -p tsconfig.app.json     # type-check only
```

Mock mode is on by default (`VITE_MOCK=true` in `.env`). `VITE_MOCK_CONNECTIONS=4000 npm run dev` raises the mock's connection table for load-testing the Connections view (default 40), and `VITE_MOCK_LOG_RATE=50` streams that many log lines a second for the Logs view (the mock process logs at `debug`). To use a real controller, run `VITE_MOCK=false npm run dev` and add the server in the welcome flow: the controller URL plus the `secret` of a `clash_api_address` entry. shoes always requires a secret, and the panel origin (`http://localhost:5173`) must be in that entry's `cors_origins`.

Hub mode only exists in production builds served by `shoes-admin`, which writes `"mode": "hub"` into `/config.json`. To try it, build the panel and run the sidecar (see `../sidecar/AGENTS.md`).

## Two modes

`lib/app-mode.ts` → `getAppMode()` returns `'hub'` or `'direct'`; mock builds are direct unless `VITE_MOCK_HUB=true` (`VITE_MOCK_HUB=true npm run dev`), which fakes the hub's `/auth`, `/status` and `/config` routes in `mock/hub.ts` (sign in as admin/admin). Controller calls still use the controller mock.

The Config view (`views/ConfigView.vue`, `components/config/`) is the hub's YAML editor. It shows up only in hub mode when `/status` lists the `config-apply` feature, and its routes live in `lib/hub-api.ts`. CodeMirror is lazy-loaded, so keep it out of the main bundle. With `VITE_MOCK_HUB=true`, `mock/hub.ts` also serves the entries and generate routes (the forms' mock backend: the hub's status codes, name checks and feature flags) and keeps in-memory revisions and simulates every apply outcome: magic lines in the custom YAML trigger the failure modes (`# mock: reject`, `# mock: failed-restored`, `# mock: silent`, `# mock: drift`, `# mock: drift-<marker>` for a hand edit that carries `# mock: <marker>`, `# mock: invalid`, a repeated `name:` or `type: sock`; the list is at the top of `mock/hub.ts`). Drift Import and Overwrite run the mock's apply over the hand edit, as the hub does.

The protocol forms (spec 27) edit managed entries through `useHubEntries`. `components/forms/EntryForm.vue` renders one server, TUN, client group, rule group, rule-set group (`rule_source_group`), DNS group, certificate source, PEM or global settings entry (`kind`; an exit's form has side `client`; the pages pass every rule group and rule-set group (one map, `ruleGroupsByName`), DNS group, client group, TUN and certificate source from all sources as Maps, the PEM names, and `/status` `dirs`; what shoes only warns about goes to the form context's `warnings`, shown beside the field and never blocking a save) from the generated JSON Schema plus the overlay in `forms/registry/`, and keeps keys it doesn't know in an "Other fields" YAML block. Inline problems come from `forms/rules.ts`, `forms/exit-rules.ts` (inline clients, client groups, names against every source, chain hops), stage 4's `forms/routing-rules.ts` (rule groups, rule-set groups and their files, DNS groups and fake IP), `forms/certificate-rules.ts` (certificate sources, ACME across entries, PEMs, the TLS/QUIC identity) and `forms/global-rules.ts` (limits, the cache), and `forms/validate.ts`. A form's name is checked inline against `existingNames`, the names other entries hold in its namespace (control names for servers, TUNs and client groups; the other entries of its kind for DNS groups, certificate sources and PEMs, and of both kinds for a rule group or rule-set group, which share one namespace in shoes, `listener-info.ts` `kindNamesInUse`), and paths in entries are compared and shown resolved through `lib/paths.ts` (`resolvePath`, `samePath`, `resolvedPath`); a rule's Match goes through `forms/masks.ts` (`readMasks`/`writeMasks`: conditions, or Match as YAML for `all`, `not` and a nested `any`; an unchanged save returns the original value). `validate.ts` uses `forms/entry-validator.generated.js`, ajv's validators compiled ahead of time for each `EntryKind` in `forms/entry-kinds.ts` (`$defs/serverEntry`, `tunEntry`, `clientGroupEntry`, and stage 4's `ruleGroupEntry`, `ruleSourceGroupEntry`, `dnsGroupEntry`, `certificateSourceEntry`, `pemEntry`, `globalSettingsEntry` (the `global_settings` kind), `cacheFileEntry`; `ENTRY_DEFS` maps kind to def) by `tools/gen-entry-validator.mjs` (`npm run gen:validator`; `entry-validator.spec.ts` fails while it's stale). Never compile a schema with ajv in the browser: ajv runs its generated code with `new Function`, which the hub's CSP (no `'unsafe-eval'`) refuses, and `npm run check:bundle` fails on any `new Function` or `eval` in the build. `npm run preview:csp` serves a build with the hub's CSP to try it. The validator is large, so `validate.ts` may only be imported from lazy forms code: `npm run check:bundle` fails if its `ajv` chunk reaches the entry chunk's static imports. Nothing in `components/forms/` may be imported statically from the entry; the forms load with their lazy route. A page remounts `EntryForm` (`:key`) for each entry it opens, and passes `fresh` for a new one. An entries page's form, drafts, review and apply, row actions and Adopt are `useEntriesPage({ page, kinds, noun })` (review and apply in `useEntriesReview`); the page names its template refs `form`, `formHeading`, `formSave` (the form's top Save) and `listCard`, and its review titles are `<page>.review.<action>`. A review records the control that opened it (a form's Save before it disables itself while the hub checks) and, however it closes, focus goes back there, else to the open form's Save, else to the list's or the page's heading; when the review closed the form, focus goes to what opened the form. The Config page's Apply and the History panel's row buttons, which disable themselves while they work, record themselves first (`lib/focus-return.ts`) and get focus back when their dialog closes (or the page's heading once Apply has nothing left to apply), and a review that stays open on an outcome moves focus to its heading. On a 412 every page shows `components/config/EntryStaleBanner.vue` (`config.entryStale.*`, a static area), which adds that the edited entry changed too when `stale.rowChanged`. After an apply (a form's, a row action's, Adopt's) every page shows `components/config/EntryApplyStatus.vue` under its header (`status` and `dismissStatus` from `useEntriesPage`): the revision and outcome in the Config page's words (`lib/apply-outcome.ts`, which `ReviewDialog` uses too), in a live region that never takes focus, cleared by the next review or form, by Dismiss, or by leaving the page. A delete or Disable of an entry in use (`ExitWarning`'s `ack`) needs the review's `acknowledge` checkbox ticked before Apply, and a refusal keeps the warning beside shoes' message. The Disable, Enable and Delete reviews show the impact from `entries.check(entry, id, enabled)` (the hub checks the row turned off with `enabled: false`). The Listeners page (`views/ListenersView.vue`, `components/listeners/`, the lazy `/listeners` route behind `forms-listeners`) lists every server and TUN entry from all sources and saves through the review dialog (TUN forms behind `forms-server-all`); on a 412 the form stays open with the operator's values. The Exits page (`views/ExitsView.vue`, `components/exits/`, the lazy `/exits` route behind `forms-exits`) lists every `client_group` from all sources with its members, the controller's live pick from `/proxies` (linked to `/proxies#proxy-<name>`) and the entries that use it (`exit-info.ts` `usedBy`, through `groupReferences`). Its groups are round robin, selector or URL test (shoes 0.3.7 has no Fallback). Members follow shoes 0.3.7 (`forms/group-members.ts`, spec 28 "Panel → Exits"): the form and the Add dialog write `client_chains: [{chain: [m]}, …]`, each member its own alternative, a one-server exit included; a plain list of hops is one chain; a row written with the deprecated `client_proxies` (or a plain list) opens and toggles respelled (`entry-kinds.ts` `asWritten`), so the review diff shows the change, while Adopt keeps the YAML as written. `MembersSection` edits a one-hop member (a group reference or a `ClientCard`) and shows a multi-hop, pooled or named member as a YAML card (`MatchYaml`), kept as written; `exit-rules.ts` checks each member's hops by position and compares members by controller name; deleting or disabling a group in use warns in the review dialog with those entries (`ExitWarning`), and renaming one warns in the form pane, beside the hub check's refusal: shoes refuses all three while other entries name the group. The Routing page (`views/RoutingView.vue`, `components/routing/`, the lazy `/routing` route behind `forms-routing`, with the `routing` locale area) lists every `rule_group`, `rule_source_group` and `dns_group` from all sources in two sections: rule groups and rule-set groups share the first (one namespace in shoes), DNS groups the second. Each row shows its kind (Rules, Rule-set group, DNS), a one-line summary and the entries that use it (`routing-info.ts` `usedBy(rows, kind, name)`, by shape: `rules`/`override_rules` and their aliases at any depth name a rule group; a `{rule_source_group}` mask, in a rule or in another rule-set group's expression, names a rule-set group; `dns.servers`, DNS group members and `bootstrap_url` name a DNS group), with the same warnings as an exit (reusing `ExitWarning`). shoes 0.3.7 split the kinds (spec 28): a rule group holds rules only, and its form shows rule cards with no type switch; a rule-set group holds rule-set files, and its form shows source cards (`RuleSourcesSection`); a rule group with a bare path or a flat `{path}` source, or a rule-set group with an expression or a remote source, opens its items as YAML (decided when the form opens). The rule-set group condition writes `{rule_source_group: x}` and picks among the `rule_source_group` entries; a listener's routing picker offers `rule_group` entries only. "Used by" names an entry with `listener-info.ts` `useLabel` (its name; an unnamed server by address and layers, `0.0.0.0:443 · Trojan · TLS`; an unnamed TUN by its device), on the Exits and Certificates pages too. Each section has its own Add ("Add rule group", "Add DNS group"), which opens the Add dialog on its kind (`AddRoutingDialog` `start`); the dialog starts Rules (a `rule_group`), Rule-set files (a `rule_source_group`) or a DNS group (blank or a `DNS_PRESETS` preset). A rule-set group row, from any source, offers **Reload shoes**: `useEntriesReview`'s `askReload(title)` (`POST config/reload` through `useHubConfig().reload()`), shown in `ReviewDialog` with `mode="reload"` (no diff, no message, a reload's own outcome wording; the dialog stays on the outcome after a 200 too). `RouteChoice` links its group pickers to `/routing` when the hub offers `forms-routing`. The Certificates page (`views/CertificatesView.vue`, `components/certificates/`, the lazy `/certificates` route behind `forms-certificates`, with the `certificates` locale area) lists every `certificate_source` and `pem` from all sources in two sections, each with its kind (Files, ACME, PEM), a summary (`certificate-info.ts` `summary`: paths, domains and challenge, a relative PEM path with where it resolves under `dirs.config`, and a PEM's text only as what it holds, never the text) and the entries that use it (`usedBy(rows, kind, name)`, by shape: `certificate_source` in server entries, a PEM name in `cert`, `key` or `client_ca_certs` at any depth), warning as the Routing page does. An ACME row links to `/logs?q=certificate%20source%20<name>` (the controller has no certificate status), and a PEM file row offers Reload shoes. Its Add dialog starts a Files source, an ACME source (Let's Encrypt staging, `ACME_DEFAULT_DIRECTORY`, HTTP-01 on `0.0.0.0:80`, `state_dir` `<dirs.data>/acme/<name>`) or a PEM. The forms are `CertificateSourceForm` (with `AcmeTerms`: `generate('acme-terms')`, `terms_of_service` written only once ticked, the hub's error and a paste field on failure; stored terms open ticked without a fetch, and Check again or a directory change fetches; known terms not ticked, a mismatch and an unticked paste are its own blocking problems (`useProblems().report`), unknown terms only warn, and a directory change that drops accepted terms says so in a live region; a new `state_dir` proposed while an existing ACME source's domains or directory differ) and `PemForm` (`path` or `data`; `data` folds behind Show). A TLS target's (the default one included, now a card) and a server `quic_settings`' identity is `IdentityChoice` (the registry's `identity` widget): a certificate source from `certificateSources` or a certificate and key, the other kept in memory, never both and never one of the pair written; an entry with both is flagged and left as it is. A TLS, default or Reality target (`TargetCard`) and a TLS or Reality client (`ProtocolSection`) show the Vision switch only where shoes takes it, VLESS inside without native decryption or encryption (`showsVision` in `forms/registry/server/tls.ts`); a `vision: true` elsewhere stays shown and flagged. `CertificateField` and `client_ca_certs` suggest PEM names. The Global page (`views/GlobalView.vue`, `components/global/`, the lazy `/global` route behind `forms-global`, with the `global` locale area) holds shoes' two singletons, `global_settings` and `cache_file_path` (row kinds `global_settings` and `cache_file`; unnamed, so a row is labelled by its noun and passed to the row actions as `named: true`), one card each. A card shows the row from whichever source holds it: the panel's opens the limits form or is the cache switch, a YAML editor row offers Adopt and the card offers no form of its own, a `main.yaml` row is read-only; with none anywhere the limits card offers Set limits. The page writes `global_settings`: an entry written `global_limits`, the old name shoes 0.3.7 still reads and the hub refuses to write, opens in the form under the current name, and saving, toggling or adopting it writes `global_settings` (`forms/entry-kinds.ts` `withCurrentKeys`; `AdoptDialog`'s `renamedKey` says so). The limits form is `EntryForm` `kind: 'global_settings'` (`LimitsForm`, a `LimitField` per key: a count, seconds, or a size shown in KiB or MiB and written in bytes, the unit starting from the value and switchable without changing the size; an empty field writes no key; shoes' defaults as placeholders; 0 left as typed for the rules to refuse). The cache is `CacheSwitch`: off is no entry, on adds `cache_file_path: <dirs.data>/selections.json`, an existing file is kept and can be changed under More options, and each change is reviewed as a restart. The session store keeps `/status` `dirs` (`session.dirs`) for the forms. The mock hub refuses a reference to an unknown client group with shoes' wording, in check and apply, and the hub's reserved names (`DIRECT`, `REJECT`, `GLOBAL`; `direct` for a group) as the hub's name check does. It mirrors stage 4's hub too: the rule-set group, rule group (one namespace for both), DNS group, certificate source, PEM, `global_settings` and `cache_file_path` kinds, a second `global_settings` (a `global_limits` counting as one) or `cache_file_path` in any source refused ("shoes allows one"), an entry sent with `global_limits` refused and an adopted one renamed, a client group's `{name, chain}` member claiming a control name, a cache path change checked as a restart, `config/reload`, `generate/acme-terms` (a 502 for `https://unreachable.example`, and for `https://bad-terms.example` the hub's refusal of terms that aren't an https URL) and `/status` `dirs`. Presets live in `forms/presets.ts` (and the DNS groups' in `forms/dns-presets.ts`); a preset behind TLS or QUIC has no certificate, so it opens with the identity flagged. `presets.spec.ts` writes each preset to `sidecar/tests/fixtures/presets/` (`UPDATE_PRESET_FIXTURES=1` after a change), which the sidecar's e2e runs through `shoes check`. `exit-fixtures.spec.ts` does the same for exits, groups and the exit and chain routing modes (`sidecar/tests/fixtures/exits/`, and `exits-refused/` for each case the exit rules refuse, with the substring of shoes' error; `UPDATE_EXIT_FIXTURES=1` after a change). `stage4-fixtures.spec.ts` does it for stage 4's kinds (`sidecar/tests/fixtures/stage4/` and `stage4-refused/`; a refusal names the field rules' problems, the hub's name check (`hub`) or only the disk; `UPDATE_STAGE4_FIXTURES=1` after a change). Its rule-set files sit in `stage4/files/`, written by `make-files.mjs` there. The entries pages' review dialog (`ReviewDialog` `file="panel"`) diffs `panel.shoes.yaml` under that heading and hides its secrets on both sides until "Show secrets" (reset on each open): `forms/secrets.ts` is the one rule (`isSecret`, by key at any depth: the registry's `secret` widget and secret generators, plus the controller `secret`, a PEM's `data` and any inline PEM private key), and `maskSecrets` swaps each value for "[hidden N]", one number per distinct value, so a changed secret's line still shows as changed. The dialog imports it dynamically, so the Config page, whose editor shows the text in full, never loads the registry. A form's View YAML (`ViewYaml`) masks the same secrets with its own Show secrets, reset when the block closes. `DiffView` folds unchanged context to three lines around each hunk, with a Show all lines toggle. Entry drafts (`useEntryDraft(key, username)`) hold secrets in plain text: they are scoped per user, each page has its own namespace (`listeners:new`, `exits:<id>`, `routing:<id>`, `certificates:<id>`, `global:<id>`; an old unprefixed key is read as a `listeners:` one and moved), a row's draft is keyed by its id and records the row it was made from, the page drops the drafts in its namespace whose row is gone, drafts older than 24 hours are dropped when read, and explicit sign-out clears them all (`clearEntryDrafts`); a session expiry keeps them. A row's actions (every entries page, every width): a panel row shows Edit and one More menu, `components/common/ActionMenu.vue` (props `name`, the row's label for the button's "More actions for <name>"; `items`, each `{ id, label, disabled?, hint?, danger?, test? }`; `disabled`, the page's `busy`; emits `select(id)`; strings in the static `common.actionMenu`), whose items come from `components/config/row-menu.ts` `rowMenuItems` in one order (Enable or Disable, Move up and Move down where the page orders rows, Reload shoes where it applies, Edit as YAML, Delete last). An item that can't run now is `aria-disabled`, never omitted, with its `hint` tied to it. A YAML editor row keeps Adopt (and Reload shoes) inline, and a `main.yaml` row only Reload shoes. The menu opens in the top layer (popover API), placed by `menu-place.ts`. Focus rule for a menu action: choosing an item closes the menu and focuses its button before `select` arrives, so the review records the menu button as its opener (the items are gone by then); focus comes back to that button when the review closes, a Move included (rows keep their key), or to the list's or page's heading once the row is gone. Specs drive row actions with `chooseRowAction(row, 'delete')` and read a menu with `rowMenu(row)` (`views/__tests__/review-focus.ts`). A row with a draft shows `components/config/EntryRowDraft.vue` (`config.entryDraft.*`) in the list while its form isn't open (`useEntriesPage` `hasDraft`, an item's `draft`): Resume is the row action `resumeDraft` (the row's form, on its draft, or the draft offered when the row changed since) and Discard `discardDraft` (focus goes to the row's Edit). The Config page links to each entries page (`config.manage.<page>`) whose `forms-<page>` feature the hub offers and whose kinds the editor's text holds (`custom-items.ts` `customKinds`, `entryKind`, loaded lazily with the editor's names).

| | Direct | Hub |
|---|---|---|
| Sign-in | optional passphrase vault (`stores/auth`), `/welcome`, `/unlock` | cookie session (`stores/session`), `/login` |
| Controller | server registry (`stores/server`), URL + secret in the browser | `<base href>` + `api/v1/hosts/local/controller` on the hub, no secret in the browser |
| 401 / dropped socket | — | `lib/session-expiry.ts` → `confirmSignedOut()` re-checks `/auth/me` before redirecting |
| Status | — | `lib/hub-api.ts` → `fetchHubStatus()` (`/api/v1/status`) |

`lib/endpoint.ts` → `resolveEndpoint()` is the one place REST and streams get their base URL and token, so both always target the same host. Never build controller URLs anywhere else.

## Layout

```
src/
├── assets/main.css          Theme tokens (dark/light), global page chrome, animations
├── composables/
│   ├── useApi.ts            REST client for the controller (the mock/real branch lives here)
│   ├── useStream.ts         Refcounted WebSocket channels with backoff + server retarget;
│   │                        auth probe on repeated failed upgrades; useStreamHealth for the badge
│   ├── streams.ts           StreamDefs: useTraffic, useMemory, useConnections, useLogs
│   ├── useConnectionRates.ts  /connections frames → per-connection rates (utils/rates.ts)
│   ├── useConnectionFilter.ts URL-backed filter, sort and facets for the Connections view
│   ├── useMediaQuery.ts     Reactive matchMedia
│   ├── useInbounds.ts       Listener names from /rules (idle listeners); reload on stream open or reload
│   ├── useLatestGeneration.ts Newest shoesGeneration this stream session
│   ├── useLogTail.ts        useLogs for a changing level: one subscription per level, released on switch
│   ├── useProxies.ts        /proxies polling (visible tab only), optimistic select, latency tests via lib/limit
│   ├── useHubEntries.ts     Hub /entries and /generate client (per instance; writes queued, each with its If-Match)
│   ├── useEntryDraft.ts     An unsaved entry form in this browser (best-effort localStorage), namespaced by page
│   ├── useEntriesPage.ts    An entries page's form, drafts, focus return; useEntriesReview.ts: review, apply, row actions, Adopt
│   ├── useNow.ts            Refcounted reactive clock
│   └── useTheme.ts          Deprecated shim over the settings store
├── components/
│   ├── auth/                ModeChooser, PassphraseSetup, ServerSetup, UnlockForm (direct mode)
│   ├── common/              DataCard, BrandMark, ConnectionTest, VirtualList, ActionMenu (a row's More menu; menu-place)
│   ├── connections/         Toolbar, Table, Cards (mobile), Drawer, RouteBreadcrumbs
│   ├── proxies/             GroupCard, MemberRow, ExitCard, DelayBadge, DelaySparkline, ProtocolBadge
│   ├── rules/               RulesSection, RuleTargetChip
│   ├── logs/                LogsToolbar, LogList (follow-tail over VirtualList), LogRow
│   ├── dashboard/           TrafficCard, TrafficChart, InstanceCard, RouteFlowCard/RouteFlow/RouteFlowList, TopDestinationsCard
│   ├── forms/               EntryForm and its parts (spec 27): SchemaField, FieldGroup, ProtocolSection,
│   │                        Targets/TargetCard (TLS, Reality, ShadowTLS), HandshakeSection, WsTargetsSection,
│   │                        WireguardPeers, MembersSection, ClientCard (exits), RouteChoice (rules, dns) and ChainEditor,
│   │                        RulesSection/RuleCard/ConditionList/MatchYaml and RuleSourcesSection/RuleSourceFields
│   │                        (rule groups; card-list.ts reorders the cards), DnsServersSection/DnsServerCard and FakeIpSection
│   │                        (DNS groups), CertificateSourceForm/AcmeTerms and PemForm (certificates),
│   │                        LimitsForm/LimitField (global limits), MoreOptions (every "More options"), SubgroupField (a field's nested group: `fields` from
│   │                        registry/nested.ts, a `presence` switch, or `item` cards), IdentityChoice
│   │                        (TLS/QUIC identity), CertificateField, AddressField, GenerateButton, PublicKey,
│   │                        OtherFields, ViewYaml
│   ├── config/              YamlEditor, ReviewDialog, DiffView, HistoryPanel, ProblemsPanel, DriftBanner, MainYamlPanel,
│   │                        ConfigStatusStrip; EntryStaleBanner, EntryApplyStatus, EntryRowDraft, row-menu (every entries page)
│   ├── listeners/           ListenerList, ListenerRow, AddListenerDialog, AdoptDialog, listener-info (spec 27)
│   ├── exits/               ExitList, ExitRow, ExitWarning, AddExitDialog, exit-info (spec 27, stage 3)
│   ├── routing/             RoutingList, RoutingRow, AddRoutingDialog, routing-info (spec 27, stage 4)
│   ├── certificates/        CertificateList, CertificateRow, AddCertificateDialog, certificate-info (spec 27, stage 4)
│   ├── global/              GlobalRow, CacheSwitch, global-info (spec 27, stage 4)
│   ├── settings/            Servers, Auth, Account (hub), Appearance, About + form pieces
│   └── sidebar/             SidebarNav (navigation, theme toggle, lock / sign out)
├── forms/                   Protocol forms' logic (spec 27): registry/ (the overlay on the JSON Schema:
│                            fields, widgets, wrap rules; server/ and client/ protocols; routing.ts, certificates.ts and global.ts for stage 4's kinds), rules.ts (cross-field
│                            checks), exit-rules.ts (clients, groups, chains, groupReferences), masks.ts, routing-rules.ts,
│                            certificate-rules.ts, global-rules.ts (stage 4), secrets.ts (the secret rule and the review diff's mask), entry-yaml.ts
│                            (Other fields, View YAML, parseEntryYaml), validate.ts (the generated ajv validators), field-shape.ts, wireguard.ts (peer addresses),
│                            presets.ts, dns-presets.ts, custom-items.ts (locates the custom text's items: the mock hub cuts with it and the entries pages preview Adopt; the hub stays the authority)
├── i18n/                    index (createI18n, setLocale, loadAreas, t), registry (locales, detection), locales/<code>/<area>.json
├── lib/                     app-mode, endpoint, hub-api, hub-apply (apply responses), apply-outcome (their wording), schema-walk
│                            (JSON Schema walker for the editor and forms), session-expiry, api-error,
│                            connection-test, runtime-config (/config.json), vault (WebCrypto), migrations,
│                            paths (the one resolver for entry paths: rule checks and resolved-path displays),
│                            focus-return (focus back to a control that disabled itself while its dialog was open)
├── mock/                    Mock controller (data.ts simulation + server.ts routes/MockWebSocket)
├── router/                  15 routes: / (dashboard), /connections, /proxies, /rules, /logs, /settings, /listeners, /exits, /routing, /certificates, /global and /config (hub), /login (hub), /welcome, /unlock (direct)
├── stores/                  Pinia: auth, server, session, settings
├── types/api.ts             Controller types, field names exactly as shoes serializes them
├── utils/                   format.ts (bytes, rates, durations, formatSince), logs.ts (linkify, levels),
│                            rates.ts (frame deltas), connections.ts (labels, route parts),
│                            flow.ts + flowLayout.ts (route flow), trafficStats.ts,
│                            proxyLoad.ts, delay.ts, rules.ts (spec 19)
└── views/                   DashboardView, ConnectionsView, ProxiesView, RulesView, LogsView, ConfigView, ListenersView, ExitsView, RoutingView, CertificatesView, GlobalView, SettingsView, LoginView, WelcomeView, UnlockView
```

Views are thin composition surfaces that wire composables to feature components. All state lives in composables and stores. Tests sit next to the code in `__tests__/` folders.

## Key patterns

- **Props down, events up:** typed contracts via `defineProps<T>()`. No Options API.
- **Mock-first:** a new controller route gets a mock in `mock/server.ts` before real integration.
  - The mock mirrors the controller's routes, status codes and `{ message }` error bodies: 404 for unknown paths and wrong methods alike, 501 for Mihomo-only controls.
  - Streams send their first frame immediately, as shoes does.
  - `mock/__tests__/server.spec.ts` pins that contract.
  - `mock/data.ts` simulates one instance that mutates on a shared 1 s `tick()`, so snapshots and streams agree.
  - Views never import from `src/mock/`; the mock/real branch lives only in `useApi` and `useStream`.
- **Streams via `useStream`:** controller streams (`/traffic`, `/memory`, `/connections`, `/logs`) are declared as a `StreamDef { key, path, initial, reduce }` in `composables/streams.ts` and consumed through exported hooks (`useTraffic()` etc.).
  - There is one channel per `key`, refcounted via `onScopeDispose`: the socket opens with the first consumer, closes with the last, and reconnects with backoff (1/2/5/10/30 s).
  - When the active server changes, the channel drops its state and reconnects to the new server.
  - The secret goes in `?token=`, because browsers can't set WebSocket headers. In hub mode there is no token; the hub adds the Bearer header itself.
  - A refused upgrade (wrong secret) looks like a plain close. In direct mode, after 3 closes without an open, the channel probes `GET /version` and stops with an `error` on 401/403 until the server entry changes.
  - `useStreamHealth()` sums every active channel into one state for the sidebar badge (Live, Reconnecting, Offline after 30 s, Error).
  - Tests swap the socket with `setSocketFactory()`; see `composables/__tests__/useStream.spec.ts`.
- **Hub auth calls use plain `fetch`, never `useApi`.** `stores/session.ts` and `lib/hub-api.ts` do this, because `useApi`'s 401 handling would loop.
- **Theme-aware:** all colors come from CSS variables, and the two themes switch via the `data-theme` attribute on `<html>`.
  - Never hardcode hex or rgb in components.
  - The accent is chartreuse (`--accent`: dark `#b8f34a`, light `#48740e`).
  - Background textures use `rgba(var(--texture-rgb), …)`.
- **Scoped CSS:** every component uses `<style scoped>` with class selectors (not element selectors). Page-header classes (`.page-header`, `.page-title`, `.page-subtitle`, `.error-banner`) are global in `assets/main.css`; use them, don't redefine them.
- **DataCard wrapper:** every content section uses `DataCard`, not raw card markup. Its title is an `<h2>` under the page's `<h1>`.
- **Shared buttons:** use `.ui-btn` with its modifiers from `main.css` (`--tinted`, `--solid`, `--danger`, `--destructive`, `--ghost`, `--small`); don't define a local button look. A container that sits on a surface sets `--btn-bg` so its buttons stay one tonal step up.
- **Fonts:** `var(--font-mono)` (IBM Plex Mono) for numbers, addresses and listener labels; `var(--font-display)` (Outfit, with Onest for Cyrillic) for UI text.
- **Byte units from settings:** use `formatBytes(n, settings.byteUnits)` / `formatRate(...)`, never a hardcoded base.
- **Refcounted singletons:** composables that own shared resources (sockets, intervals) refcount their consumers via `onScopeDispose`. See `useStream` and `useNow`.
- **Time-derived UI uses `useNow`:** pass `useNow().value` to formatters such as `formatSince(start, now, settings.dateFormat)`.
- **Responsive by default:**
  - Verify every view at 375, 768 and ≥1280 px, with touch targets ≥ 44 px on touch screens: `@media (max-width: 768px), (pointer: coarse)`. Give compact links (chips, titles, names) the global `.touch-target` class from `main.css` instead of resizing them.
  - The root font size is a percentage, so the user's browser text-size setting applies; size everything in rem.
  - Auto-fit grids use `minmax(min(N, 100%), 1fr)` so nothing scrolls horizontally.
  - Fixed and edge elements honor `env(safe-area-inset-*)`.
  - Breakpoints are 1024 / 900 / 768 / 600 / 540 / 480: pick the nearest, don't invent new ones.
- **Accessibility floor:**
  - Decorative SVGs get `aria-hidden="true"`.
  - State shown by color is always paired with text or a shape.
  - Charts get `role="img"` and an `aria-label` that states the current values.
  - Form labels are tied to their inputs (`for`/`id`), and icon-only buttons get an `aria-label`.

## Translations (spec 08)

The panel ships in English and Russian through vue-i18n 11 (Composition API, `legacy: false`). Every string a person reads or hears goes through `t()`.

- **Files:** `src/i18n/locales/<locale>/<area>.json`, one file per area (`common`, `nav`, `units`, `auth`, `dashboard`, `connections`, `proxies`, `rules`, `logs`, `settings`, `config`, `errors`, `forms`, `listeners`, `exits`, `routing`, `certificates`, `global`). Each holds a single top-level key named after the file (`{ "logs": { … } }`). `locales/en/index.ts` is the type schema for every key (`MessageSchema`). English's static areas are imported there and ship in the main bundle; other locales load lazily, one chunk per area. The lazy areas (`forms`, `listeners`, `exits`, `routing`, `certificates`, `global`: `LazyAreas` in `locales/en/index.ts`, type-only imports) load in English and the current locale only with the routes that use them: the router wraps their views in `withAreas(names, view)`, which awaits `loadAreas` beside the view's chunk, and `setLocale` loads the areas already loaded for the new locale. Keep a key that anything outside those routes reads (sidebar, dashboard, Config) in a static area; `npm run check:bundle` fails if a lazy area reaches the main bundle. A new area needs a file in every locale folder and a line in `locales/en/index.ts`: an import for a static one, a `LazyAreas` line (plus the routes that load it) for a lazy one.
- **Keys** are camelCase paths by surface and meaning (`logs.toolbar.pause`, `settings.appearance.theme.label`), not English phrases. Shared words go in `common`. Messages that come from shoes or the hub (`{ message }` bodies) are shown verbatim, not translated.
- **In components:** `const { t } = useI18n()`, then `t('area.key', { name })` in templates and scripts. Attributes too: `:title`, `:aria-label`, `:placeholder`, `:alt`, and props that are copy (`DataCard :title`, `SettingsField :label`). Outside components (stores, `lib/`, utils), `import { t } from '../i18n'`; it's reactive to the locale when called inside a computed or render.
- **Plurals:** `"1 rule | {n} rules"` in English; Russian has three forms, `"{n} правило | {n} правила | {n} правил"` (one | few | many). Call `t(key, { n }, n)`.
- **Markup inside a sentence** (code, links, emphasis): `<i18n-t keypath="…" scope="global">` with a named slot per placeholder. Never `v-html`. Don't name a placeholder `{default}`; it collides with the default slot.
- **Message syntax:** `{`, `}`, `@`, `$` and `|` are special. Write a literal one as `{'@'}`, `{'|'}` and so on.
- **Not translated:** product and protocol names (shoes, shoes-admin, UDP, TCP), shoes' own terms when they're values (level names such as `info`, group types such as `Selector`, `REJECT`, `DIRECT`), and anything in `<code>`: commands, env vars, config keys.
- **Numbers, sizes and times** go through `utils/format.ts` (`formatBytes`, `formatRate`, `formatMs`, `formatDuration`, `formatNumber`, `formatDateTime`). They use `Intl` for the active locale and the `units` messages for unit labels; never `toFixed` or `toLocaleString()` for something a person reads.
- **Russian copy** is written in Russian, not word-for-word: the same tone (plain, short, instrument-like), «ёлочки» quotes, an em dash with spaces, `ё` where it belongs. It runs 20–40% longer, so check layouts at 375 px.
- **Russian glossary** (use these everywhere): listener «вход», group «группа», exit «выход», rule «правило», connection «соединение», proxy «прокси», selector «селектор», URL test «URL-тест», load balance «балансировка», latency «задержка», latency test «проверка задержки», chain «цепочка», route «маршрут», destination «назначение», source «источник», controller «контроллер», config reload «перезагрузка конфигурации», generation «поколение конфигурации», server «сервер», secret «секрет», passphrase «парольная фраза», sign in «войти», sign out «выйти», dashboard «Обзор», logs «Журнал», settings «Настройки». From the forms (stages 3–5): member «участник», hop «шаг», rule group «группа правил», rule-set group «группа наборов правил», rule-set file «файл набора правил», DNS group «группа DNS», fake IP «fake IP» (its addresses are «подставные»), bootstrap resolver «начальный резолвер», native encryption «встроенное шифрование», certificate source «источник сертификатов», PEM «PEM», limits «лимиты», selection cache «кэш выбора», name (of an entry) «имя», host:port «хост:порт». Progress messages are nouns («Загрузка…», «Проверка…», «Создание…»), not «мы» forms.
- **Checks:** `npm run lint` fails on raw text in templates (`code` contents, punctuation and numbers excepted), a missing key, or a key missing in another locale. `src/i18n/__tests__/i18n.spec.ts` checks every locale has the same files, keys and placeholders. Tests run in English (`src/test-setup.ts`, which loads every area, lazy ones included); switch with `await setLocale('ru')`.

## Adding a view

1. Add a lazy-loaded route to `src/router/index.ts` (`props: true` if it takes params). The global guard already requires sign-in (hub) or an unlocked vault (direct) for every route. `meta: { blank: true }` is only for shell-less auth pages such as `/login`.
2. Add a nav item to `navItems` in `SidebarNav.vue`, with an inline SVG icon and the route names it should `match`. A hub page that configures shoes takes `group: 'configure'`: the desk sidebar lists it under the Configure heading, and on phones (≤ 768 px) the group folds into one top-bar item that opens a menu of its pages. The bar holds the mark plus seven 44 px items at 360 px (five views, Configure, More), so a new top-level item needs a fold too, never a wider bar. Settings, the theme and sign-out sit in the More menu there (`more: true`).
3. Create the view in `src/views/`. Keep it thin and delegate to feature components in `src/components/<feature>/`.
4. Add TypeScript interfaces to `src/types/api.ts`, matching shoes' field names and casing.
5. Add mock data to `src/mock/data.ts` and the route to `src/mock/server.ts`.
6. Add a fetch method to `src/composables/useApi.ts`, or a `StreamDef` and hook to `src/composables/streams.ts`.

## Adding a controller endpoint

1. Add the interface to `types/api.ts`. Check the shape against upstream shoes' `src/clash_api/` and `src/control/`, and against `.claude/skills/shoes-panel/references/clash-api.md`. Capture a real response when you can.
2. Add mock data to `mock/data.ts`, driven by `tick()` if it changes over time.
3. Add the route and its status codes to `mock/server.ts` (`mockFetch` for REST, `MockWebSocket` for streams).
4. For REST, add a fetch method to `composables/useApi.ts`. For a stream, add a `StreamDef` and an exported hook to `composables/streams.ts`.

In hub mode the request goes through the sidecar's proxy unchanged, so a new controller route usually needs no sidecar change. One exception: the proxy forwards only an allowlist of request headers.

## Reactivity conventions

- `shallowRef()` for primitives
- `ref()` for objects and arrays that are replaced wholesale (API responses)
- `computed()` for all derived state
- `watch()` only for side effects

## Naming

- Component files: PascalCase (`TrafficCard.vue`)
- Composables: a `use` prefix (`useApi.ts`)
