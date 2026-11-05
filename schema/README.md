# shoes config schema

`shoes-config.v0.3.6.json` is a JSON Schema (draft 2020-12) for shoes config files, written by hand against [shoes](https://github.com/cfal/shoes) **v0.3.6**, the version pinned in `deploy/shoes-pins.env`. shoes publishes no schema of its own.

The panel's YAML editor uses it for completion, hover docs and inline hints, and shoes-admin embeds it (`include_str!` in `sidecar/src/http/config.rs`) and serves it at `GET /api/v1/config/schema`. Schema errors are only hints: `shoes check` decides, so the schema must never flag a config that shoes accepts.

## Where it came from

The schema follows the serde types in shoes' `src/config/` at tag `v0.3.6`:

- the entry dispatch in `types/groups.rs` (`Config::deserialize`);
- servers in `types/server.rs`, clients in `types/client.rs`, and rules and chains in `types/rules.rs`;
- `types/{dns,tun,transport,tls,wireguard,xhttp,vless,global,clash_api}.rs`;
- `src/certificates/mod.rs` for certificate sources, `src/rules/config.rs` for masks, and `src/rule_set/mod.rs` for rule-set files.

`specs/research/shoes-config-model.md` describes upstream master, which has moved on since v0.3.6. Where the two differ, v0.3.6 wins. In v0.3.6:

- the limits entry is `global_limits`, not `global_settings`;
- there's no `rule_source_group`; a `rule_group` holds either rules or rule-set files, and masks refer to it as `{rule_group: name}`;
- client groups list members in `client_proxies` (alias `client_proxy`), and `fallback` with `health_check` is a group type;
- there are no `hysteria2`, `tuic` or `sudoku_mask` clients.

## How it's built

- The root is `{"type": "array", "items": {"$ref": "#/$defs/entry"}}`, with `"x-shoes-version": "0.3.6"`.
- `entry` is a `oneOf` over the entry kinds. shoes has no `type` key at the top level and picks the kind from the first key present, in this order: `clash_api_address`/`clash_api_path`, `cache_file_path`, (`rule_set` is rejected), `global_limits`, `certificate_source`, `pem`, `client_group`, `rule_group`, `dns_group`, `device_name`/`device_fd` (TUN), then `address`/`addresses`/`path`/`protocol` (server). Each branch requires its key and excludes every earlier one with `not`, so at most one branch can match and `oneOf` is never ambiguous.
- Protocols (`serverProtocol`, `clientProtocol`) are tagged by `type`. The `type` enum includes every serde alias (`ss`, `socks5`, `ws`, `splithttp`, `forward`, `tuic`, `naive`, `noop`, `http+socks`, …). Each type adds its fields through `if`/`then`, so editors offer the right keys once `type` is set.
- Objects are closed (`additionalProperties: false`) only where shoes rejects unknown keys: `deny_unknown_fields` structs, the server entry's key whitelist, and hand-written visitors that error on unknown fields. Everywhere else they stay open because shoes ignores extra keys. Serde aliases (`rule`, `mask`, `client_chain`, `alpn_protocol`, `sni_targets`, …) are listed as properties next to the canonical key.
- Every property has a one-line `description` for hover. The contract test checks this.

A stale comment upstream: shoes' `src/config/types/server/tests.rs` says (above `test_shadowsocks_with_udp_enabled`) that serde can no longer deny unknown fields in a Shadowsocks server config. That is out of date at v0.3.6: the config deserializes through `ShadowsocksServerTemp` in `types/server.rs`, which is `#[serde(deny_unknown_fields)]`, so `shoes check` rejects an unknown key there. The schema keeps the `ss` protocol closed on purpose (the contract test's "unknown key in a closed protocol" case); don't open it because of that comment.

## What's typed loosely

These parts accept anything shoes might accept and leave the real check to `shoes check`:

