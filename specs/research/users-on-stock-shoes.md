# Users on stock shoes: the spike

The first task of milestone 4 ([24](../24-deep-integration.md) §6): can the hub give each user their own traffic numbers, limits and a way to cut them off, with stock shoes? Run on 2026-11-24.

- **Sources:**
  - shoes `v0.3.8` (the pinned version; the same commit as upstream master that day), read from the `upstream` remote. `path:line` means that tree.
  - The released `shoes-aarch64-unknown-linux-musl` 0.3.8 binary, run in an Alpine container by the lab in [`users-spike/`](users-spike/).
- **The lab:** `gen.py` writes a server with every placement from 24 §6 and a client with a SOCKS inbound per user and placement; `sample.py` reads `/connections` as the hub would and attributes bytes by where a connection arrived; `run.sh` drives the three experiments 24 §6 asks for. Run it with:
  ```sh
  container run --rm --init -v <dir-with-shoes>:/shoes -v $PWD/specs/research/users-spike:/lab -v <out>:/out \
    alpine:3 sh -c 'apk add --no-cache python3 curl openssl && sh /lab/run.sh /shoes/shoes /lab /out'
  ```
- **Limits of the lab:** everything ran over loopback in one container, with VLESS inside each placement and TCP only. QUIC protocols (Hysteria2, TUIC), UDP flows, real network delay and memory use per listener were **not measured**; what this note says about them comes from the source and shoes' docs, and is marked.

## Summary

| Question | Answer |
|---|---|
| Does shoes know users? | No. `/connections` has no user field, and only AnyTLS and NaiveProxy take a user list. |
| Can a connection be tied to a user anyway? | Yes, by where it arrived: a listener of the user's own, or a per-user WebSocket path or TLS server name on a shared port. On a shared port each target needs its own rules, or its connections report the listener's scope. A user list can't be told apart. |
| Are the byte counts right? | For long connections, yes. Connections shorter than the sampling interval are mostly or wholly missed: a 0.5 s download was counted at 13–31% with a 1 s interval and 25–66% at 250 ms, the fastest shoes allows. The host's total is always exact. |
| What does a reload cost? | 22–60 ms with 50 to 500 listeners, and open connections survive it. But every TCP connection accepted before the reload is cancelled when `reload_grace_secs` runs out (300 s by default), and QUIC, WireGuard and TUN sessions drop at once (docs, not measured). |
| Can a user be cut off? | Yes, at once: remove their entry or target, reload, and close their open connections through the controller. |
| Is upstream work needed? | Not to ship users, expiry and usage that is right for long connections. It is needed for quotas a user can't dodge: shoes should keep byte totals per listener and scope across closed connections (24 §10, U1). |

## 1. Identity and attribution

**shoes has no users.** A connection's metadata is `network`, `type`, the source and destination, `host`, `sniffHost`, `sniffProtocol`, `dnsMode`, `inboundName` and a few more (`FlowMetadata`, `src/control/flows.rs:56`); nothing names who authenticated. `notes`, new since 24 was written, are timing notes about a connection's setup (`src/control/connection_notes.rs`), not identity. Only AnyTLS and NaiveProxy servers take `users:` (`src/config/types/server.rs:832`, `:885`); every other protocol has one credential per listener or target.

**What a connection does carry** is the listener's name (`metadata.inboundName`) and, at the start of `rulePayload`, the scope of the rule that matched it: `"<inbound> (<scope>): …"` (`flows.rs:195`). Scopes are `root`, `root/tls/<sni>`, `root/reality/<sni>`, `root/shadowtls/<sni>`, `root/websocket/<index>`, `…/xhttp` and `…/sudoku_mask`, nested as the protocols are (`src/control/rules.rs:95-166`).

**Measured**, with users 1 and 2 downloading at the same time through each placement:

| Placement | Server config | A connection reports | Told apart? |
|---|---|---|---|
| Dedicated | one listener per user, `name: ded.u<i>` | `inboundName: ded.u1`, scope `root` | Yes |
| Shared, per-user path | one `ws` listener, a target per user with `matching_path` **and `override_rules`** | scope `root/websocket/0`, `root/websocket/1` | Yes |
| Shared, per-user SNI | one `tls` listener, a `tls_targets` entry per user **with `override_rules`** | scope `root/tls/u1.lab.test`, … | Yes |
| Shared path or SNI, targets inheriting the listener's rules | as above without `override_rules` | scope `root` for every user | **No** |
| Shared, user list | AnyTLS `users:` | scope `root` | No |

