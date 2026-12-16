# shoes controller (Clash API) reference

What the panel talks to: the Clash-compatible controller in **shoes** ([cfal/shoes](https://github.com/cfal/shoes), docs at [shoes-rs.github.io](https://shoes-rs.github.io/routing/clash-controller/)). Source of truth: `src/clash_api/{router,dto,streams,probes,auth,listener}.rs` and `src/control/{flows,rules,catalog,logs,probes}.rs`. Every shape below was captured from a running **shoes 0.3.7** (`ee44a39`). TypeScript types live in `frontend/src/types/api.ts`.

The controller is in every CLI build; there is no Cargo feature. The FFI/mobile builds reject controller entries. You turn it on with a top-level config entry:

```yaml
- clash_api_address: "127.0.0.1:9090"   # one address or a list
  secret: "long-random-secret"          # required, nonempty, on every entry
  cors_origins: ["https://panel.example.com"]   # exact origins, or ["*"]
  connection_notes: false               # optional: per-connection setup notes

# or a Unix socket (needs an HTTP reverse proxy for browsers):
- clash_api_path: "/run/shoes/clash.sock"
  secret: "..."

# optional, at most one across all files: persists selector choices
- cache_file_path: "./cache.db"
```

The listener, secret, origins and `cache_file_path` only change on restart. Everything else hot-reloads.

## Transport and limits

- HTTP/1.1, no TLS. Put a reverse proxy in front for HTTPS.
- Path segments are percent-decoded. Use `encodeURIComponent(name)` for proxy names.
- Limits:
  - 64 controller connections, 16 subscriptions, 16 concurrent probes;
  - request bodies: 64 KiB, 10 s deadline;
  - request heads must arrive within 15 s;
  - responses: 32 MiB.

## Auth

- Every request needs `Authorization: Bearer <secret>`. WebSocket upgrades also accept `?token=<secret>`.
- A failure returns 401 `{"message":"Unauthorized"}`.

## CORS

- An `Origin` must exactly match an entry in `cors_origins`, otherwise you get 403 `{"message":"Origin is not allowed"}`.
  - `["*"]` allows any origin, including `null`.
  - The default empty list accepts only requests that carry no Origin header, such as curl. **A browser panel always needs its origin listed.**
- Preflight returns 204 with:
  - `access-control-allow-methods: GET, POST, PUT, PATCH, DELETE`;
  - `access-control-allow-headers: Authorization, Content-Type`;
  - `max-age 300`.
- `allow_private_network: true` adds private-network preflight responses. It does not bypass mixed-content blocking: an HTTPS panel still can't call an `http://` controller.

## Errors

Every error is JSON `{"message": "..."}`.

| Status | When |
|---|---|
| 400 | bad query/body, `Must be a Selector`, `member does not belong to selector`, `Selector reset is not supported` |
| 401 | missing or wrong secret |
| 403 | origin not allowed |
| 404 | `Not found`: unknown path **and** wrong method on a known path (there is no 405) |
| 501 | Mihomo controls shoes doesn't do: `PUT /configs` (and `PATCH` in upstream shoes), restart, upgrade, rule disable, cache flush, provider updates (`operation is not supported by Shoes`) |
| 503 | `delay test failed or unavailable`, controller not ready, probe capacity busy |
| 504 | `Timeout` from a delay test |
| 507 | connection snapshot over 32 MiB |

## Routes

| Method | Path | Response |
|---|---|---|
| GET | `/` | `{"hello":"shoes"}` |
| GET | `/version` | `{"version":"shoes 0.3.8","meta":false}` |
| GET | `/configs` | `{"mode":"rule","mode-list":["rule"],"log-level":"error"}`. `log-level` is the process default. |
| PATCH | `/configs` | `{"log-level":"info"}`: 204, changed at once and until shoes exits; 400 for a level the build doesn't have or any other key. The fork's, since panel-0.3.8-5 (upstream answers 501); the hub uses it, the panel doesn't. |
| GET | `/proxies` | `{"proxies": {name: Proxy}}`: every catalog node, including `DIRECT` and `REJECT` |
| GET | `/proxies/:name` | `Proxy` |
| PUT | `/proxies/:name` | body `{"name": member}` → 204. Selectors only (anything else is 400 `Must be a Selector`). Saved to `cache_file_path` before it takes effect; new flows only. |
| DELETE | `/proxies/:name` | always 400, because selector reset isn't supported |
| GET | `/group` | `{"proxies": [GroupProxy]}`. **Note: an array**, unlike `/proxies`. |
| GET | `/group/:name` | `GroupProxy` (404 if not a group) |
| GET | `/proxies/:name/delay?url=&timeout=` | `{"delay": ms}`, or 503/504. Since 0.3.7 it probes the node's whole route, a Relay's every hop. |
| GET | `/group/:name/delay?url=&timeout=` | `{member: ms}`, successes only |
| GET | `/rules` | `{"rules": [Rule]}` |
| GET | `/providers/proxies`, `/providers/rules` | `{"providers":{}}` |
| GET | `/connections` | `ConnectionsResponse` snapshot |
| DELETE | `/connections` | 204, closes all |
| DELETE | `/connections/:id` | 204, **even for an unknown id**. Ends that flow, not the tunnel it is in (AnyTLS, h2mux) |
| DELETE | `/inbounds/:name/connections` | the fork's (from panel-0.3.8-3); 404 upstream. 204, even for an unknown name: ends all that the listener accepted, tunnels included, before a reload that removed it too. Only the hub calls it |
| DELETE | `/inbounds/:name/scopes/:scope/connections` | the fork's (from panel-0.3.8-4); 404 before and upstream. The same for what one scope accepted, with those nested in it. The scope is percent-encoded, slashes too (`root%2Fwebsocket%2F0`). Only the hub calls it |
| GET (WS or NDJSON) | `/traffic`, `/memory`, `/connections`, `/logs` | see Streams |

There is no `/metrics`, no reload endpoint and no config write.

## Streams

They are WebSocket when the request is an upgrade, otherwise chunked NDJSON. Query parameters:

- `interval`: 250–60000 ms, default 1000. It applies to periodic streams; `/connections` re-snapshots on a custom interval.
- `level` (logs): `error | warning | info | debug | trace | silent`, default `info`.
- `format=structured` (logs): changes the frame shape.

| Stream | Frame |
|---|---|
| `/traffic` | `{"up":B/s,"down":B/s,"upTotal":n,"downTotal":n}` |
| `/memory` | `{"inuse":rssBytes,"oslimit":0}` |
| `/connections` | same as the `GET /connections` snapshot |
| `/logs` | `{"type":level,"payload":message}`, or structured `{"time":rfc3339,"level":level,"message":text,"fields":[]}` |

Gotchas:

- **The first frames of a new subscription can be zeros.** `/traffic` sends `up:0, down:0` (the totals are real) and `/memory` sends `inuse:0` until the 1 s sampler runs.
  - `streams.ts` drops the zero traffic frame and ignores `inuse: 0`.
- **Logs have no backlog.** You only get lines written after you subscribe. In hub mode the Logs page gets the earlier ones from the hub (`GET logs/recent`).
- **Logs are gated by the process log level.** A `level=debug` subscription still only sees what shoes is logging: `.shoes-trace` / `.shoes-debug` marker files next to the binary, then `RUST_LOG`, else `error`. `GET /configs` reports the default directive as `log-level`: a default, not a ceiling (`RUST_LOG=shoes=debug` reports `silent` and still emits). `RUST_LOG` takes `warn`, not the controller's `warning`. Run shoes with `RUST_LOG=info` (or similar) for a useful log view. Released builds have no `debug` or `trace` messages (`release_max_level_info`). Under shoes-admin the Logs page changes the level (`settings/log-level`); until it's used, shoes inherits shoes-admin's `RUST_LOG`.
- **Lines are broadcast, not stored.** shoes fans each line out over a 1024-line channel; a subscriber that falls behind skips the lines it lagged on, silently. Messages are cut at 2600 bytes.
- A log `message` is the bare record text. There is no target or category prefix.

## Shapes

### Proxy

Every proxy has `name`, `type`, `udp`, `alive` and `history: [{time, delay}]` (delay in ms). After a probe it also gains `extra: {url: {alive, history}}`.

| `type` | Extra fields |
|---|---|
| Leaf protocol: `Direct`, `Socks5`, `VLESS`, `Vmess`, otherwise the protocol name (`shadowsocks`, `hysteria2`, `tuic`, `wireguard`, …). Wrappers report their inner protocol. | — |
| `Reject` | — |
| `Relay` | `all`: the chain's hops, first hop first |
| `Selector` | `all`, `now` |
| `LoadBalance` (round-robin group) | `all` |
| `URLTest` | `all`, `now` (TCP), `udpNow`, `testUrl`, `health` (`unprobed`/`healthy`/`dead`/`stale`). `alive` is true only for fresh healthy results. |

There is no `Fallback` type since 0.3.7 (`dto.rs:46-51`), and no `GLOBAL` node. An unnamed leaf is listed as `client-<entry>-<n>` (`"client-2-1":{"type":"Socks5",…}`), and a one-server group is a `LoadBalance` over it.

**Relay nodes** (0.3.7, `dto.rs:34-41`): a group's multi-hop member is its own node, captured from `{name: via-hops, chain: [h1, h2]}` in a selector and an unnamed `{chain: [h1, h2]}` in a URL test:

```json
"via-hops":{"name":"via-hops","type":"Relay","all":["h1","h2"],"udp":false,"alive":true,"history":[]},
"chain-6-1":{"name":"chain-6-1","type":"Relay","all":["h1","h2"],"udp":false,"alive":true,
  "history":[{"time":"2026-11-08T16:45:48.761012655+00:00","delay":62}],"extra":{"https://www.gstatic.com/generate_204":{…}}},
"picker":{"name":"picker","type":"Selector","all":["via-hops","h1","DIRECT"],"udp":false,"now":"via-hops",…},
"fastest":{"name":"fastest","type":"URLTest","all":["chain-6-1","h2"],"now":"h2","udpNow":null,
  "testUrl":"https://www.gstatic.com/generate_204","health":"healthy",…}
```

- A named member keeps its name. An unnamed one is `chain-<entryIndex+1>-<memberOrdinal+1>` (`control/catalog.rs:236-241`), so the name shifts when entries move. A one-hop member collapses to its hop.
- A Relay's `udp` follows its last hop. A pool inside one shows as `"pool[a | b]"`, which is not a node.
- A connection through a Relay never names it: `chains` lists the hops' own paths, then the group (below).
- A rule's own inline chain (`client_chain: [h1, h2]`) is no node either. The rule's `proxy` and the connection's last `chains` entry read `"chain[h1 -> h2]"`.

Proxies carry **no byte counters**. To get per-outbound traffic, sum `/connections` by `chains[0]`.

**Blocked connections never appear in `/connections`.** shoes registers a flow (`register_flow` in `src/client_proxy_chain.rs`) only once a chain connects, and a `REJECT` decision returns before that. Byte counters also move only as shoes reads from upstream: once a slow client lets the buffers fill, a busy download reads 0 B/s until it drains.

### Rule

```json
{"index":2,"type":"Shoes","payload":"inbound-9 (root): {\"masks\":[\"example.net\",\"10.0.0.0/8\"]}",
 "proxy":"REJECT","size":-1,"shoes":{"inbound":"inbound-9","scope":"root"}}
```

- Rules are projected per inbound and scope. `shoes.inherited: true` marks rules inherited from an outer protocol layer.
- `type` is always `"Shoes"`. The matcher text is in `payload`, after `"<inbound> (<scope>): "`: since 0.3.7 the expression as JSON with address leaves wrapped (`control/catalog.rs:359-377`). Captured: `{"masks":"0.0.0.0/0"}`, `{"masks":"127.0.0.2/32"}` (a bare IP gains its prefix), `{"masks":["example.net","10.0.0.0/8"]}`, `{"all":[{"masks":["127.0.0.4/32"]},{"network":["tcp"]}]}`. In 0.3.6 it was the bare value, `"0.0.0.0/0"`. A rule with no description prints `match all`. A remote source's `url` and `download` are left out. The panel puts it in words (`utils/rule-criteria.ts` `criteriaLabel`, one case per key of `Expression` in `src/rules/mod.rs`); one over 4096 bytes is cut with `...`, isn't JSON any more and shows as printed.
- A listener with no rules still gets one, `{"masks":"0.0.0.0/0"}` to its own direct client (`client-7-1`), which its connections name in `chains` too. The panel reads that as DIRECT (`utils/direct-routes.ts`).
- The `<n>` in `client-<entry>-<n>` counts every inline client of the entry, named or not, in the order of `config/client_visit.rs`: rules, then targets by name, a WireGuard client after the clients on its way to the peer. Two that nobody wrote count too: the default route above, and a ShadowTLS handshake with another server that has no `client_chain`. `forms/entry-references.ts` `clientsOf` follows it.
- `shoes.inbound` is the only way to list every listener, idle ones included.

### Connection

```json
{"id":"30ba4d9b-…","start":"2026-11-04T09:18:52.957260+00:00",
 "metadata":{"network":"tcp","type":"Socks5","sourceIP":"127.0.0.1","sourcePort":"53875",
   "destinationIP":"","destinationPort":"443","host":"speed.cloudflare.com","sniffHost":"","sniffProtocol":"",
   "dnsMode":"normal","inboundName":"plain-socks","process":"","processPath":"",
   "remoteDestination":"speed.cloudflare.com:443","shoesOriginalDestination":"speed.cloudflare.com:443"},
 "chains":["via-plain","outbound"],"providerChains":[],"rule":"Shoes",
 "rulePayload":"local-socks (root): {\"masks\":\"0.0.0.0/0\"}","upload":519,"download":1726414,
 "shoesGeneration":1,"notes":[{"elapsedUs":0,"phase":"prepare","text":"…"}]}
```

- `id` is a UUID string.
- `chains` is innermost first: `[exit, group, outer group…]`, or `["DIRECT"]`. Through a chain, each hop adds its own path, last hop first. Captured in 0.3.7 for the selector `picker` on the Relay `via-hops` (`h1` → `h2`, groups over `client-2-1` and `client-3-1`): `["client-3-1","h2","client-2-1","h1","picker"]`. The Relay's name isn't in it, and for a rule's inline chain the last entry is `"chain[h1 -> h2]"`.
- `metadata.sniffProtocol` (0.3.7): `""`, `"stun"` or `"dtls"` (`control/flows.rs:68`). The drawer shows it when set.
- `inboundName` is the server's `name:` if set, otherwise a generated label.
- `shoesGeneration` is the config generation the flow was opened under. It increases on every successful reload.
- `notes` appears only with `connection_notes: true`.
- The snapshot wrapper is `{uploadTotal, downloadTotal, memory, connections}`. The totals include closed flows. The fork the hub pins adds `shoesScopeTotals: [{inbound, scope, upload, download}]`: bytes per listener and rule scope since shoes started, open and closed flows alike, kept for at most 16,384 scopes (`control/flows.rs` at `panel-0.3.8-1`). Upstream doesn't have it (cfal/shoes#294), so treat it as optional; the hub reads it to count what users move (`sidecar/src/usage.rs`), the panel doesn't. The fork also adds `shoesPeerTotals: [{inbound, publicKey, upload, download, lastHandshake?}]` (from panel-0.3.8-2): the same for each client of a WireGuard listener, with its last handshake as RFC 3339. A client with neither traffic nor a handshake isn't listed, and one removed from the config stays. The Clients dialog shows it.

## Differences from mihomo that bite

- `/group` returns an array. There is no `GLOBAL`, and only rule mode exists.
- 404 for wrong methods (there's no 405), and 204 for deleting unknown connections.
- No process or GeoIP data. `rule` is always `Shoes`.
- Selection changes affect new flows only.
- Reloads come from file changes (5 s quiet debounce) or SIGHUP, never from the API. To detect one from the panel, watch for a higher `shoesGeneration`.