- **Value formats:** addresses (`host:port`, port ranges), CIDRs, domain patterns, port-range strings, URLs, base64 keys and UUIDs are plain strings.
- **Ciphers:** Shadowsocks, Snell and VMess `cipher` are strings with `examples` for completion, not enums.
- **References:** names of client groups, rule groups, DNS groups, pem entries and certificate sources aren't resolved, and uniqueness and singletons (one `global_limits`, one `cache_file_path`) aren't checked.
- **Cross-field rules:** these are left out:
  - `quic_settings` being required with `transport: quic`;
  - `certificate_source` XOR `cert` + `key`;
  - url-test fields only on url-test groups and `default` only on selectors;
  - direct, WireGuard and XHTTP-H3 only at hop 0;
  - chain size limits;
  - hybrid key exchange groups vs vision;
  - a rule group mixing rules and files;
  - `native_cache_secs` only for `system` DNS.

  The one cross-field rule the schema does model: a server without `address`, `addresses` or `path` must be WireGuard.
- **Open objects** (shoes ignores unknown keys):
  - server protocols `http`, `socks`, `mixed`, `snell`, `vless`, `trojan`, `tls`, `anytls`, `websocket`, `portforward`, `hysteria2`, `tuicv5` and `naiveproxy`;
  - client protocols `direct`, `http`, `socks`, `vless`, `trojan`, `reality`, `websocket`, `portforward`, `anytls` and `naiveproxy`;
  - TLS, REALITY and WebSocket targets, QUIC settings, and `{chain: …}` and `{pool: …}` hop objects.

## Fixtures and the contract test

`fixtures/shoes-v0.3.6/` holds every `examples/*.yaml` from shoes at tag `v0.3.6` (54 files, all configs), copied unchanged, with shoes' MIT `LICENSE`. `frontend/src/schema/__tests__/schema.spec.ts` checks that:

- every fixture validates with no errors (Ajv 2020, `allErrors`);
- the fixture count holds and the schema's `x-shoes-version` matches `SHOES_VERSION`;
- configs that `shoes check` v0.3.6 rejects are rejected too, and an unknown key in an open protocol is still accepted;
- every property has a description.

Run it with `cd frontend && npx vitest run src/schema`. The sidecar test `schema_is_the_embedded_shoes_schema` (`sidecar/tests/http_config.rs`) checks that the route serves this file.

If a future release ships a YAML file in `examples/` that isn't a shoes config, add it to `SKIP` in the test with the reason. Don't delete it from the fixtures.

## Bumping shoes

When `SHOES_VERSION` in `deploy/shoes-pins.env` changes, update this directory in the same PR:

1. Replace the fixtures from the new tag:
   ```sh
   v=v0.3.7   # the new pin
   rm -r schema/fixtures/shoes-v*
   mkdir -p schema/fixtures/shoes-$v
   for f in $(git -C ~/VibeCode/shoes ls-tree --name-only $v examples/ | grep -E '\.ya?ml$'); do
     git -C ~/VibeCode/shoes show $v:$f > schema/fixtures/shoes-$v/$(basename $f)
   done
   git -C ~/VibeCode/shoes show $v:LICENSE > schema/fixtures/shoes-$v/LICENSE
   ```
2. Rename the schema to `shoes-config.v<version>.json` and set `x-shoes-version` and `$id`. Then update the `include_str!` path in `sidecar/src/http/config.rs`, `SCHEMA_VERSION` in `sidecar/src/panel_config/mod.rs`, the version asserted in `sidecar/tests/http_config.rs`, and the fixture count in the frontend test.
3. Diff `src/config/` between the old and new tags (`git -C ~/VibeCode/shoes diff v0.3.6 $v -- src/config src/certificates src/rules src/rule_set`) and edit the schema to match: new entry kinds, protocols, fields, aliases and `deny_unknown_fields` changes.
4. Run the contract test until every fixture validates. Check the negative cases still fail with the new binary's `shoes check`.