**Inherited rules don't carry a target's scope.** 24 §6 asked to confirm scopes "including inherited rules": they fail. `/rules` lists an inherited rule under each target's scope with `inherited: true`, but shoes projects those onto a copy that it drops ("Project inherited contexts without rebuilding shared routing pools or counters", `rules.rs:73`), so the running connection keeps the listener's `root` context. A shared placement must write the listener's rules again on every user's target as `override_rules`.

**A WebSocket target's scope is its position in the list.** Removing a user shifts every later index. Each connection carries `shoesGeneration`, so the hub must keep, for every generation still draining, which index was which user, or never reorder and never reuse a position within a generation.

**A VLESS `user_id` must be a version 4 UUID** (`src/uuid_util.rs:37-41`: "UUID is not version 4"). Credentials derived from a user's secret (24 §6, `HMAC(user_secret, template_id)`) must set the version and variant bits; the lab's first run failed on a version 5 UUID.

## 2. How right the counts are

**How shoes counts.** A flow's `upload` and `download` are readable only while it is open. When it closes, its totals are added to two process-wide sums (`closed_upload`, `closed_download`, `flows.rs:296-303`), which is why `uploadTotal` and `downloadTotal` in every snapshot are exact, and nothing else about the flow is kept. The `/connections` stream sends a snapshot every `interval` milliseconds, 250 at the least (`src/clash_api/streams.rs:172`). shoes logs no byte counts when a connection closes. So a sampler sees a connection's bytes as of the last snapshot that held it, and never sees a connection that opened and closed between two snapshots.

**Measured.** Users 1 and 2 ran the same workload at once; the table gives the share of the true bytes (curl's own count, which matched shoes' exact total to the byte) that the sampler attributed to the two users together.

| Workload | Interval | Dedicated | Per-user path | Per-user SNI | User list (not attributed) |
|---|---|---|---|---|---|
| One 100 MiB download at 10 MiB/s | 1 s | 100% | 100% | 100% | 94% |
| | 250 ms | 100% | 100% | 100% | 98% |
| 300 downloads of 10 KiB, one after another, a few ms each | 1 s | 0% | 0% | 0% | 0% |
| | 250 ms | 0% | 0% | 0.2% | 0% |
| 100 downloads of 50 KiB at 100 KiB/s (about 0.5 s each), 4 at a time | 1 s | 17.5% | 12.5% | 31% | 0% |
| | 250 ms | 42% | 25% | 66% | 0% |

- **The split between users is right whenever bytes are seen**: each user's own share was within a few points of the other's in every row.
- **Long connections are counted in full.** The loss is what a connection moved after its last snapshot, at most one interval of its throughput. Over loopback the server had already buffered the whole file ahead of the throttled client, so the 100% here is the best case; the AnyTLS column (94%, 98%) shows the loss when it doesn't.
- **Short connections are missed**, and a faster interval only halves the loss. A page load is many short connections; a video or a download is a few long ones. So real usage will read low by an amount that depends on what the user does, and a user who splits a transfer into connections shorter than 250 ms (3 MB each at 100 Mbit/s) is not counted at all.
- **The host's total is exact,** so the hub always knows how much it failed to attribute: the growth of `uploadTotal` and `downloadTotal`, less the growth it attributed.

**What this means.** Snapshot counting is good enough to show usage and to stop an ordinary user near their quota. It is not good enough to promise that a quota can't be dodged. That is the condition 24 §10 sets for upstream contribution U1.

## 3. Reload and cutting a user off

**Measured**, adding one dedicated listener and sending SIGHUP while three slow downloads ran (one per placement):

| Listeners | `reload_grace_secs` | SIGHUP to "Servers ready" | Downloads alive after 1 s | After 10 s |
|---|---|---|---|---|
| 50 | 300 (default) | 29 ms | 3 of 3 | 3 of 3 |
| 500 | 300 (default) | 60 ms | 3 of 3 | 3 of 3 |
| 50 | 5 | 27 ms | 3 of 3 | 0 of 3 |

