# shoes controller (Clash API) reference

What the panel talks to. Source of truth: `src/clash_api/{mod,render,streams,ws,metrics,logs,memory}.rs`, `src/connection_registry.rs`, `src/outbound_stats.rs` in [shoes](https://github.com/AYastrebov/shoes), and `docs/specs/2026-09-09-clash-api.md` there. Checked against shoes 0.5.2 (`d6e18b0`). TypeScript types live in `frontend/src/types/api.ts`.

The controller is built with the `clash-api` Cargo feature. It only runs when the config has a block like this:

```yaml
- clash_api:
    listen: 127.0.0.1:9090
    secret: "change-me"          # required unless listen is loopback
    allow_origins: ["https://panel.example.com"]
```

## Transport

- HTTP/1.1 only, no TLS. Put a reverse proxy in front for HTTPS.
- Trailing slashes and empty path segments are ignored.
- Path segments are percent-decoded. Use `encodeURIComponent(name)` for proxy names.
- Request bodies are capped at 64 KiB. Only `PATCH /configs` reads one.

## Auth

- When `secret` is set, every non-OPTIONS request needs `Authorization: Bearer <secret>`. The prefix is case-sensitive and takes exactly one space.
- WebSocket handshakes may use `?token=<secret>` instead. **`?token=` is ignored on plain GETs**, so chunked streams need the header.
- A failure returns 401 `{"message":"Unauthorized"}`.

## CORS and the browser guard

`allow_origins` is matched exactly against the `Origin` header. The `Access-Control-Allow-Origin` header the controller sends:

| secret | allow_origins | ACAO |
|---|---|---|
| set | empty | `*` |
| set | listed | the request's Origin if it is listed, otherwise none |
| unset | empty | none, ever |
| unset | listed | the request's Origin if it is listed, otherwise none |

- `OPTIONS` on any path returns 204 with the CORS headers and no auth check.
- **When there is no secret**, every request (preflight included) must also pass a browser guard:
  - The Host header must be localhost, a loopback IP, or the listen IP.
  - If an Origin header is present, it must be listed or equal `http://<Host>`.
  - Failing the guard returns 403 `{"message":"Forbidden"}` with no CORS headers.

**For the panel:** if it runs on a different origin than the controller, set a secret. Then either leave `allow_origins` empty (ACAO becomes `*`) or list the panel's origin.

## Errors

Every error body is `{ "message": string }`.

| Status | When |
|---|---|
| 400 | `unknown level` on `/logs`, or a bad WebSocket handshake |
| 401 | auth |
| 403 | the browser guard |
| 404 | `proxy not found`, `connection not found`, or `Not Found` for unknown prefixes such as `/providers`, `/dns`, `/ui`, `/restart` |
| 405 | `Method Not Allowed` on a known prefix: `PUT /configs`, `PUT`/`DELETE /proxies/{n}`, `GET /proxies/{n}/delay`, `GET /group/{n}/delay` |

Proxy selection and delay tests are **not implemented** in shoes yet. They return 405, not 404.

## Streams

`/traffic`, `/memory`, `/logs` and `/connections` stream.

- **WebSocket** (`Upgrade: websocket`):
  - Each text frame is one JSON object.
  - The server replies to ping with pong.
  - Close code 1001 means the controller stopped or restarted, which happens on a reload that changes listen or secret.
  - On log-ring lag the socket is dropped without a close frame.
- **Chunked** (a plain GET): the body is NDJSON with one object per line.
- Periodic streams send their **first frame immediately**.

## Routes

| Route | Kind | Shape |
|---|---|---|
| `GET /` | JSON | `{ hello: "shoes" }` |
| `GET /version` | JSON | `{ version: "0.5.2", meta: true }` |
| `GET /configs` | JSON | `port`, `socks-port` and `mixed-port` (from the first listener of each kind); `log-level`; `tun.enable`. Everything else is a constant: `mode: "rule"`, `allow-lan: true`, `ipv6: true`. |
| `PATCH /configs` | 204 | Accepted and ignored |
| `GET /proxies` | JSON | `{ proxies: Record<name, Proxy> }`: every leaf outbound, every group, and a synthetic `GLOBAL` |
| `GET /group` | JSON | `{ proxies: … }` with groups and GLOBAL only. The key is still `proxies`. |
| `GET /proxies/{n}`, `GET /group/{n}` | JSON | One `Proxy` (looked up in the full map), or 404 |
| `GET /rules` | JSON | `{ rules: [{ type, payload, proxy, size: -1 }] }` |
| `GET /traffic` | stream, 1 s | `{ up, down }`: **bytes since the previous frame**, not a cumulative total. The first frame is always `{0,0}`. |
| `GET /memory` | stream, 1 s | `{ inuse, oslimit: 0 }`: inuse is process RSS, or 0 on OSes other than Linux and macOS |
| `GET /logs?level=` | stream, event-driven | `{ type, payload }`. A backlog of up to 512 lines comes first, then live lines. `level` is silent, error, warning, info, debug or trace (trace is the same as debug). |
| `GET /connections` | JSON snapshot; stream on upgrade or with `?interval=ms` (default 1000, clamped to 100–60000) | `{ downloadTotal, uploadTotal, connections, memory, untracked }`. Each frame is a full snapshot, not a diff. |
| `DELETE /connections` | 204 | Close all |
| `DELETE /connections/{id}` | 204 / 404 | Close one. The entry stays listed until its task exits. |
| `GET /metrics` | text | Prometheus exposition, same auth |

### Proxy

- **Leaf:**
  - Fields: `{ name, type, udp, alive: true, history: [], extra: {}, upload, download }`.
  - `type` is one of Direct, Http, Socks5, Shadowsocks, Snell, Vless (including Reality), Trojan, Mieru, TLS, ShadowTLS, Vmess, WebSocket, HTTPUpgrade, PortForward, AnyTLS, NaiveProxy, WireGuard, AmneziaWG, Hysteria2, Tuic, Unknown. Unmapped names pass through verbatim.
  - `upload`/`download` are measured at the outbound since start.
- **Group:**
  - Fields: `{ name, type: "LoadBalance" | "Selector", now, all, udp, alive, history }`.
  - Configured groups are always `LoadBalance` with `now: ""`.
  - `GLOBAL` is a `Selector` whose `all` lists leaves only, sorted.
- Tell them apart by `'all' in p`.

### Rule

- `type` is one of `DomainSuffix | IPCIDR | IPCIDR6 | Match | RuleSet`.
- `payload` is `""` for Match. For RuleSet it reads `"<n> masks[, sets: a,b]"`.
- `proxy` is a group name, an exit outbound, `"chain"`, or `"REJECT"`.
- The lists from all listeners are concatenated in listener start order.

### Connection

```jsonc
{
  "id": "48213",                       // decimal u64, monotonic
  "metadata": {
    "network": "tcp",                  // or "udp"
    "type": "socks5",                  // lowercase protocol half of inboundName
    "sourceIP": "192.168.1.20", "sourcePort": "51344",
    "destinationIP": "",               // only when the destination was an IP literal
    "destinationPort": "443",
    "host": "www.example.com",         // sniffed or requested host
    "inboundName": "socks5@0.0.0.0:1080",  // "tun" for TUN
    "dnsMode": "normal", "processPath": "", "specialProxy": ""  // constants
  },
  "upload": 5120, "download": 88211,   // client edge
  "start": "2026-10-12T11:52:01Z",     // second precision
  "chains": ["eu-1", "eu"],            // [exit, group?]; [] until routed
  "rule": "DomainSuffix", "rulePayload": "example.com"
}
```

There is no `inboundUser`. shoes doesn't record users yet; see the shoes spec `2026-10-12-multi-user-and-per-user-stats.md`.

### Log payload

The format is `` `${category}[${tag}]: [${localIsoTsMs} ${LEVEL} ${target}] ${message}` ``.

- `category` is one of inbound, outbound, dns, router, runtime.
- `tag` is empty except for runtime.
- There is no separate time field. `utils/logs.ts#parseLogFrame` recovers it from the payload.

### Metrics

| Metric | Labels |
|---|---|
| `shoes_build_info` | `version` |
| `shoes_connections_active` | none |
| `shoes_connections_total` | none |
| `shoes_connections_untracked_total` | none |
| `shoes_bytes_total` | `direction` |
| `shoes_inbound_connections_active` | `inbound` |
| `shoes_inbound_connections_total` | `inbound` |
| `shoes_inbound_bytes_total` | `inbound`, `direction` |
| `shoes_outbound_connections_active` | `outbound` |
| `shoes_outbound_bytes_total` | `outbound`, `direction` |

- `shoes_inbound_bytes_total` is folded only when a connection closes.
- `/metrics` is the only place that lists **idle** listeners and per-listener lifetime totals. `/connections` shows only listeners with open connections.

## Differences from mihomo that bite

- `metadata.type` is lowercase.
- The log payload carries the full formatted line.
- `/traffic` has no `upTotal`/`downTotal`.
- `start` has no sub-second precision.
- Groups are never Selector/URLTest/Fallback.
- There are no `/providers/*` routes.
- CORS is stricter: mihomo always sends `*`.
