# Component Patterns & Reuse Guide

## Component Hierarchy

Three tiers:

1. **Common** (`components/common/`) — reusable primitives with generic props
   and no controller knowledge.
2. **Feature** (`components/<feature>/`) — domain components grouped by area
   (dashboard, settings, auth, sidebar; later connections, outbounds, rules,
   logs).
3. **Views** (`views/`) — route-level composition surfaces that wire `useApi`,
   stream hooks and stores to feature components.

Feature components take plain data as props (`Connection[]`, `TrafficState`,
`VersionInfo | null`). Views own the `useApi()` / `useTraffic()` calls. The
exception is `useSettingsStore()`, which any component may read for
`byteUnits` / `dateFormat`.

## Common Components

### DataCard

The card wrapper. Use it for every content section — never write raw card
markup.

```vue
<DataCard title="Traffic">
  <template #header-actions>
    <!-- optional: live indicator, buttons, filters -->
  </template>
  <!-- body -->
</DataCard>
```

**Props:** `title?: string` — uppercase mono label in the header (the header
only renders when a title is set).

**Slots:** `default` (body, padded 24px), `header-actions` (right side of the
header).

Provides background, border, radius, `--shadow-card`, fade-in animation and
theme transitions.

### BrandMark

The Signalbox logo: a semaphore signal with its arm raised over a set of
points (the track and its branch faded). Drawn in `var(--accent)` so it
follows the theme.

```vue
<BrandMark />            <!-- 28px, sidebar -->
<BrandMark :size="32" /> <!-- Welcome / Unlock -->
```

