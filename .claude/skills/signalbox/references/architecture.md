# Architecture Reference

## Technology Stack

| Layer | Technology |
|---|---|
| Framework | Vue 3.5+ with Composition API |
| Language | TypeScript (strict) |
| Bundler | Vite 8 |
| Router | Vue Router 5 |
| State | Pinia 4 (setup stores) |
| Tests | Vitest 5 + jsdom, `@vue/test-utils` |
| Styling | Scoped CSS + CSS custom properties |
| Fonts | IBM Plex Mono (data), Outfit with Onest for Cyrillic (display), bundled via Fontsource |
| i18n | vue-i18n 11, `src/i18n/` (English typed schema; English's static areas in the main bundle, other locales lazy, and the `forms`/`listeners`/`exits` areas loaded with their routes); conventions in `frontend/AGENTS.md` → Translations |

No UI component library and no chart library — everything is custom, including
the SVG traffic chart.

## Directory Map

```
frontend/src/
│
├── main.ts                          Loads /config.json, creates app + Pinia, wires data-theme, mounts router
├── App.vue                          Root shell: SidebarNav, HubHealth (hub) + RouterView with <Transition name="fade">
├── vite-env.d.ts                    __APP_VERSION__, __GIT_SHA__, __BUILD_DATE__ globals
│
├── assets/
│   └── main.css                     Theme tokens, resets, body texture, keyframes, page chrome
│
├── router/
│   └── index.ts                     14 lazy routes, two redirects + global guard (hub: session; direct: vault)
│
├── types/
│   └── api.ts                       Controller types (shoes field names verbatim) + isGroup()
│
├── composables/
│   ├── useApi.ts                    REST client; ApiRequestError; mock/real branch
│   ├── useStream.ts                 StreamDef, refcounted channels, backoff, server retarget
│   ├── streams.ts                   trafficDef/memoryDef/connectionsDef/logsDef + hooks
│   ├── useConnectionUsers.ts        Whose each connection is: the hub's users, read again for someone new
│   ├── useConnectionRates.ts        Frame deltas → Map<id, { upRate, downRate }>
│   ├── useConnectionFilter.ts       URL-backed filter/sort/facets (?q=&inbound=&exit=&group=&rule=&net=&sort=&dir=)
│   ├── useMediaQuery.ts             Reactive matchMedia (table vs cards, flow vs list)
│   ├── useInbounds.ts               Listener names from /rules: reload on stream open / new generation, clear on server switch
│   ├── useExitNames.ts              What the names in `chains` mean, loaded the same way: Relay nodes (a group's chain members), `shown` and `nameOf`
│   ├── useLatestGeneration.ts       Newest shoesGeneration seen this stream session (never drops back)
│   ├── useLogTail.ts                useLogs(level) for a changing level: a fresh subscription per level, the old one released
│   ├── useRecentLogs.ts             Hub: GET logs/recent before the live lines, without repeats; polled while the stream is away
│   ├── useProxies.ts                /proxies: 5 s polling while visible, optimistic select(), test()/testGroup()/testAll() via the 8-slot limiter
│   ├── useHubEntries.ts             Hub /entries + /generate client: load, check, add/replace/remove/move, adopt, toYaml, generate, share, clients/prepareClient/renameClient
│   ├── useEntryDraft.ts             load/save/clear an unsaved entry form (localStorage, best effort), keys `<page>:new` / `<page>:<id>`
│   ├── useEntriesPage.ts            An entries page (Listeners, Exits, Routing, Certificates, Global): form, drafts, focus return (also after every review); review/apply/row actions/Adopt in useEntriesReview.ts
│   ├── useReviewDialog.ts           State of one ReviewDialog: open, phase (checking, reloading, done), outcome, error; submit()
│   ├── config-context.ts            The Config view's own useHubConfig(), provided to its panels
│   ├── useNow.ts                    Refcounted reactive clock
│   └── useTheme.ts                  Deprecated shim over useSettingsStore
│
├── stores/
│   ├── auth.ts                      Mode (none | passphrase), unlock/lock, idle auto-lock
│   ├── server.ts                    Server registry, active server, resolved URL/secret
│   ├── session.ts                   Hub mode: signed-in username, refresh/login/logout (plain fetch)
│   └── settings.ts                  theme, dateFormat, byteUnits, idleTimeoutMinutes
│
├── lib/
│   ├── app-mode.ts                  getAppMode() 'hub' | 'direct', appBasePath(), hubApiBase()
│   ├── endpoint.ts                  resolveEndpoint(): base URL + token for REST and streams
│   ├── hub-api.ts                   fetchHubStatus() → /api/v1/status, noted in hub-health.ts
│   ├── hub-health.ts                hubUnreachable, shoesTrouble, shoesError, lastStop + dismissStop, fileDrifted, certificateTrouble: the lines above every page
│   ├── certificates.ts              GET certificates: until when each is valid (the Certificates page, the form's picker)
│   ├── hub-apply.ts                 Apply responses (applied/unchanged/unconfirmed/409/412/422/423) → ApplyResponse
│   ├── apply-outcome.ts             An apply's wording ("Applied revision N. shoes confirmed it."), for ReviewDialog and EntryApplyStatus
│   │                                (a new listener's line is the Listeners page's own, spec 35)
│   ├── focus-return.ts              Records a control that disables itself while it works, and puts focus back after its dialog
│   ├── paths.ts                     The one resolver for entry paths (resolvePath, samePath, resolvedPath)
│   ├── schema-walk.ts               JSON Schema walker: deref, expand (allOf/oneOf/if), propertiesOf, sortKeys
│   ├── schema-completion.ts         The YAML editor's completion, from the schema (no CodeMirror here)
│   ├── schema-markdown.ts, schema-parsers.ts   Small stand-ins for two modules of codemirror-json-schema (vite.config.ts swaps them in)
│   ├── config-draft.ts              The editor's unsent text, kept per live revision
│   ├── config-names.ts              Names a config defines, for the editor's completion
│   ├── session-expiry.ts            confirmSignedOut() after a 401 or dropped socket (hub); concurrent calls share one check
│   ├── safe-redirect.ts             safeRedirect(): the sign-in `redirect` query, only when it's a path in this app
│   ├── api-error.ts                 ApiRequestError, isUnreachableError() (network error, 502/503/504)
│   ├── connection-test.ts           testControllerConnection(): "Test connection" diagnostics
│   ├── runtime-config.ts            Fetches /config.json (prod only); env fallbacks
│   ├── vault.ts                     localStorage vault, PBKDF2 + AES-GCM sealing, canary
│   └── migrations.ts                Legacy localStorage key migration
│
├── forms/                           Protocol forms' logic (spec 27); no Vue
│   ├── registry/                    The overlay on the schema: SERVER_PROTOCOLS and CLIENT_PROTOCOLS (client/),
│   │                                LISTENER/CLIENT/TLS/REALITY/QUIC fields, widgets, labels (forms.field.*,
│   │                                forms.help.*), wrap rules (wrappers, clientWrappers), noUdp; stage 4's routing.ts
│   │                                (rule groups, rules, CONDITION_TYPES, RULE_SOURCE_FORMATS, DNS groups and servers,
│   │                                DNS_PROTOCOLS, fake IP), certificates.ts (sources by type, ACME challenge, PEM) and
│   │                                global.ts (GLOBAL_LIMIT_FIELDS with unit and range, the cache), nested.ts (the
│   │                                `fields` of nested groups: tcp_settings, h2mux, XHTTP limits and pool, resource
│   │                                and encryption limits, Trojan's Shadowsocks layer, users, AmneziaWG and Phobos); coverage test (walks
│   │                                every def from $defs/entry; COVERAGE_EXCEPTIONS lists what stays YAML)
│   ├── rules.ts                     fieldRules(), effectiveTransport(), FieldProblem, problemId
│   ├── exit-rules.ts                Client, client group and chain checks (clientRules, clientGroupRules, chainRules),
│   │                                groupReferences (what uses a group, from every source)
│   ├── amnezia.ts                   An `amnezia` or `phobos` block: what shoes refuses, warnings, plain or which version
│   ├── guard.ts                     splitGuard/withGuard: the rules ahead of a listener's routing (addresses clients can't reach; an imported tunnel's own DNS)
│   ├── wireguard.ts                 nextPeerAddress, freeTunnel
│   ├── wireguard-conf.ts            importServer/importClient: a WireGuard or AmneziaWG `.conf` as a listener with its clients, or an exit's server
│   ├── wireguard-clients.ts         clientsNeedingConfigs (how many clients a listener's change leaves with a dead config), isWireguardListener, withoutClient, peerKeys
│   ├── masks.ts                     readMasks/writeMasks: a rule's Match as conditions (all/any/not hold conditions) or Match as YAML; no-op saves byte-equal
│   ├── secrets.ts                   isSecret (the one secret rule: registry secret widgets and generators, PEM data, inline keys),
│   │                                maskSecrets (the review diff's "[hidden N]" mask, both sides); loaded lazily by ReviewDialog
│   ├── routing-rules.ts             ruleGroupRules, ruleSourceRules, dnsGroupRules (+ warnings), parseDnsUrl
│   ├── certificate-rules.ts         certSourceRules, acmeRules (cross-entry), pemRules, identityRules
│   ├── global-rules.ts              globalLimitsRules, cacheFileRules
│   ├── entry-yaml.ts                splitKnown, mergeOther, parseEntryYaml + plainScalar (scalars as shoes reads them), entryToYaml
│   ├── entry-kinds.ts               EntryKind (the nine form kinds) and ENTRY_DEFS (kind → $defs name); no ajv, safe anywhere
│   ├── validate.ts                  validateEntry() with the generated ajv validator: lazy code only, check:bundle guards the entry chunk
│   └── field-shape.ts               shapeOf() (schema → control), withKey/renameKey/sourceKey/knownKeys
│
├── mock/
│   ├── data.ts                      Simulated shoes instance, mutated by tick()
│   ├── doors.ts                     The mock hub's users as ways into its shared listeners, for data.ts and server.ts
│   └── server.ts                    mockFetch (REST routes) + MockWebSocket (streams)
│
├── utils/
│   ├── format.ts                    formatBytes, formatRate, formatDuration, formatSince
│   ├── logs.ts                      parseLogFrame, LOG_LEVELS + belowProcessLevel, matchesLog, formatLogTime, linkify (IP/host → /connections?q=), recentEntries + findRecent (the hub's earlier lines)
│   ├── rates.ts                     deriveRates/sumRates: per-connection rates from snapshots
│   ├── connection-users.ts          userFinder: a connection's user by seat (id, path position) or tunnel address
│   ├── ip.ts                        parseIp, parseCidr, contains
│   ├── connections.ts               destination/source labels, route parts, rule label, search text
│   ├── flow.ts                      buildFlow (paths, nodes, idle, REJECT), rankNodes, topDestinations
│   ├── flowLayout.ts                layoutFlow: deterministic columns, band slots, Bézier links
│   ├── trafficStats.ts              peak / average / now over the traffic window
│   ├── proxyLoad.ts                 live load per proxy, per group member, per rule (from /connections)
│   ├── delay.ts                     delayState(): manual result or last sample → ok/timeout/failed/unprobed
│   ├── shown-routes.ts              shownRoutes(): a connection's `chains` as the pages show them
│   ├── server-names.ts              the address of a server shoes calls `client-<entry>-<n>` (lazy)
│   ├── direct-routes.ts             a listener's default route (`client-<entry>-<n>`) read as DIRECT, and exitLabel(): DIRECT → This server
│   ├── rule-criteria.ts             criteriaLabel(): shoes' rule expression in words
│   ├── rule-origin.ts               the rule group a running rule comes from: the config's rules written out as shoes does, then compared
│   └── rules.ts                     liveListeners(): each listener's rules once, its targets' own apart; target kind and label
│
├── components/
│   ├── common/
│   │   ├── DataCard.vue             Card wrapper (title + header-actions slot + body)
│   │   ├── BrandMark.vue            Logo SVG (a semaphore signal over a set of points)
│   │   ├── ConnectionTest.vue       "Test connection" button + result (ServerForm, ServerSetup)
│   │   └── VirtualList.vue          Fixed-height windowed list, on past 200 items
│   ├── connections/
│   │   ├── ConnectionsToolbar.vue   Search (150 ms debounce), facets, network, pause, close all
│   │   ├── ConnectionsTable.vue     Desktop grid table, sortable headers, virtualized
│   │   ├── ConnectionCards.vue      ≤600 px: one card per connection, virtualized
│   │   ├── ConnectionDrawer.vue     Details, setup-note timeline, raw JSON, close
│   │   └── RouteBreadcrumbs.vue     rule → group… → exit (shared with the route flow)
│   ├── exits/                       (spec 37) exit-rows.ts joins the config's client groups with the controller's; ExitList, ExitRow, ExitMember, DelayBadge, DelaySparkline, AddExitDialog, ExitWarning, exit-info
│   ├── routing/                     (spec 37) listener-routes.ts joins the config's listeners with the rules that run; ListenerRoutes, ListenerRouteRow, RuleLines, RuleTargetChip (an exit linked to /exits#proxy-<name>, a path, This server or Blocked); RoutingList, RoutingRow, AddRoutingDialog, routing-info
│   ├── logs/
│   │   ├── LogsToolbar.vue          level segments, search, Pause / Wrap / Clear
│   │   ├── LogLevelLine.vue         What shoes writes, and the button that changes it (hub, feature `log-level`)
│   │   ├── LogList.vue              follow-tail over VirtualList (28 px rows); wrapped rows in normal flow; Jump to latest (N new)
│   │   └── LogRow.vue               time, level as text + colour, message with linked addresses
│   ├── dashboard/
│   │   ├── TrafficCard.vue          Live rates, session totals, chart, Live/Reconnecting
│   │   ├── TrafficChart.vue         Dependency-free SVG area/line chart
│   │   ├── InstanceCard.vue         Version, controller, RSS, connections, log level, TUN
│   │   ├── RouteFlowCard.vue        Route flow card: metric toggle, SVG vs list
│   │   ├── RouteFlow.vue            SVG flow: listeners → groups → exits, deep links
│   │   ├── RouteFlowList.vue        ≤1024 px or touch: three ranked lists with bars
│   │   ├── TopDestinationsCard.vue  Top 8 hosts by bytes/s with their exit
│   │   └── flowLinks.ts             flowLink(node) → /connections filter
│   ├── forms/                       Lazy only. EntryForm (v-model entry, problems, submit(), fresh) and its parts:
│   │                                FieldGroup, MoreOptions (the "More options" disclosure), SchemaField, SubgroupField (a field's nested group, a presence
│   │                                switch or a list of cards), FieldShell, ProtocolSection (TLS → targets → inner),
│   │                                TargetsSection/TargetCard, AddressField, GenerateButton, PublicKey,
│   │                                CertificateField, OtherFields, ViewYaml, context.ts (problems, touched)
│   ├── auth/                        ModeChooser, PassphraseSetup, ServerSetup, UnlockForm
│   ├── settings/                    SettingsServers/Auth/Account/Appearance/Latency/Tokens/Mcp/About, ServerForm,
│   │                                SettingsField, ConfirmDestructive
│   └── sidebar/
│       └── SidebarNav.vue           BrandMark, nav items, theme cycle, lock button,
│                                    stream health badge (useStreamHealth); on phones
│                                    (≤ 768 px) Activity and More menus in the top bar;
│       └── NavIcon.vue              the nav's 18 px line icons, by name
│
└── views/
    ├── DashboardView.vue            TrafficCard + RouteFlowCard + InstanceCard + TopDestinationsCard
    ├── ConnectionsView.vue          Live connection table
    ├── RoutingView.vue              Routing (spec 37): where each listener's traffic goes, then rule, rule-set and DNS groups (hub)
    ├── LogsView.vue                 Live log tail: ?level=&q=, pause, clear, quiet-stream and process-level hints; opens with the hub's earlier lines
    ├── ConfigView.vue               Hub config (spec 26): running config, custom YAML editor, history
    ├── ListenersView.vue            Hub Listeners page (spec 27): list, form, review, Adopt, drafts
    ├── ExitsView.vue                Exits (spec 37): every way out, live and from the config; live only in direct mode; #proxy-<name> anchors
    ├── RoutingView.vue              Hub Routing page (spec 27, stage 4): rule groups, DNS groups, used by, Reload shoes
    ├── CertificatesView.vue         Hub Certificates page (spec 27, stage 4): certificate sources, PEMs, used by, Reload shoes
    ├── GlobalView.vue               Hub Global page (spec 27, stage 4): the limits form and the selection cache switch
    ├── SettingsView.vue             Settings sections
    ├── LoginView.vue                Hub sign-in
    ├── WelcomeView.vue              First run: mode → (passphrase) → server
    └── UnlockView.vue               Passphrase unlock
```

Tests sit in `__tests__/` next to the code (`lib/`, `stores/`, `router/`,
`mock/`, `utils/`, `composables/`, `components/settings/`, `components/forms/`, `forms/`).

## Data Flow

### Where the controller URL and secret come from

```
stores/server.ts  (registry in the vault, localStorage key panel.vault.v1)
   getResolvedUrl(serverId?)    → controller root, e.g. http://127.0.0.1:9090
   getResolvedToken(serverId?)  → controller secret (decrypted if passphrase mode;
                                   throws AuthLockedError while locked)
```

Omitting `serverId` means the active server.

### REST

```
useApi(serverId?)
   │
   ├─ VITE_MOCK=true  → mockFetch(path, init)   (mock/server.ts)
   │
   └─ VITE_MOCK=false → fetch(`${url}${path}`, { Authorization: Bearer <secret> })
   │
   ▼
 !res.ok → throw ApiRequestError(body.message || `HTTP ${status}`, status)
```

Paths are the controller's own (`/version`, `/proxies`, `/connections`, …) —
the server URL is the controller root, there's no `/api/v1` prefix.

In **hub mode** `lib/endpoint.ts` → `resolveEndpoint()` returns
`<base href>api/v1/hosts/local/controller` on the hub's own origin and no token.
The sidecar adds the Bearer secret, so controller paths stay the same and
streams carry no `?token=`.

### Streams

```
useTraffic() / useMemory() / useConnections() / useLogs(level)
   │  (composables/streams.ts — each wraps a StreamDef)
   ▼
useStream(def)
   │  channels: Map<key, Channel>   one socket + one shallowRef state per key
   │
   ├─ VITE_MOCK=true  → new MockWebSocket(`mock://${path}`)
   └─ VITE_MOCK=false → new WebSocket(`ws(s)://host${path}?token=<secret>`)
   │
   ▼
 onmessage → state = def.reduce(state, JSON.parse(data))
 onclose   → reconnect after 1s, 2s, 5s, 10s, then every 30s
 activeServerId changes → disconnect, state = def.initial(), reconnect
 last consumer's scope disposed → disconnect
```

A `generation` counter on each channel discards events from sockets that were
replaced (late `onclose` after a server switch, token resolved after unmount).

| Stream | Path | Frame | State |
|---|---|---|---|
| traffic | `/traffic` | `{ up, down, upTotal, downTotal }` (B/s + totals) | `{ latest, history[≤120] }`; first zero-rate frame dropped |
| memory | `/memory` | `{ inuse, oslimit }` | latest frame; `inuse: 0` ignored |
| connections | `/connections?interval=1000` | full `ConnectionsResponse` snapshot | latest frame |
| logs | `/logs?level=<level>&format=structured` | `{ time, level, message, fields }` (no backlog) | `LogEntry[≤1000]` via `parseLogFrame` |

### Mock controller

`mock/data.ts` simulates one upstream shoes 0.3.8 instance: four named
listeners (`reality`, `hy2`, `trojan`, `local-socks`), leaves plus `DIRECT`
and `REJECT`, a Selector (`proxy`), a URLTest (`auto`) and a LoadBalance
(`asia`) group, two Relay nodes (the selector's named two-hop member
`via-home`, the URL test's unnamed `chain-3-3`), per-inbound rules printed
as 0.3.7 does (`{"masks":…}`), and a connection table that churns.
`tick()` mutates everything once a second on a single shared clock (started
lazily by `ensureClock()`), so `/traffic` and `/connections` totals agree.
Chains resolve through the groups' current choices, innermost first; a Relay
adds its hops, never its own name.

`mock/server.ts` follows upstream `src/clash_api/router.rs`:

- `GET /`, `/version`, `/configs`, `/proxies`, `/proxies/{n}`, `/group`
  (array), `/group/{n}`, `/proxies|group/{n}/delay`, `/rules`,
  `/providers/{proxies,rules}`, `/connections`
- `PUT /proxies/{n}` `{name}` → 204, or 400 `Must be a Selector` /
  `member does not belong to selector`
- `DELETE /connections` and `/connections/{id}` → 204 (unknown ids too)
- Unknown path or wrong method → 404 `Not found`; Mihomo-only controls
  (`PATCH /configs`, restart, …) → 501
- `MockWebSocket` streams send the first frame immediately (traffic's first
  has no rate, memory's first is `inuse: 0`), honour `?interval=` and
  `?level=`, and send no log backlog

`mock/__tests__/server.spec.ts` pins these status codes and bodies.

`mockFetch` adds a 200 ms delay to every request so loading states are visible.

### Protocol forms (spec 27)

Pipeline, in the order data flows:

1. **Schema walker** (`lib/schema-walk.ts`): derefs and expands the generated JSON Schema (`allOf`, `oneOf`, `if`), lists a node's properties and sorts keys in schema order. The editor's completion shares it.
2. **Registry overlay** (`forms/registry/`): labels, layout (`main` vs `more`), widgets, wrap rules (`wrappers`: the parents a protocol may sit in; `protocolsFor(parent)`) and docs links per protocol, keyed by `type`, for every server type in the 0.3.7 schema, plus the target, handshake, peer and TUN field lists. Stage 4 adds `routing.ts` (`RULE_GROUP_FIELDS`, `RULE_FIELDS`, `CONDITION_TYPES` with each condition's value kind, `MATCH_YAML_PREDICATES`, `RULE_SOURCE_FIELDS`, `RULE_SOURCE_FORMATS` with which formats take `behavior`/`code`/`attributes`, `DNS_GROUP_FIELDS`, `DNS_SERVER_FIELDS`, `DNS_PROTOCOLS` with default ports, path and allowed routes, `FAKE_IP_FIELDS`), `certificates.ts` (`CERT_SOURCE_TYPES`, `CERT_SOURCE_FIELDS` by type, `ACME_CHALLENGE_FIELDS`/`_TYPES`, `ACME_DIRECTORIES`, `PEM_FIELDS`) and `global.ts` (`GLOBAL_LIMIT_FIELDS`, each with `unit` and the schema's `min`/`max`/`default`; `CACHE_FIELDS`, `CACHE_FILE_NAME`). The client half (`CLIENT_PROTOCOLS`, `clientProtocolsFor(parent)`, `clientWrappers`, `noUdp`) covers every client type and the client group entry (stage 3). A field whose value is a small mapping takes `fields` (`registry/nested.ts`), and FieldGroup renders it as a nested group (`SubgroupField`): a frame whose emptied group writes no key, a switch for `presence` keys that shoes turns on even empty (`h2mux`, Trojan's `shadowsocks`), or a card per item for `item` lists (`users`). The schema stays the field authority; `coverage.spec.ts` fails on a schema property the overlay neither places nor marks `more`, and on a label missing in either locale. Its "every kind" block walks every def reachable from `$defs/entry` (refs, unions, `if`/`then`, items, maps) and fails on any property no list, nested `fields` or owning component places, unless `COVERAGE_EXCEPTIONS` (in the test, each with its reason) names it; a stale exception or placement and an unreachable def fail too.
3. **Rules and validation** (`forms/rules.ts`, `forms/exit-rules.ts`, stage 4's `forms/routing-rules.ts`, `certificate-rules.ts` and `global-rules.ts`, `forms/validate.ts`): the cross-field checks of shoes 0.3.7, each cited and tested (exit-rules.ts: inline clients, groups, names against every source, cycles, unknown references and the chain hop rules; the stage 4 files: rule groups, rule-set files, DNS groups and fake IP, certificate sources, ACME and identities, limits and the cache, with `*Warnings` for what shoes only warns about), and ajv for types, enums and required. The ajv validators (one per `EntryKind` in `forms/entry-kinds.ts`: server, TUN and client group entries, and stage 4's rule group, DNS group, certificate source, PEM, `global_settings` and `cache_file_path` entries; `ENTRY_DEFS` maps each kind to its `$defs` name) are generated ahead of time (`npm run gen:validator`, `entry-validator.generated.js`) because the hub's CSP forbids ajv's runtime `new Function`; it's lazy, and `npm run check:bundle` guards the entry chunk and fails on any eval in the build.
4. **`EntryForm`** (`components/forms/`): renders one server, TUN, client group, rule group, rule-set group, DNS group, certificate source or PEM entry (`kind`; a certificate source is **CertificateSourceForm** (Files or ACME, with **AcmeTerms**), a PEM **PemForm**; a TLS target's or `quic_settings`' identity is **IdentityChoice**; an exit's members are **MembersSection** cards, an inline client is a **ClientCard**; a rule group's rules are **RulesSection** cards, its rule-set files **RuleSourcesSection** cards; a DNS group's servers **DnsServersSection** cards and its fake IP **FakeIpSection**), keeps unknown keys in an "Other fields" YAML block (`forms/entry-yaml.ts`), exposes `submit()` (returns the problems; empty means go) and `fresh`. `ViewYaml` shows what will be written.
5. **`ListenersView`** (+ `components/listeners/`): lists `GET entries` rows from the panel, the YAML editor and `main.yaml`; adds from `forms/presets.ts`, an empty protocol form or a TUN device (behind `forms-server-all`); a preset's entry and an existing listener open in the short form (`EntryForm`'s `quick` and `v-model:full`, `QuickFields`, `forms/quick.ts`, spec 35); saves through the config review dialog; Adopt previews with `forms/custom-items.ts`; the form, drafts, review and row actions come from `useEntriesPage({ page: 'listeners', … })`. With the hub's `share-links` feature a server row has Share (spec 29): `ShareDialog` (lazy, with `ShareQr` and the `qrcode-generator` encoder in its own chunk) asks `POST entries/{id}/share` for the links the hub builds, and shows each as a QR code and a masked, copyable link; the panel never assembles a link. With `users`, a row that can be shared has Share with users (`ListenerUsersDialog`; in the More menu where the list is narrow), applied at once. Sharing a listener with users is `composables/useListenerSharing.ts`, which `UsersView` uses too (spec 35): its **Shared listeners** line opens `ListenerUsersDialog` without leaving the page, and a user's row has one **Send access** button, which opens `ShareDialog` with the person's listeners as `choices`.
6. **`ExitsView`** (+ `components/exits/`, spec 37): every way out once, This server first, in hub and direct mode. `exit-rows.ts` `exitRows(rows, proxies)` joins the config's `client_group` rows with the controller's groups: a group by name, its members by position (shoes keeps their order; where the counts differ, the members are the controller's). Either source may be null. `looseServers` are the servers written into a rule. `useProxies()` has the latency, `select`, `test`, `testGroup` and `testAll`; the load comes from `utils/proxyLoad.ts`. Adds a one-server exit (`oneServerExit`, client named `<group>-1`) or a group of existing exits; warns with `ExitWarning` before deleting or disabling a group in use (the review dialog's `notes` slot) and on renaming one (the form pane, beside the hub check's refusal, and the review dialog when the check passes), since shoes refuses all three while other entries name the group (and when a selector's saved pick would drop). `useEntriesPage({ page: 'exits', kinds: ['client_group'], enabled, … })`: `enabled` is false in direct mode and without `forms-exits`, and then nothing asks the hub. `EntryForm` and `AddExitDialog` are `lazyForm`s (`lib/lazy-form.ts`), fetched ahead once the page is idle; `check:bundle` (`LATE_FORMS`) fails if the route imports them.
7. **`RoutingView`** (+ `components/routing/`): starts with a line for each listener (`listener-routes.ts`), in direct mode too, where it is all there is; then lists every `rule_group`, `rule_source_group` (rule-set group, shoes 0.3.7) and `dns_group` row from all three sources in two sections (rule groups and rule-set groups share the first, one namespace in shoes), with the kind, `summary` and `usedBy(rows, kind, name)` from `routing-info.ts` (by shape: `rules`/`override_rules`, `{rule_source_group}` masks, `dns.servers`, DNS members, `bootstrap_url`); adds Rules (a `rule_group`), Rule-set files (a `rule_source_group`) or a DNS group (blank or a `DNS_PRESETS` preset); warns like the Exits page before deleting, disabling or renaming a group in use; a rule-set group row offers Reload shoes (`askReload`, `POST config/reload`, `ReviewDialog` `mode="reload"`); `useEntriesPage({ page: 'routing', kinds: ['rule_group', 'rule_source_group', 'dns_group'], … })`, drafts under `routing:`.
8. **`CertificatesView`** (+ `components/certificates/`): lists every `certificate_source` and `pem` row from all three sources in two sections, with the kind (Files, ACME, PEM), `summary(row, dirs)` (paths, domains and challenge, a relative PEM path with where it resolves, a PEM's text only as what it holds) and `usedBy(rows, kind, name)` from `certificate-info.ts` (by shape: `certificate_source` on server entries; a PEM name in `cert`, `key` or `client_ca_certs` anywhere); adds a Files source, an ACME source (Let's Encrypt, HTTP-01 on `0.0.0.0:80`, `state_dir` `<dirs.data>/acme/<name>`) or a PEM; an ACME row links to `/logs?q=certificate%20source%20<name>`; a PEM file row offers Reload shoes; with the hub's `certificate-status`, each row has a **CertificateValidity** (`validity.ts`: until when, the last failed renewal, names and issuer) and a third section, **DirectCertificates**, lists those a listener names by path or holds as text (spec 36), read again whenever the entries or the health line change; warns like the Routing page; `useEntriesPage({ page: 'certificates', kinds: ['certificate_source', 'pem'], … })`, drafts under `certificates:`.
9. **`GlobalView`** (+ `components/global/`): shoes' two singletons, one card each. Each shows the row from whichever source holds it (`renderOrder`; rows are `kind` `global_settings` (a `global_limits` entry too) or `cache_file`, unnamed, labelled by their noun and passed as `named: true`, so Adopt never renames one and opens no form after): a panel row opens the limits form or is the cache switch, a YAML editor row offers Adopt and the card offers no form of its own, a `main.yaml` row is read-only; with none anywhere the card offers Set limits. The page writes `global_settings`: an old `global_limits` entry opens under the current name, and a save, toggle or Adopt writes `global_settings` (`withCurrentKeys`). The limits are `EntryForm` `kind: 'global_settings'` (**LimitsForm**, a **LimitField** per key: counts, seconds, or a size in KiB or MiB written in bytes; an empty field writes no key; defaults as placeholders; summaries from `global-info.ts`). The cache is **CacheSwitch**: off is no entry (a delete), on adds `{cache_file_path: <dirs.data>/selections.json}`, a file of the operator's own is kept and changed under More options (`cacheFileRules`), and each change goes straight to the review dialog as a restart (the hub check's impact, or a restart when there's nothing to check, as for a delete); `useEntriesPage({ page: 'global', kinds: ['global_settings', 'cache_file'], … })`, drafts under `global:`.

**Hub routes** (all under `<base>api/v1/`, via `useHubEntries`; mutations send `If-Match: "<live revision id>"`):

| Route | Answers |
|---|---|
| `GET entries` | 200 `{ live, rows }` with an `ETag` |
| `POST entries/check` `{ entry, id?, enabled? }` | 200 `{ ok, problems, impact, certificates }` (`certificates`: those the change is about that are outside their dates, which shoes takes but nobody can connect with, so the review warns) (with `id`, `enabled: false` checks the row turned off: the Disable and Delete reviews' impact; otherwise the row is checked enabled) (`impact.kind` is `restart` when the selection cache's `cache_file_path` is added, changed or removed); no `If-Match`; 404 unknown id; 422 an entry no form edits (the controller entry: "The controller is defined in main.yaml") |
| `POST entries` · `PUT entries/{id}` · `DELETE entries/{id}` · `POST entries/{id}/move` · `POST entries/adopt` · `POST entries/{id}/to-yaml` | the apply responses of `PUT config`: 200 applied or unchanged, 202 unconfirmed, 409 rejected or failed-restored, 412 stale `If-Match` (checked first), 422 invalid (an entry no form edits, a position out of range, a duplicate name or an entry sent with `global_limits`, the old name of `global_settings`; a second `global_settings` (counting `global_limits`) or `cache_file_path` in any source ("… is already defined by …; shoes allows one"), a disabled row sent to `to-yaml`, an item Adopt can't take), 423 locked by drift; 404 unknown row id |
| `GET certificates` (spec 36; via `lib/certificates.ts`) | 200 `{ certificates }`: kind, state, dates, names, issuer, its own entry or the path, the listeners using it, the last failed renewal and next try; never a file's content |
| `GET`, `PUT settings/log-level` `{ level }` (spec 36; via `LogLevelLine`) | 200 `{ level, from, pending }`: what shoes writes now, who set it (`panel`, `environment` or `default`), and the chosen level while it waits for shoes' next start (a shoes of the operator's own that can't change it); 400 another level |
| `GET logs/recent` (spec 36; via `useRecentLogs`) | 200 `{ lines }`, oldest first: `{ at, kind, level, message }`, `at` in ms, `kind` `line` or `started` (shoes started here, no message), `level` null for what shoes wrote past its logger; 403 for a read token |
| `GET wireguard-clients` · `POST` `{ entry, name, public_key? }` · `PUT` `{ public_key, name }` (spec 32; no `If-Match`) | 200 every WireGuard listener's clients · 200 `{ entry, public_key }`, the entry with the new peer, nothing applied · 204 renamed; 422 the hub's reason, 404 no such client |
| `POST wireguard-clients/import` `{ clients: [{ public_key, name, private_key? }] }` (no `If-Match`) | 204, remembered for a listener about to be added; 422 the hub's reason |
| `GET users` · `POST` · `PUT users/{id}` `{ name, note?, enabled?, expires_at?, access?, quota? }` (`access`: panel row ids, or `null` or left out for every shared listener; `quota`: `{ bytes, reset? }`, or `null` or left out for none) · `DELETE users/{id}` · `POST users/{id}/rotate` (spec 31, via `useHubUsers`; no `If-Match`) | 200 `{ apply, listeners, users }` · 201 or 200 the user · 204 · 200 with new keys; 422 the hub's reason, 404 no such user. Applied a moment later: `apply.state` is `pending`, `done` or `failed` |
| `POST users/bulk` `{ users, change }` (`change`: `{ action: 'add_days', days }`, `{ action: 'add_quota', bytes }`, `{ action: 'restart_quota' }` or `{ action: 'delete' }`) | 200 `{ changed }`, how many it changed; 404 one of them is no user, and nothing is done |
| `GET usage?from&step&points[&user]` (spec 31, via `useHubUsage`): unix seconds, seconds a point (a multiple of 60; of 3600 for more than a week back), at most 400 points | 200 `{ counted, from, step, users: [{ id, name, total, points, listeners }] }`, with `{ upload, download }` in bytes and users who moved nothing left out; 422 the hub's reason, 404 no such user |
| `POST entries/{id}/users` `{ shared, ports?, clients?, reload_grace? }` | shares a listener with users or stops; `ports` `{ first, last }` for one that isn't WireGuard's, and for a WireGuard one, `clients` makes users of the clients with these public keys; the apply responses above |
| `POST generate/{kind}` | 200 the generated fields, always `no-store`; 422 bad arguments; 404 unknown kind; 502 shoes' output unparsable or timed out |
| `POST generate/acme-terms` `{ directory_url }` | 200 `{ terms_of_service: string \| null }` (`AcmeTerms`), `no-store`; 422 a URL that isn't https; 502 the directory couldn't be read |
| `GET config/drift` (via `useHubConfig().drift()`) | 200 `{ written, on_disk }` for the drift banner's diff (`DriftChanges`); 409 without drift |
| `POST config/reload` (via `useHubConfig().reload()`) | reloads shoes on the live file for files the hub doesn't write (rule sets, PEM paths): an `ApplyResult` carrying the live revision, no new revision; 428 without `If-Match`, 412 stale, 423 drift |

Entry kinds (shoes 0.3.7): `server`, `tun`, `client_group`, `rule_source_group`, `rule_group`, `dns_group`, `certificate_source`, `pem`, `global_settings` (a `global_limits` entry too), `cache_file`. Revision messages name them `listener <name>`, `TUN <name>`, `exit <name>`, `rule-set group <name>`, `rule group <name>`, `DNS group <name>`, `certificate <name>`, `PEM <name>`, and the singletons just `global settings` and `selection cache` (a save of one is "Change global settings"; Adopt of a `global_limits` adds ", renaming global_limits to global_settings"). `/status` also carries `dirs: { config, data }` (`HubStatus.dirs`), the absolute paths relative PEM and cache paths resolve against.

`lib/hub-apply.ts` turns the apply responses into `ApplyResponse`. A 412 keeps the form open with the operator's values and refreshes the list (`useHubEntries` queues its writes).

**Mock hub** (`mock/hub.ts`, `VITE_MOCK_HUB=true`): starts with `mock/demo.ts`' entries (empty under Vitest), and the mock controller's listeners, groups, servers and rules are made from what it applied (`mock/config.ts` `mockSetup`). It serves `/status` with `forms-listeners`, `forms-adopt`, `forms-server-all`, `forms-exits`, `forms-routing`, `forms-certificates` and `forms-global` and `dirs: { config: '/etc/shoes', data: '/var/lib/shoes-admin' }`, every route above (`config/reload` too) with the hub's status codes, name-clash and field checks and the apply failure modes (`# mock:` lines), and the generators (Reality, ML-DSA-65, Shadowsocks 2022, UUID, VLESS encryption, WireGuard, short id, Reality and WireGuard public keys; `acme-terms` answers a fixed Let's Encrypt terms URL for any https URL and a 502 for `https://unreachable.example`, and for `https://bad-terms.example` the hub's refusal of terms that aren't an https URL). `mock/certificates.ts` answers `/certificates` and `/status`' count: a word in a source's name or a listener's path (`soon`, `expired`, `not-yet`, `waiting`, `missing`, `unreadable`, `invalid`, `failing`) sets its state. `settings/log-level` changes what the mock controller's `/logs` and `/configs` go by. `logs/recent` has a start and a few minutes of lines; `# mock: shoes-restarted` and `# mock: shoes-killed` give `/status` a last stop (a panic; signal 9, three times). Adopt cuts the custom text with `forms/custom-items.ts`. Tests: `mock/__tests__/hub-entries.spec.ts`.

## Type System

All controller types live in `src/types/api.ts`. Field names and casing match
what shoes serializes; see `references/clash-api.md` for shapes and quirks.

| Interface | Route / stream | Used by |
|---|---|---|
| `Hello` | `GET /` | `useApi.fetchHello` |
| `VersionInfo` | `GET /version` | InstanceCard |
| `Configs` | `GET /configs` | InstanceCard (log level, TUN) |
| `LeafProxy`, `GroupProxy`, `Proxy`, `ProxiesResponse` | `GET /proxies`, `/group` | outbounds |
| `Rule`, `RulesResponse` | `GET /rules` | rules |
| `TrafficFrame` | `/traffic` | TrafficCard, TrafficChart |
| `MemoryFrame` | `/memory` | InstanceCard |
| `Connection`, `ConnectionMetadata`, `ConnectionsResponse` | `/connections` | Connections view, RouteFlowCard, TopDestinationsCard, InstanceCard, TrafficCard totals |
| `LogFrame`, `LogEntry` | `/logs` | Logs view; `seq` never repeats across channels or reconnects |
| `ApiError` | every error body | `ApiRequestError` |

Use `isGroup(p)` (`'all' in p`) to tell groups from leaves.

## Composable Contracts

### useApi(serverId?)

```typescript
{
  loading: ShallowRef<boolean>
  error: ShallowRef<string | null>
  testConnection(url, secret): Promise<{ ok: boolean; message: string }>
  fetchHello(): Promise<Hello>
  fetchVersion(): Promise<VersionInfo>
  fetchConfigs(): Promise<Configs>
  fetchProxies(): Promise<Record<string, Proxy>>
  fetchProxy(name: string): Promise<Proxy>
  fetchGroups(): Promise<Record<string, Proxy>>
  fetchRules(): Promise<Rule[]>
  fetchConnections(): Promise<ConnectionsResponse>
  closeConnection(id: string): Promise<void>
  closeAllConnections(): Promise<void>
  fetchMetrics(): Promise<string>
}
```

`fetchConfigs`, `fetchProxies`, `fetchGroups`, `fetchRules` and
`fetchConnections` are *tracked*: they set `loading`/`error` on that
`useApi()` instance. The others (version probe, single proxy, metrics,
deletes) skip tracking so they don't flicker the UI. Every method still
throws on failure. `AuthLockedError` from a tracked call redirects to
`/unlock`.

### useStream(def)

```typescript
interface StreamDef<F, S> {
  key: string                       // channel identity
  path: string                      // path + query
  initial: () => S
  reduce: (state: S, frame: F) => S // pure; return a new value
}

useStream(def): {
  state: ShallowRef<S>
  status: ShallowRef<'idle' | 'connecting' | 'open' | 'reconnecting' | 'error'>
  error: ShallowRef<string | null>  // why the channel stopped, when status is 'error'
  connected: ComputedRef<boolean>   // status === 'open'
}
```

Must be called inside a component setup or effect scope (it registers
`onScopeDispose`). When a channel goes from zero consumers to one, its state
is reset to `initial()`.

Backoff is 1/2/5/10/30 s and resets when a socket opens. A rejected upgrade
looks like a plain close, so in direct mode, after `AUTH_PROBE_AFTER` (3)
closes without an open, the channel probes `GET /version` with the header:
on 401/403 it goes to `error` with that message and stops until the server
entry changes. In hub mode, `confirmSignedOut()` plays that role.

`setSocketFactory(fn | null)` swaps how sockets are opened; tests use it to
inject a fake socket (`composables/__tests__/useStream.spec.ts`).

### useStreamHealth()

`{ health, error }`: one state for every active channel, for the sidebar
badge. `health` is `idle` (no streams), `connecting`, `live` (all open),
`reconnecting`, `offline` (a channel down for `OFFLINE_AFTER_MS`, 30 s) or
`error`. `summariseHealth(list, now)` is the pure core.

### useNow(intervalMs = 30_000)

Returns a shared `ShallowRef<number>` (ms epoch). The timer runs at the
smallest interval any consumer asked for and stops when the last consumer
unmounts.

### useSettingsStore()

`theme: 'auto' | 'dark' | 'light'`, `dateFormat: 'relative' | 'iso' | 'locale'`,
`byteUnits: 'binary' | 'decimal'`, `idleTimeoutMinutes`, `probeUrl` (latency tests; `setProbeUrl` rejects non-http(s)). Persisted to
`localStorage` key `panel.settings.v1`. `main.ts` applies the resolved theme
as `data-theme` on `<html>` and follows `prefers-color-scheme` in `auto`.

## Route Definitions

| Path | Name | Component | Meta |
|---|---|---|---|
| `/` | dashboard | DashboardView | — |
| `/connections` | connections | ConnectionsView | — (filters in the query) |
| `/proxies` | — | redirects to `/exits`, keeping the hash | — |
| `/rules` | — | redirects to `/routing` | — |
| `/logs` | logs | LogsView | — (`?level=&q=`) |
| `/config` | config | ConfigView | hub only, `feature: config-apply` |
| `/listeners` | listeners | ListenersView | hub only, `feature: forms-listeners`; lazy, carries ajv |
| `/exits` | exits | ExitsView | — (`#proxy-<name>` scrolls to a row, `?edit=<id>` opens a form); the forms load when one opens |
| `/routing` | routing | RoutingView | — (`?edit=<id>` opens a form); the groups need `forms-routing`, and the forms load when one opens |
| `/certificates` | certificates | CertificatesView | hub only, `feature: forms-certificates`; lazy, carries ajv and the `certificates` area |
| `/global` | global | GlobalView | hub only, `feature: forms-global`; lazy, carries ajv and the `global` area |
| `/settings` | settings | SettingsView | `requiresUnlock` |
| `/welcome` | welcome | WelcomeView | `blank` |
| `/unlock` | unlock | UnlockView | `blank` |

`meta.blank` routes render full-width without the sidebar. The guard sends
first-time users to `/welcome`, locked passphrase vaults to `/unlock`, and (in
real mode) users with no servers back to `/welcome`.

### Route-to-Nav Mapping

`SidebarNav.vue` highlights by route name:

```typescript
const allNavItems: readonly NavItem[] = [
  { to: { name: 'dashboard' }, label: 'nav.dashboard', icon: 'grid', match: ['dashboard'] },
  { to: { name: 'listeners' }, label: 'nav.listeners', icon: 'listeners', match: ['listeners'], feature: 'forms-listeners' },
  { to: { name: 'users' }, label: 'nav.users', icon: 'users', match: ['users'], feature: 'users' },
  { to: { name: 'connections' }, label: 'nav.connections', icon: 'connections', match: ['connections'], group: 'activity' },
  { to: { name: 'exits' }, label: 'nav.exits', icon: 'exits', match: ['exits'], group: 'activity' },
  // … routing, logs (group: 'activity')
  // … certificates, global, config (group: 'advanced', each with its feature)
  { to: { name: 'settings' }, label: 'nav.settings', icon: 'settings', match: ['settings'], more: true },
]
```

Add new top-level routes here. Detail routes go in their parent's `match`
list rather than getting their own nav item. `feature` hides an item unless
the hub's `/status` lists it (hub mode only).

In hub mode the list is ordered by job: Dashboard, Listeners and Users, then
two groups. On the desk a `group` is a headed run in the sidebar (a labelled
`role="group"`): `activity` (Connections, Exits, Routing, Logs) under a plain
heading, and `advanced` (Certificates, Global, Config) under a
heading that is a switch (`aria-expanded`). Advanced starts closed, opens when
one of its pages is open, and remembers being opened
(`shoes-panel:nav-advanced` in localStorage). Direct mode drops the groups and
shows one flat list.

On phones (`useMediaQuery('(max-width: 768px)')`) the hub's top bar shows the
mark and five named items: Dashboard, Listeners, Users, one Activity button
for that group, and a More button holding the `more` items, the Advanced
pages under their heading, the theme toggle, sign-out or lock and the stream
status. Without Listeners or Users (direct mode, or a hub that doesn't offer
them) the five views stay in the bar as icons. Each button is a disclosure
(`aria-expanded`, `aria-controls`) over a labelled panel; one is open at a
time, Escape returns focus to the button, and a tap outside, tabbing out or a
route change closes it. The button holding the current page is active and its
`aria-label` names the page (`nav.current`).

## Runtime configuration (Docker)

`docker-entrypoint.sh` renders `config.json.template` into
`/usr/share/nginx/html/config.json` from `PANEL_API_URL`, `PANEL_AUTH_MODE`
and `PANEL_BASE_PATH`, and substitutes `PANEL_PORT` into `nginx.conf`.
`lib/runtime-config.ts` fetches it once at boot (skipped in dev and mock
mode). `authMode` forces the auth mode; `apiUrl` is only used by the
`VITE_API_TOKEN` compat path in the router guard; `basePath` is read into the
config type but not consumed yet.
