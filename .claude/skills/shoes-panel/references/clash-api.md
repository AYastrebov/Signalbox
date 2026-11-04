# shoes controller (Clash API) reference

What the panel talks to: the Clash-compatible controller in **upstream shoes** ([cfal/shoes](https://github.com/cfal/shoes), docs at [shoes-rs.github.io](https://shoes-rs.github.io/routing/clash-controller/)). Source of truth: `src/clash_api/{router,dto,streams,probes,auth,listener}.rs` and `src/control/{flows,rules,catalog,logs,probes}.rs`. Every shape below was captured from a running **shoes 0.3.6** (`79cfce6`). TypeScript types live in `frontend/src/types/api.ts`.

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
| 501 | Mihomo controls shoes doesn't do: `PATCH/PUT /configs`, restart, upgrade, rule disable, cache flush, provider updates (`operation is not supported by Shoes`) |
| 503 | `delay test failed or unavailable`, controller not ready, probe capacity busy |
| 504 | `Timeout` from a delay test |
| 507 | connection snapshot over 32 MiB |

## Routes

| Method | Path | Response |
|---|---|---|
| GET | `/` | `{"hello":"shoes"}` |
| GET | `/version` | `{"version":"shoes 0.3.6","meta":false}` |
| GET | `/configs` | `{"mode":"rule","mode-list":["rule"],"log-level":"error"}`. Read-only; `log-level` is the process default. |
| GET | `/proxies` | `{"proxies": {name: Proxy}}`: every catalog node, including `DIRECT` and `REJECT` |
| GET | `/proxies/:name` | `Proxy` |
| PUT | `/proxies/:name` | body `{"name": member}` → 204. Selectors only. Saved to `cache_file_path` before it takes effect; new flows only. |
| DELETE | `/proxies/:name` | always 400, because selector reset isn't supported |
| GET | `/group` | `{"proxies": [GroupProxy]}`. **Note: an array**, unlike `/proxies`. |
| GET | `/group/:name` | `GroupProxy` (404 if not a group) |
| GET | `/proxies/:name/delay?url=&timeout=` | `{"delay": ms}`, or 503/504 |
| GET | `/group/:name/delay?url=&timeout=` | `{member: ms}`, successes only |
| GET | `/rules` | `{"rules": [Rule]}` |
| GET | `/providers/proxies`, `/providers/rules` | `{"providers":{}}` |
| GET | `/connections` | `ConnectionsResponse` snapshot |
| DELETE | `/connections` | 204, closes all |
| DELETE | `/connections/:id` | 204, **even for an unknown id** |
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
- **Logs have no backlog.** You only get lines written after you subscribe.
- **Logs are gated by the process log level.** A `level=debug` subscription still only sees what shoes is logging: `.shoes-trace` / `.shoes-debug` marker files next to the binary, then `RUST_LOG`, else `error`. `GET /configs` reports the default directive as `log-level`: a default, not a ceiling (`RUST_LOG=shoes=debug` reports `silent` and still emits). `RUST_LOG` takes `warn`, not the controller's `warning`. Run shoes with `RUST_LOG=info` (or similar) for a useful log view; under shoes-admin, set it in shoes-admin's environment, which shoes inherits.
- **Lines are broadcast, not stored.** shoes fans each line out over a 1024-line channel; a subscriber that falls behind skips the lines it lagged on, silently. Messages are cut at 2600 bytes.
- A log `message` is the bare record text. There is no target or category prefix.

## Shapes

### Proxy

Every proxy has `name`, `type`, `udp`, `alive` and `history: [{time, delay}]` (delay in ms). After a probe it also gains `extra: {url: {alive, history}}`.

| `type` | Extra fields |
|---|---|
| Leaf protocol: `Direct`, `Socks5`, `VLESS`, `Vmess`, otherwise the protocol name (`shadowsocks`, `hysteria2`, `tuic`, `wireguard`, …). Wrappers report their inner protocol. | — |
| `Reject` | — |
| `Relay` | `all`: the chain's hops |
| `Selector` | `all`, `now` |
| `LoadBalance` (round-robin group) | `all` |
| `URLTest` | `all`, `now` (TCP), `udpNow`, `testUrl`, `health` (`unprobed`/`healthy`/`dead`/`stale`). `alive` is true only for fresh healthy results. |

Proxies carry **no byte counters**. To get per-outbound traffic, sum `/connections` by `chains[0]`.

**Blocked connections never appear in `/connections`.** shoes registers a flow (`register_flow` in `src/client_proxy_chain.rs`) only once a chain connects, and a `REJECT` decision returns before that. Byte counters also move only as shoes reads from upstream: once a slow client lets the buffers fill, a busy download reads 0 B/s until it drains.

### Rule

```json
{"index":0,"type":"Shoes","payload":"local-socks (root): [\"github.com\"]",
 "proxy":"fastest","size":-1,"shoes":{"inbound":"local-socks","scope":"root"}}
```

- Rules are projected per inbound and scope. `shoes.inherited: true` marks rules inherited from an outer protocol layer.
- `type` is always `"Shoes"`. The matcher text is in `payload`, after `"<inbound> (<scope>): "`.
- `shoes.inbound` is the only way to list every listener, idle ones included.

### Connection

```json
{"id":"30ba4d9b-…","start":"2026-11-04T09:18:52.957260+00:00",
 "metadata":{"network":"tcp","type":"Socks5","sourceIP":"127.0.0.1","sourcePort":"53875",
   "destinationIP":"","destinationPort":"443","host":"speed.cloudflare.com","sniffHost":"",
   "dnsMode":"normal","inboundName":"plain-socks","process":"","processPath":"",
   "remoteDestination":"speed.cloudflare.com:443","shoesOriginalDestination":"speed.cloudflare.com:443"},
 "chains":["via-plain","outbound"],"providerChains":[],"rule":"Shoes",
 "rulePayload":"local-socks (root): \"0.0.0.0/0\"","upload":519,"download":1726414,
 "shoesGeneration":1,"notes":[{"elapsedUs":0,"phase":"prepare","text":"…"}]}
```

- `id` is a UUID string.
- `chains` is innermost first: `[exit, group, outer group…]`, or `["DIRECT"]`.
- `inboundName` is the server's `name:` if set, otherwise a generated label.
- `shoesGeneration` is the config generation the flow was opened under. It increases on every successful reload.
- `notes` appears only with `connection_notes: true`.
- The snapshot wrapper is `{uploadTotal, downloadTotal, memory, connections}`. The totals include closed flows.

## Differences from mihomo that bite

- `/group` returns an array. There is no `GLOBAL`, and only rule mode exists.
- 404 for wrong methods (there's no 405), and 204 for deleting unknown connections.
- No process or GeoIP data. `rule` is always `Shoes`.
- Selection changes affect new flows only.
- Reloads come from file changes (5 s quiet debounce) or SIGHUP, never from the API. To detect one from the panel, watch for a higher `shoesGeneration`.