**Props:** `size?: number` (default 28). Always `aria-hidden` — pair it with
visible text ("signalbox") where it identifies the app.
`public/favicon.svg` is a simplified version on a dark tile (solid route
only, hardcoded colours since favicons can't read CSS variables); update it
when the mark changes.

StatusBadge and TrafficDisplay were removed in the pivot (no callers). If a
view needs a status pill or a down/up pair, build it in the feature folder
first and promote it to `common/` once a second view needs it.
Down is accent, up is warning. Not used by any view right now; intended for
connection and outbound rows.

## Dashboard Components

### TrafficCard

```vue
<TrafficCard
  :traffic="traffic"               <!-- TrafficState from useTraffic() -->
  :capacity="TRAFFIC_HISTORY"      <!-- chart window in samples (seconds) -->
  :connected="connected"
  :upload-total="connections?.uploadTotal ?? null"
  :download-total="connections?.downloadTotal ?? null"
/>
```

Shows current down/up rate (`formatRate`), session totals from the
connections stream (`null` → "—"), the chart, and a `Live` / `Reconnecting`
indicator in the header (text + colour, not colour alone).

### TrafficChart

Dependency-free SVG chart. Props: `history: TrafficFrame[]`,
`capacity: number`, `label: string` (becomes `aria-label`).

How it's drawn:

- Fixed `viewBox="0 0 600 120"` with `preserveAspectRatio="none"`; CSS sets
  `width: 100%; height: 140px`. Strokes use
  `vector-effect: non-scaling-stroke` so lines stay crisp when stretched.
- The sample array is left-padded with `null` up to `capacity`, so the newest
  point is always at the right edge and the chart scrolls in from the right
  instead of stretching a short history across the width.
- Y scale is the max of all `up`/`down` samples with a floor of 1024 bytes,
  so an idle server doesn't amplify noise into a full-height line.
- Download: accent line plus an area filled with a vertical
  `linearGradient` (accent at 0.35 → 0). Upload: dashed line in `--warning`.
  The legend swatches in TrafficCard use the same solid/dashed styles, so the
  series are told apart by shape as well as colour.
- Three horizontal gridlines in `--border`.
- Paths are built in `computed`s from `[x, y]` points (`M…L…`), area closed
  back along the baseline.

The gradient id is a fixed `traffic-down-fill`. If you ever render two charts
on one page, make the id unique per instance.

Reuse this approach (fixed viewBox, padded window, non-scaling strokes,
theme tokens in `stroke`/`stop-color`) for future sparklines rather than
adding a chart library.

### InstanceCard

Label/value list (`<dl>`): version (`shoes 0.3.8`, as `/version` reports it),
controller host (or `mock`), memory RSS, open connections, config generation
(highest `shoesGeneration` among open connections; it rises on every reload)
and log level from `/configs`. All props are nullable and render "—" until
data arrives.

### RouteFlowCard, RouteFlow, RouteFlowList

`RouteFlowCard` takes `connections`, `rates` (from `useConnectionRates`),
`inbounds` (from `useInbounds(generation, connectionsStatus)`, which reloads
when the stream opens or the generation changes and clears on a server
switch), `relays` (from `useExitNames`, the same triggers: the Relay nodes of
`/proxies`) and `loading`. The dashboard passes `connections` through
`useExitNames`' `shown` first, so every listener's default route is one DIRECT
node, which `shortName` shows as This server, an exit of one server is one node,
and a server without a name goes by its address. With `noListeners` (shoes runs
none and the hub has the Listeners page) the empty card links there. The metric switch is `aria-pressed` toggle buttons. It builds the graph with
`utils/flow.ts` → `buildFlow()`, owns the metric toggle (bytes/s or
connections), and switches between `RouteFlow` (SVG) and `RouteFlowList`
(≤1024 px, or touch). Both take `{ graph, metric }`.

- **Chains:** a connection through a group's chain member ends at that chain
  as its exit (`relayOf`: `chains` lists the hops, never the Relay's name),
  with `hops` for the tooltip and list and a `filter` that `flowLink` turns
  into `?group=<first hop>&exit=<last exit>` (spec 28 B9).
- **Graph:** one path per (listener, outermost group, exit). Idle listeners
  from `/rules` render hollow. `REJECT` is hatched; today it never has data,
  because shoes doesn't track blocked flows.
- **Layout:** `utils/flowLayout.ts` → `layoutFlow()` is pure and
  deterministic. Columns are listeners, groups (only when present) and exits.
  Each column is ranked by the metric, one band per path, with cubic links.
  Every node gets at least a `labelSlot` of height.
- **Interaction:** nodes are `<g role="link" tabindex="0">`. Hover or focus
  highlights the bands through the node (thicker, dims the rest) and shows a
  tooltip. The tooltip sits above the node, or below it in the top part of
  the diagram so the card doesn't clip it. Click, Enter or Space goes to `flowLink(node)` →
  `/connections?inbound=|group=|exit=`. A visually hidden table carries the
  same numbers.
- Only band `stroke-width` tweens (600 ms, off under reduced motion). Bars
  don't tween, so they never drift off the bands.

### TopDestinationsCard

The top 8 hosts by bytes/s (`topDestinations()`): host, rate, main exit,
count and a relative bar. Each row links to `/connections?q=<host>`.

### TrafficCard stats and crosshair

Peak and average per direction come from `utils/trafficStats.ts`.
`TrafficChart` is a `role="slider"` over the samples. It emits
`hover(index | null)` from pointer events, and from the keyboard: ←/→ step
samples, Home/End and PageUp/PageDown jump, and Esc or blur resumes.
`aria-valuenow` is the sample index, and `aria-valuetext` (from
`TrafficCard`) is the reading, or the live stats when not inspecting. It
draws a crosshair at `cursor`. While inspecting, `TrafficCard` freezes the
history it passes down, so the visible readout (`−Ns · ↓ · ↑ · paused`)
stays put.

## Connections Components

`views/ConnectionsView.vue` owns the state: the `/connections` stream,
`useConnectionRates`, `useConnectionFilter` (URL query), pause (a frozen
copy of the list and rates; frames keep counting), the optimistic `closing`
set (a row greys out until a frame drops it) and the selected connection's
last snapshot (the drawer stays readable after it closes).

- **ConnectionsToolbar:** props `filter`, `facets`, `active`, `paused`,
  `pendingUpdates`, `total`; emits `update(patch)`, `clear`, `togglePause`,
  `closeAll`. Facets are native `<select>`s with counts. Below 600 px they sit
  behind a Filters button. The network switch is `aria-pressed` toggle
  buttons, not a radiogroup. Search keeps a local value, debounced at 150 ms,
  and remembers what it sent. Any other change to `q` (Clear filters,
  back/forward) cancels a pending keystroke.
- **ConnectionsTable:** a CSS-grid table (`role="table"`) with sortable
  headers (`aria-sort`), 48 px rows inside `VirtualList`. Source is the
  second line of the Destination cell, after the user's name when `user` is
  set, the protocol that of the Listener cell,
  and Total has download over upload. Totals hide at ≤1024 px, and the
  table scrolls sideways inside its card rather than widening the page.
- **ConnectionCards:** the ≤600 px layout, 100 px cards in `VirtualList`. The user's name leads the line with the listener.
- **ConnectionDrawer:** takes the `connection` as shown and the `raw` one, with the controller's own exit names, for the raw JSON. A native modal `<dialog>` styled as a side panel. `showModal()` traps focus, makes the page inert and handles Esc. A backdrop click also dismisses it, and focus returns to the row that opened it. Copy uses `lib/clipboard.ts` (`copyText`, which falls back to `execCommand` off HTTPS). If that fails, it selects the JSON for a manual copy.
- **RouteBreadcrumbs:** `rule → group… → exit`, exit in accent, the rule in
  words (`criteriaLabel`) and DIRECT as This server (`exitLabel`). Pass `wrap`
  to let it wrap instead of truncating, or `stacked` (the table) for the way out
  over the rule.
- **Pre-reload** connections (`shoesGeneration` below the newest seen in this
  stream session, from `useLatestGeneration`, so it never drops back) get a
  muted `↺` tag with a title and an `aria-label`.

### VirtualList (common)

Generic (`generic="T"`): `items`, `itemHeight`, `itemKey`, `threshold`
(200), `overscan` (8), `height` (the scroll box's CSS height once
virtualized), and `role` / `itemRole` for list semantics (`list` /
`listitem`: the role goes on the row wrapper, so a button inside keeps its
own). Below the threshold it renders every row in normal flow. Rows
must have a fixed height.

### ActionMenu (common)

A row's **More** menu on the entries pages, and the pattern for any "a few
secondary actions behind one button" case. Generic (`generic="T extends
string"`): `name` (the row's label: the button reads "More", its name is
"More actions for <name>", strings in `common.actionMenu`), `items`
(`{ id, label, disabled?, hint?, danger?, test? }`), `disabled`; emits
`select(id)`. It is a WAI-ARIA menu button: `aria-haspopup="menu"`,
`aria-expanded`, `aria-controls` while open, a `role="menu"` labelled by the
button, `role="menuitem"` buttons with `tabindex="-1"`. Opening focuses the
first item (ArrowUp on the button: the last); ArrowUp/Down wrap, Home and End
jump; Enter or Space chooses; Escape and a click outside close it and give
focus back to the button; Tab closes it and moves on from the button.
Unavailable items stay in place as `aria-disabled` (never omitted, so the
list doesn't shift) with `hint` tied by `aria-describedby`; a `danger` item
goes last, after a separator, in Alarm Red. Choosing closes the menu and
focuses the button before `select` fires, so whatever records the focused
control as an opener records the button. The list opens in the top layer
(`popover="manual"`) at fixed coordinates from `menu-place.ts` `placeMenu`
(below the button, else above; its start, else its end; 8 px from the
viewport's edges), following the button on scroll, so a card's
`overflow: hidden` can't clip it; without the popover API (jsdom) it drops
below the button in the page. Panel: Raised Graphite, a hairline, the 10 px
radius, no shadow (the phone menus' panel); 44 px items on touch, the accent
ring inset on the focused item. The entries rows build their items with
`components/config/row-menu.ts` `rowMenuItems(t, { off, moves?, reload? })`.

## Exits and Routing Components

`ExitsView` (spec 37) makes its rows with `exit-rows.ts` and passes what the
controller says, for every row, as one `ExitsLive`. A row's anchor is
`proxy-<name>`, and so is a member's where no exit has that name; the view
scrolls to the route hash once the data is in. In **ExitList**, **This server** and the
exits come first, then the servers written into a rule.

- **ExitRow:** one server on one line, or a group with its type, a note on how
  it picks (a selector's says whether the choice is kept), health for a URL
  test, and its members below. The live part (latency, traffic) is missing
  where shoes doesn't run the exit, the buttons that edit where the panel
  doesn't own it. It shows a refused switch or group test. Used by is
  `useUseRef()` (`config/entry-link.ts`), which links to the entry's form.
- **ExitMember:** in a Selector the name is a `<button aria-pressed>` (the
  current one does nothing, and all are disabled while a switch for the
  group is pending); elsewhere it's plain text. Then its protocol and address
  or a chain's hops, a `DelayBadge`, a `DelaySparkline`, the share of the
  group's live rate, and Test. One that is an exit links to its row.
- **DelayBadge:** text plus a shape per state. Fast/medium/slow is a dot or a
  square, *timeout* a dash, *failed* a ring, not tested a dashed ring. A thing
  the controller knows by several names takes the newest (`newestDelay`).
- **ListenerRoutes:** the search, and which lines are open (a search opens
  what it finds). Each **ListenerRouteRow** is a listener's name, its routing
  in the form's words, its traffic now and Change, and opens to **RuleLines**.
- **RuleLines:** rules in match order: number, condition, target, hits; stacked
  by the width of the list, not of the window. Rules from one group stand under
  its name, linked to its form. `hits` is null where they can't be told: say
  nothing then, never "idle". A rule group's row opens to the same lines.
- **RuleTargetChip:** an exit, linked to `/exits#proxy-<name>`, a chain or a
  choice of routes as text, This server, or Blocked (hatched and red).

## Forms and Listeners Components (spec 27)

They load lazily with the `/listeners`, `/exits`, `/routing`, `/certificates` and `/global` routes; nothing in `components/forms/` may be imported from the entry chunk.

- **EntryForm** (`components/forms/`): `v-model` is the entry; `side` is `server`, or `client` for an exit; `kind` is `server` (default), `tun`, `client_group`, `rule_group`, `rule_source_group`, `dns_group`, `certificate_source`, `pem` or `global_settings`; `certificateSources` (a Map) and `pems` (names) feed the identity picker and the PEM suggestions, `servers` an ACME source's cross-entry checks; `ruleGroups` (rule groups and rule-set groups in one Map, `ruleGroupsByName`) and `dnsGroups` feed the routing and DNS choices, `clientGroups` (every group by name, from every source) an exit's member references and its checks; `submit()` returns the problems (empty means valid) and reveals them; `fresh` marks a new entry. Remount it (`:key`) for each entry opened. Inside it, `provideForm`/`useForm` (`context.ts`) carry the schema, the problems and who shows them.
- **SchemaField** renders a field from the schema and its overlay spec; **FieldGroup** lays out `main` fields and a "More options" disclosure (**MoreOptions**, which the Global page's cache card uses too, so every disclosure has the same chevron, 44 px target and focus ring); **FieldShell** is the label, help, problem and docs-link frame every control sits in. `.form-input` is styled only inside a FieldShell (its scoped `:deep` rules), so a control outside one styles itself, as **ChainEditor**'s hop selects do. Controls side by side go in a `.form-row`: an input there starts from 10rem and a select from its own width, so on a phone a long choice wraps to its own line instead of being cut short under the select's arrow. **ProtocolSection** nests wrappers as shoes nests them, with a `parent` that limits its picker: TLS → targets → inner protocol (**TargetsSection**/**TargetCard** for `tls_targets`, `reality_targets`, `shadowtls_targets`; **HandshakeSection** for a ShadowTLS target's remote or local handshake), WebSocket → **WsTargetsSection** → inner protocol, XHTTP → inner protocol. WireGuard's `peers` is **WireguardPeers** (a keypair per new peer, the private half shown once, the next free /32), and its `amnezia` block **AmneziaFields** (a version and Generate on a listener, the values in groups behind a disclosure, the warnings above them). On the client side (`form.side === 'client'`) ProtocolSection offers the client registry (`clientProtocolsFor`, `$defs/clientProtocol`), and every client wrapper nests one inner protocol. A client group's `client_chains` is **MembersSection** (cards that reorder, each member written `{chain: [m]}`, shoes 0.3.7's alternative): a one-hop member is a group reference or a **ClientCard** (an inline client: name, address, the protocol, transport and socket settings, the no-UDP note), and a multi-hop, pooled or named member is a YAML card (**MatchYaml**), kept as written. The page opens a deprecated `client_proxies` group respelled (`asWritten`), so the section always writes a list. A type switch keeps the members and holds the keys the new type refuses in memory.
- **Rule groups and rule-set groups** (shoes 0.3.7): `kind: 'rule_group'` holds rules only (**RulesSection**, no type switch), `kind: 'rule_source_group'` rule-set sources only (**RuleSourcesSection**: a card per file, or per download, a remote `{url, download}` source, spec 28 B11, offered once a rule cache folder is set); a rule group with a bare path or a flat `{path}` or `{url}` source, or a rule-set group with an expression or a remote source that names its cache `path`, opens its items as YAML (`isRuleItem`/`isFileItem` in `forms/routing-rules.ts`, decided when the form opens). **RulesSection** holds **RuleCard**s that reorder (`card-list.ts`: stable keys, a single item kept single, Up/Down keep the focus on the moved card). A card's Match is a **ConditionList** (`readMasks`/`writeMasks` from `forms/masks.ts`, against the mask the card opened with, so an unchanged Match is written back as it came), whose `all`, `any` and `not` conditions each hold a nested **ConditionList** (spec 28 B10; the outermost list owns the mask's problems and passes them down as `scope`), or **MatchYaml** when the mask is a shape shoes refuses or a list nested straight in a list; the choice is made when the card opens. The rule-set group condition writes `{rule_source_group: x}` and lists only `rule_source_group` entries (`isSourceGroup`); RouteChoice's group picker lists only `rule_group` entries (`isPolicyGroup`). The action is Direct, an exit, a chain (**ChainEditor**) or Block; a chain the editor can't show (an inline client) opens as YAML. Block drops `client_chain(s)` and `override_address` and restores them, in their places, on switching back; a new chain is written `client_chain`, as RouteChoice writes it, and an existing one keeps its spelling. **RuleSourcesSection** cards are **RuleSourceFields** (also the rule-set file condition): the path with its resolved form under `dirs.config`, the format (Detect, with the format the extension implies), and `behavior`/`code`/`attributes` by format, refused keys held in memory. `ruleGroupWarnings` shows as a warning on the card.
- **DNS groups** (`kind: 'dns_group'`): **DnsServersSection** holds **DnsServerCard**s that reorder (`card-list.ts`), each another DNS group (a picker over `ctx.dnsGroups` minus this group) or a server: protocol (`DNS_PROTOCOLS`), host, port (the protocol's as placeholder), path for `https`/`h3`, `server_name` for the TLS protocols, bootstrap (None, an IP URL or a DNS group), route and More options. The URL is split by `splitDnsUrl` and rebuilt by `joinDnsUrl`; parts equal to the ones it opened with give back the URL string as typed, and a URL the fields can't hold (a query, user info) is one text field. A server opened as a string (or new) is written as a string while only `url` is set, and an edit undone returns the value it came with. The route (`client_chain`, read as shoes 0.3.7 reads it, `group-members.ts` `readChains`) is Direct (no key), Through an exit (a group name), Through a chain of exits (a plain list `[a, b]`, one chain a → b, in **ChainEditor**, with the hop-position checks), One of these exits (`[{chain: [a]}, {chain: [b]}]`, alternatives shoes takes in turn per connection, in **ExitAlternatives**), or Route as YAML for any other shape (an inline client, a multi-hop or pooled alternative), kept as written; the help under the choice says what shoes does with each. The `client_chains` alias is read, and a change writes `client_chain` in its place. The route offers Direct alone for `udp`/`h3` and is hidden for `system`; an adopted route those refuse shows as it is, flagged by `dnsGroupRules`, until Direct takes it out. A protocol switch holds the route, `server_name`, `native_cache_secs` and the bootstrap the new protocol refuses in memory. **FakeIpSection** is Off (no key; an adopted `false` stays), On (`true`) or Custom (`FAKE_IP_FIELDS`), with the custom values kept across switches. `dnsGroupWarnings` (a hostname without a bootstrap) shows on the host field. `forms/dns-presets.ts` has `DNS_PRESETS` (Cloudflare, Google, Quad9 and Fake IP for TUN, DoH on their IPs) for the Add DNS group dialog.
- **Widgets:** **AddressField** (single, list, ranges, Unix path), **GenerateButton** (calls the hub generator; guarded against double clicks; `kind="amnezia-params"` emits `block`, the rest `generated`), **PublicKey** (derives the Reality or WireGuard public key through `generate/reality-public-key` or `wireguard-public-key`), **RouteChoice** (`rules`: direct, block, a rule group, through an exit, through a chain of exits in **ChainEditor**, or YAML; the exit and chain values come from `routeThroughExit` and `routeThroughChain`, and the hop checks from `routeProblems`; on a WireGuard listener, the guard of `forms/guard.ts` is a choice of its own, kept when the routing changes; `dns`: system, a DNS group or YAML), **CertificateField** (reference mode suggests `form.pems`; a `client_ca_certs` list does too), **IdentityChoice** (the `identity` widget on a TLS target's or `quic_settings`' `certificate_source`, which FieldGroup renders in place of it and of `cert`/`key`: Certificate source or Certificate and key, the other mode held in memory, never both written and never one of the pair; an entry with both opens in a third mode, Both, flagged and left as it is; with no identity it opens on the source picker when `form.certificateSources` has one), **OtherFields** (unknown keys as YAML), **ViewYaml**.
- **Row actions (every entries page):** a panel row shows its primary action (Edit) and an **ActionMenu** with the rest from `rowMenuItems` (Enable/Disable, Move up/down on Listeners and Exits, Reload shoes on rule-set files and PEM files, Edit as YAML, Delete); a YAML editor row shows Adopt, plus Reload shoes where it applies, and a `main.yaml` row only Reload shoes. The state stays visible in the row (source, Disabled, **EntryRowDraft**'s Resume and Discard, Used by). A review opened from the menu returns focus to the row's menu button. Specs drive it with `chooseRowAction(row, 'delete')` and `rowMenu(row)` from `views/__tests__/review-focus.ts`.
- **Listeners page:** **ListenerList**/**ListenerRow** (what it is at the left: the name, a source badge unless it's the panel's, layers from `listener-info.ts`, connection count; what can be done at the right: Clients or Show link, Share with users unless `narrow`, Edit and More; it wraps to two lines by itself), **AddListenerDialog** (the four `recommended` presets with their hints; under More protocols the other presets, a server's `.conf` in **ConfImport**, an empty protocol and TUN; the routing choice only when a rule group or an exit exists; spec 35), **AdoptDialog** (custom-text diff and the comment warning). The form, the review dialog, the 412 handling and the drafts come from `useEntriesPage` (review and apply in `useEntriesReview`), shared with the Exits page. A row's buttons focus themselves before they emit (`press`), since Safari doesn't focus a button it clicks and a dialog returns focus to the focused one.
- **Exits page:** the rows above, and **AddExitDialog** (one server over `CLIENT_PROTOCOLS`, one from a client's `.conf` in **ConfImport**, or a group of existing exits with `groupPrefill`). `ExitsView` reuses **AdoptDialog** and puts its in-use warnings in **ReviewDialog**'s `notes` slot.
- **Routing page:** **RoutingList**/**RoutingRow** (kind and source badges, `routing-info.ts` `summary`, "used by" from `usedBy(rows, kind, name)`; no Up/Down, since groups are named, not placed), **AddRoutingDialog** (Rules: a `rule_group` with one rule; Rule-set files: a `rule_source_group` with one source; or a DNS group, blank or from `DNS_PRESETS`; the name follows the choice until typed; `kind` is the section whose Add opened it, and the dialog offers only its kinds). A rule-set group row offers **Reload shoes** from any source: `askReload(title)` from `useEntriesPage`, which opens **ReviewDialog** with `mode="reload"` (no diff, no message; the reload's outcome wording; it stays on the outcome after a 200). `RoutingView` reuses **ExitWarning** for groups in use and passes the form `ruleGroups`, `dnsGroups`, `tuns` (Maps without the edited row) and `session.dirs`.
- **Certificates page:** **CertificateList**/**CertificateRow** (kind and source badges, `certificate-info.ts` `summary`, "used by", an ACME row's Logs link, Reload shoes on a PEM file), **CertificateValidity** (until when, the last failed renewal, names and issuer; a shape and words carry the state), **DirectCertificates** (read-only: those a listener names by path or holds as text), **AddCertificateDialog** (Files, ACME or PEM; the name free among its kind). The forms: **CertificateSourceForm** (type switch with memory; ACME: directory select Let's Encrypt / staging (a new source's default) / Other, contacts as emails written `mailto:`, HTTP-01 prefilled `0.0.0.0:80` or TLS-ALPN-01, `state_dir` following a new source's name and swapped for a free one while an existing source's domains or directory differ from what it opened with, **AcmeTerms** fetching `generate('acme-terms')` (not for a source that opens with terms: those show ticked until Check again or a directory change) and writing `terms_of_service` only once ticked, with the hub's error and a paste field on failure; known terms not ticked, a mismatch or an unticked paste block Save as its own problem, unknown terms only warn), **PemForm** (`path` or `data`, the other kept in memory; a relative path shows where it resolves under `dirs.config`; `data` folds to what it holds behind Show, and View YAML hides it). The TLS container's `default_tls_target` is a **TargetCard** with `fallback` (no server name).
- **Global page:** **GlobalRow** (one singleton: its noun, source badge and summary; Edit and a More menu (Disable, Edit as YAML, Delete) on the panel's limits, Adopt on a YAML editor row, read-only from `main.yaml`), **CacheSwitch** (a `role="switch"` button, the file with where a relative one resolves under `dirs.config`, the restart note, the path under More options with `cacheFileRules`; it only emits `on`, `off` and `path`, and `GlobalView` reviews each). The limits form is **LimitsForm** in `components/forms/` (a FieldGroup over `global_settings`, reading an entry written `global_limits` too and writing `global_settings`; every key a **LimitField**: a size's unit starts from the value, MiB for a whole number of MiB, else KiB, and switching it keeps the size; 0 stays as typed and the field rules refuse it for a cap).
- **Every entries page:** **EntryStaleBanner** (`components/config/`, keys `config.entryStale.*`) is the 412 banner: the revision that won, "This entry was changed in that revision too" when `stale.rowChanged`, and Reload the list. **EntryApplyStatus** (`components/config/`, `:outcome="status" @dismiss="dismissStatus"` from `useEntriesPage`, placed under the page header) is the last apply's result in the Config page's words (`lib/apply-outcome.ts`, shared with the review dialog): "Applied revision N. shoes confirmed it.", unconfirmed as a warning, a refusal as a failure with shoes' message wrapped (`overflow-wrap: anywhere`). Its text is an always-mounted `role="status"` live region, it never takes focus, and it clears when the operator opens another review or form, dismisses it (focus to the heading) or leaves the page. Its `unchanged` is the name of an entry saved as it was: "No changes to save in X.", in place of a review. A delete or Disable of an entry in use passes the warning's `ack` to **ReviewDialog** `acknowledge` (`config.review.inUseAck`: "I understand N entries use X."): a checkbox, unticked on each open, that Apply waits for; on a refusal the dialog keeps its `notes` slot (the used-by list) beside the outcome. Disable, Enable and Delete reviews show the impact from `entries.check(entry, id, enabled)`, as Add and Save do. Focus after a review dialog is `useEntriesPage`'s: back to the control that opened it (`useEntriesReview` records a form's Save before it disables), else the form's Save (`ref="formSave"`), else the heading. Their **ReviewDialog** takes `file="panel"`: the diff is headed "Changes to panel.shoes.yaml", its secrets show as "[hidden N]" on both sides (`forms/secrets.ts` `maskSecrets`, loaded on open) until the one **Show secrets** toggle (`aria-pressed`, off on every open), and **DiffView** folds unchanged context to three lines around each hunk, with a **Show all lines** toggle under it. The Config page and History pass no `file`: their diff is the custom text the editor shows in full, headed "Custom entries". Since spec 35 an entries page's apply review opens on words: `summary` (`forms/change-summary.ts`: a new listener's layers and address, or the labels of the settings a saved form changed, five at most, never a value), the impact and the notes, with the diff, Show secrets and the message in a closed `<details data-test="changes">` (**Show changes**), whose `DiffView` mounts when it opens; tests call `showChanges(w)` before reading the diff. After a new listener applies, **EntryApplyStatus** takes a `message` ("{name} is running on {address}.") in place of the revision line and the page's next-step buttons in its default slot (`useEntriesReview`'s `added`), which on a phone sit in a row under the sentence and Dismiss.
- **Adding a field or protocol:** add it to `forms/registry/` (with `forms.field.*` / `forms.help.*` keys in both locales), then run the coverage test; add a rule to `forms/rules.ts` with its shoes source and a test; add a preset to `forms/presets.ts` (with its `quick` fields: what its short form asks beyond the name and the port, an empty list for nothing; a new kind of quick field goes in `forms/quick.ts` and `QuickFields.vue`) and regenerate `sidecar/tests/fixtures/presets/` (`UPDATE_PRESET_FIXTURES=1 npx vitest run src/forms/__tests__/presets.spec.ts`). A client-side rule goes in `forms/exit-rules.ts`; exits, groups and routing modes are written to `sidecar/tests/fixtures/exits/` and `exits-refused/` (`UPDATE_EXIT_FIXTURES=1 npx vitest run src/forms/__tests__/exit-fixtures.spec.ts`), which the sidecar's e2e runs through `shoes check`.
- **Drafts** (`useEntryDraft(key, username)`) hold secrets in plain text: scoped per hub path and user, one per row id (or `new`) in the page's namespace (`listeners:3`, `exits:new`; an old unprefixed key reads as `listeners:` and moves), cleared on save, discard and explicit sign-out, kept across a session expiry, dropped after 24 hours.

## BrandLockup (common)

The mark tile plus "signalbox / PANEL FOR SHOES", identical to the sidebar header.
Login, Unlock and Welcome put it at the top of their card, then the task as
`<h1 class="page-title">` and a `.page-subtitle` lead. The product name is a
signature, never the heading.

## Shared Buttons

Buttons come from global classes in `assets/main.css`, not per-component CSS:

| Class | Use |
|---|---|
| `.ui-btn` | Secondary (default): Cancel, Pause, Test connection |
| `.ui-btn--tinted` | The main action in a card or form: Save, Add, Change password |
| `.ui-btn--solid` | Sign-in and onboarding submits only |
| `.ui-btn--danger` | Opens a destructive confirmation: Close all… |
| `.ui-btn--destructive` | Performs it: the confirm button, Close connection |
| `.ui-btn--ghost` | Text-weight action beside other controls: Clear filters |
| `.ui-btn--small` | Compact rows: latency Test, Copy (44 px on touch anyway) |

`aria-pressed="true"` on a `.ui-btn` gives the on-state of a toggle. Height is
40 px (32 small) on desktop and 44 px under `(max-width: 768px), (pointer:
coarse)`. A component may keep a class on the button for **placement only**
(ExitMember's `.test` grid area). Containers on a
surface set `--btn-bg` (DataCard and ConfirmDestructive
use `--bg-elevated`; ServerForm's elevated panel uses `--bg-surface`).

Still local, by design: segmented toggles (`net-btn`, `metric-btn`), icon
buttons (`icon-btn`, `action-btn`, `chip-x`), the sidebar's lock and theme
buttons, the updates pill and selector `pick` rows.

## Creating a New Feature Component

### File location

```
src/components/<feature>/MyComponent.vue
```

Group by feature: a connections table goes in `components/connections/`, not
`common/`.

### Template

```vue
<script setup lang="ts">
import { computed } from 'vue'
import type { Connection } from '../../types/api'
import DataCard from '../common/DataCard.vue'
import { useNow } from '../../composables/useNow'
import { useSettingsStore } from '../../stores/settings'
import { formatBytes, formatSince } from '../../utils/format'

const props = defineProps<{ connection: Connection }>()

const settings = useSettingsStore()
const now = useNow(1000)

const target = computed(() => {
  const m = props.connection.metadata
  return `${m.host || m.destinationIP}:${m.destinationPort}`
})
const age = computed(() => formatSince(props.connection.start, now.value, settings.dateFormat))
const bytes = computed(() =>
  formatBytes(props.connection.upload + props.connection.download, settings.byteUnits),
)
</script>

<template>
  <DataCard title="Connection">
    <div class="info-row">
      <span class="info-label">Target</span>
      <span class="info-value mono">{{ target }}</span>
    </div>
    <div class="info-row">
      <span class="info-label">Open for</span>
      <span class="info-value mono">{{ age }}</span>
    </div>
    <div class="info-row">
      <span class="info-label">Transferred</span>
      <span class="info-value mono">{{ bytes }}</span>
    </div>
  </DataCard>
</template>

<style scoped>
.info-row {
  display: flex;
  justify-content: space-between;
  gap: 16px;
}

.info-label {
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.info-value {
  color: var(--text-primary);
  text-align: right;
  overflow-wrap: anywhere;
}

.mono {
  font-family: var(--font-mono);
  font-size: 0.82rem;
}
</style>
```

### Key patterns

**Label/value rows** — label `0.8rem` `--text-secondary`, value mono
`0.82rem` `--text-primary`, right-aligned. Long values (hostnames, listener
labels like `hysteria2@[::]:443`) need `overflow-wrap: anywhere` or
ellipsis. Stack at 540 px.

**Listener / outbound labels** — shoes labels inbounds `protocol@bind`
(`vless@0.0.0.0:443`, or `tun`). Split at the first `@` for display; keep the
full label as the key.

**Relative bars** — a track in `--bg-elevated` with a fill in `--accent`,
width as a percentage of the max in the set (`RouteFlowList`, `TopDestinationsCard`). Pair with the
number in text.

**Live indicator** — a mono uppercase label with a pulsing dot in
`currentColor`; accent when `connected`, warning otherwise, and the text
changes too (`Live` / `Reconnecting`).

**Action buttons** — `.action-btn` in `SettingsServers.vue` (small bordered
button, accent on hover) with a `.danger` variant for destructive actions
behind `ConfirmDestructive`. Button styles are scoped per component today;
copy the closest one rather than inventing a new look.

**Unsupported controller features** — routes shoes answers with 405 (proxy
selection, delay tests) should render as disabled/unsupported UI, not as an
error banner.

## View Composition Patterns

### Page header

```vue
<header class="page-header">
  <h1 class="page-title">Connections</h1>
  <p class="page-subtitle">Open connections across all listeners</p>
</header>
```

### Errors

```vue
<div v-if="loadError" class="error-banner">{{ loadError }}</div>
```

### Data fetching (REST)

```ts
const configs = shallowRef<Configs | null>(null)
const loadError = shallowRef<string | null>(null)

onMounted(async () => {
  try {
    configs.value = await fetchConfigs()
  } catch (e) {
    loadError.value = (e as Error).message
  }
})
```

### Live data (streams)

Call the hook in setup; there's no `connect()` to call and nothing to clean
up:

```ts
const { state: traffic, connected } = useTraffic()
const { state: connections } = useConnections()

const open = computed(() => connections.value?.connections ?? [])
```

Stream state starts as `initial()` (`null` / empty) and resets on server
switch, so templates must handle the empty case.

## Split Rules

Split a component when:

- It renders 2+ independent data sections
- A section is reused in multiple views (→ `common/`)
- The template exceeds ~120 lines
- It both fetches data and renders complex UI (→ view + feature component)

Don't split:

- Small cards with a single data section
- When the child would need 5+ props just to pass data through