- **A reload is cheap** and doesn't interrupt TCP connections when it happens. Unchanged TCP listen addresses keep their sockets (docs, `operations/reload.md`).
- **But every reload starts a countdown for every open TCP connection.** Connections accepted before a reload belong to the old generation, and when `reload_grace_secs` runs out shoes cancels all that are left ("Reload grace expired; cancelling N connections", `src/listener_tasks.rs:135-160`). With the default, adding or removing one user cuts every user's long download, call or SSH session five minutes later. The limit is 86400 s (`src/config/types/global.rs`).
- **QUIC, WireGuard and TUN services stop and restart on every reload**, and their sessions are not migrated (docs; **not measured**). Each user change would drop every Hysteria2 and TUIC user at once (24 §10, U3).
- **Closing a connection through the controller is immediate**: `DELETE /connections/<id>` (`src/clash_api/router.rs:314`) ended all three downloads within the second. An old-generation connection keeps running under the config it was accepted with, so removing a user's entry and reloading does not stop what they have open; the hub must also close their connections.

**What this means.**

- User changes must be batched, as 24 §4 already says, and a hub with users should set `reload_grace_secs` high (hours), since cutting a user off doesn't depend on it.
- Cutting a user off is three steps: take their entry or target out of the config, apply, and close their open connections by `inboundName` and scope.
- Expiry is exact. A quota is enforced one sampling interval and one apply late, plus whatever §2 didn't count.

## 4. Which placements to build

| Placement | Attribution | Cost | Verdict |
|---|---|---|---|
| **Dedicated** (a listener per user) | By `inboundName`; works for every protocol, Reality included | One port per user; 500 listeners reload in 60 ms; firewall and port-range work for the operator | **Build first.** It covers the preset most people use (VLESS + Reality), and it is the only way for QUIC protocols. |
| **Shared, per-user path** (WebSocket targets) | By scope index, with `override_rules` on every target and the index kept per generation | One port; works behind a CDN | **Build second**, for TLS + WebSocket setups. |
| **Shared, per-user SNI** | By scope SNI, with `override_rules` | One port, a wildcard certificate and DNS; not for Reality | Build only if asked for. |
| **Shared, user list** (AnyTLS, NaiveProxy) | None | — | Offer without usage or quotas, or not at all. |

## 5. The case for upstream U1

shoes already keeps what is needed in one place: `FlowGuard`'s `Drop` adds a closed flow's totals to the process-wide sums (`flows.rs:296-303`), and every flow knows its `inbound` and `scope` (`FlowContext`, `flows.rs:35`). Keeping those sums per `(inbound, scope)` as well, and sending them with the snapshot or from a route of their own, would make per-user totals exact for every placement that §1 can tell apart, short connections included, and would survive nothing more than the process does today. It adds one map insert per closed flow.

A second, larger change would let user lists be told apart: naming the authenticated user of an AnyTLS or NaiveProxy connection in its metadata. Nothing in milestone 4 needs it.

**Tried.** The change is written on a branch of shoes (`feat/scope-totals`, off upstream master): each `/connections` snapshot gains `shoesScopeTotals`, a list of `{inbound, scope, upload, download}` that counts open and closed connections, bounded at 16,384 scopes. The same lab against that build (`COUNTS_ONLY=1`, natively on macOS), with `sample.py` reading the new field beside its sampling:

| Workload | Sampled at 1 s | From `shoesScopeTotals`, each user |
|---|---|---|
| One 100 MiB download | 99.7–99.9% | 100.00% |
| 300 downloads of 10 KiB | 0–0.2% | 100.00% |
| 100 downloads of 50 KiB, about 0.5 s each | 17.5–20% | 100.00% |

The same for the dedicated, per-path and per-SNI placements. The user list still reports one scope for everyone.

The hub would use the per-scope totals when shoes offers them and fall back to snapshots when it doesn't, as the panel already detects features. Nothing should be opened upstream before the owner agrees to it (24 §10).

## 6. Not answered here

- Hysteria2 and TUIC in the dedicated placement: attribution should work the same way (one registry for every flow), and the session loss on reload is documented, but neither was run.
- UDP flows, and how long an idle UDP flow stays in the snapshot.
- Memory and file descriptors per listener at hundreds of dedicated listeners.
- Counting over a real network path, where a connection lives longer than over loopback and more of it is seen.
