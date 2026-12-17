//! What an apply does to the running shoes: nothing, a reload, or a restart,
//! and which listeners a reload would drop.

use std::collections::{BTreeMap, BTreeSet};

use saphyr::{MarkedYamlOwned, ScalarOwned, YamlDataOwned};
use serde_json::Value;

use super::managed::{load_unresolved, resolve_scalar};
use super::render::rendered_hash;
use super::{Impact, ImpactKind};
use crate::user_listeners::split_name;

/// Keys under any `fake_ip` mapping that shoes reads only at startup.
const FAKE_IP_RESTART_KEYS: &[&str] = &["ipv4_range", "ipv6_range", "max_entries", "state_file"];
/// Keys on TUN entries (`device_name` or `device_fd`) that shoes reads only at
/// startup. `auto_route` turning on or off is "enabling managed TUN requires a
/// restart" (src/desktop/mod.rs:39-45 at v0.3.7) or a topology change.
const TUN_RESTART_KEYS: &[&str] = &[
    "auto_route",
    "auto_redirect",
    "addresses",
    "route_address",
    "route_exclude_address",
    "linux",
];
/// What a managed TUN (`auto_route: true`) compares on reload: the keys its
/// `Spec` is built from (src/desktop/linux/spec.rs:15-27 and :171-184 at
/// v0.3.7); any change is "managed TUN topology changes require a restart"
/// (src/desktop/linux/mod.rs:184-190). `address`, `netmask` and the entry's
/// `name` aren't in it (a managed TUN refuses the first two).
const MANAGED_TUN_RESTART_KEYS: &[&str] = &[
    "device_name",
    "addresses",
    "mtu",
    "segmentation_offload",
    "route_address",
    "route_exclude_address",
    "bootstrap_dns",
    "auto_redirect",
    "auto_dns",
    "dns_hijack",
    "icmp_enabled",
    "linux",
];
/// The selection cache's entry key. shoes refuses a reload that adds, changes
/// or removes it: "controller listeners, credentials, origins, and
/// cache_file_path require a restart" (src/control/runtime.rs:200 at
/// v0.3.7), and "enabling controller or cache_file_path requires a restart"
/// (src/process.rs:197). It's a singleton, so it needs no identity.
const CACHE_FILE_KEY: &str = "cache_file_path";
/// The global settings entry, under its name and its old one
/// (src/config/types/groups.rs:712-724 at v0.3.7), and its key shoes reads only at
/// startup: "changing rule_cache_dir requires a restart" (src/process.rs:64-70),
/// whether it's added, changed or removed. One per config, so no identity.
const GLOBAL_KEYS: &[&str] = &["global_settings", "global_limits"];
const RULE_CACHE_DIR_KEY: &str = "rule_cache_dir";
/// The global setting a running WireGuard listener can't change.
const WIREGUARD_BUFFER_KEY: &str = "wireguard_socket_buffer";
/// Protocol types that run on QUIC/UDP, which a reload cannot carry over.
const DROPPING_TYPES: &[&str] = &["hysteria2", "hy2", "tuic", "tuicv5"];

/// The top-level items, with scalars read as shoes reads them.
fn entries(text: &str) -> Vec<MarkedYamlOwned> {
    let Ok(docs) = load_unresolved::<MarkedYamlOwned>(text) else {
        return Vec::new();
    };
    match docs.into_iter().next().map(|d| d.data) {
        Some(YamlDataOwned::Sequence(items)) => items,
        _ => Vec::new(),
    }
}

/// A scalar as shoes reads it; `None` for null, containers and what shoes
/// would refuse.
fn resolved(node: &MarkedYamlOwned) -> Option<Value> {
    match &node.data {
        YamlDataOwned::Representation(v, style, tag) => {
            resolve_scalar(v, *style, tag.as_ref()).ok()
        }
        YamlDataOwned::Value(ScalarOwned::String(s)) => Some(Value::String(s.clone())),
        _ => None,
    }
}

fn scalar(node: &MarkedYamlOwned) -> Option<String> {
    match resolved(node)? {
        Value::String(s) => Some(s),
        Value::Null => None,
        other => Some(other.to_string()),
    }
}

fn get<'a>(node: &'a MarkedYamlOwned, key: &str) -> Option<&'a MarkedYamlOwned> {
    let YamlDataOwned::Mapping(map) = &node.data else {
        return None;
    };
    map.iter()
        .find(|(k, _)| scalar(k).as_deref() == Some(key))
        .map(|(_, v)| v)
}

/// A stable text form of a node, for comparing values.
fn canon(node: &MarkedYamlOwned) -> String {
    match &node.data {
        YamlDataOwned::Sequence(items) => {
            let parts: Vec<String> = items.iter().map(canon).collect();
            format!("[{}]", parts.join(","))
        }
        YamlDataOwned::Mapping(map) => {
            let mut parts: Vec<String> = map
                .iter()
                .map(|(k, v)| format!("{}:{}", canon(k), canon(v)))
                .collect();
            parts.sort();
            format!("{{{}}}", parts.join(","))
        }
        // JSON text tells the string "0123" from the number 123.
        _ => match (resolved(node), &node.data) {
            (Some(Value::Null), _) => "~".to_string(),
            (Some(v), _) => v.to_string(),
            // Readable to shoes but not to JSON (`.inf`): compare the text.
            (None, YamlDataOwned::Representation(v, _, tag)) => match tag {
                Some(tag) => format!("raw:{tag} {v}"),
                None => format!("raw:{v}"),
            },
            (None, YamlDataOwned::Tagged(tag, inner)) => format!("{tag} {}", canon(inner)),
            (None, _) => "~".to_string(),
        },
    }
}

fn is_tun(entry: &MarkedYamlOwned) -> bool {
    get(entry, "device_name").is_some() || get(entry, "device_fd").is_some()
}

fn label(entry: &MarkedYamlOwned, index: usize) -> String {
    let first_address = || match &get(entry, "addresses")?.data {
        YamlDataOwned::Sequence(items) => items.first().and_then(scalar),
        _ => None,
    };
    get(entry, "name")
        .and_then(scalar)
        // A user's copy goes by the name of the listener.
        .map(|n| split_name(&n).map_or(n.clone(), |(base, _)| base.to_owned()))
        .or_else(|| get(entry, "address").and_then(scalar))
        .or_else(first_address)
        .or_else(|| get(entry, "device_name").and_then(scalar))
        .unwrap_or_else(|| format!("config[{index}]"))
}

fn drops(entry: &MarkedYamlOwned) -> bool {
    if get(entry, "transport").and_then(scalar).as_deref() == Some("quic") {
        return true;
    }
    if is_tun(entry) {
        return true;
    }
    protocol_type(entry).is_some_and(|t| DROPPING_TYPES.contains(&t.as_str()))
}

fn protocol_type(entry: &MarkedYamlOwned) -> Option<String> {
    let p = get(entry, "protocol")?;
    match &p.data {
        YamlDataOwned::Mapping(_) => get(p, "type").and_then(scalar),
        _ => scalar(p),
    }
}

fn is_wireguard(entry: &MarkedYamlOwned) -> bool {
    protocol_type(entry).as_deref() == Some("wireguard")
}

/// What of a WireGuard listener a reload can't change while it runs: all but
/// its peers, name, rules, DNS and sniffing (`EndpointRuntime::can_become` in
/// src/wireguard/reload.rs at
/// panel-0.3.8-6). `None` when it never survives one.
fn wireguard_device(entry: &MarkedYamlOwned) -> Option<String> {
    let p = get(entry, "protocol").filter(|_| is_wireguard(entry))?;
    let YamlDataOwned::Mapping(map) = &p.data else {
        return None;
    };
    if get(p, "peer_client_chain").is_some() {
        return None;
    }
    let mut parts: Vec<String> = map
        .iter()
        .filter(|(k, _)| scalar(k).as_deref() != Some("peers"))
        .map(|(k, v)| format!("{}:{}", canon(k), canon(v)))
        .collect();
    parts.sort();
    for key in ["address", "addresses", "bind_interface"] {
        parts.push(get(entry, key).map_or_else(String::new, canon));
    }
    Some(parts.join("\n"))
}

/// The WireGuard socket buffer of the global settings in `text`.
fn wireguard_buffer(text: &str) -> Option<String> {
    let entries = entries(text);
    let mut globals = entries
        .iter()
        .flat_map(|e| GLOBAL_KEYS.iter().filter_map(|key| get(e, key)));
    globals.find_map(|g| get(g, WIREGUARD_BUFFER_KEY).map(canon))
}

/// Record every `fake_ip` mapping's startup-only keys, wherever it sits.
fn walk_fake_ip(node: &MarkedYamlOwned, path: &str, out: &mut BTreeMap<String, String>) {
    match &node.data {
        YamlDataOwned::Mapping(map) => {
            for (k, v) in map {
                let name = scalar(k).unwrap_or_default();
                let child = format!("{path}.{name}");
                if name == "fake_ip"
                    && let YamlDataOwned::Mapping(inner) = &v.data
                {
                    for (ik, iv) in inner {
                        let key = scalar(ik).unwrap_or_default();
                        if FAKE_IP_RESTART_KEYS.contains(&key.as_str()) {
                            out.insert(format!("{child}.{key}"), canon(iv));
                        }
                    }
                }
                walk_fake_ip(v, &child, out);
            }
        }
        YamlDataOwned::Sequence(items) => {
            for (i, v) in items.iter().enumerate() {
                walk_fake_ip(v, &format!("{path}[{i}]"), out);
            }
        }
        _ => {}
    }
}

/// An entry's identity, for keying its startup-only fields: a TUN entry by
/// its device, any other by its `name`, `address` or `dns_group`. `None`
/// when it has none, and the entry is keyed by its index.
fn identity(entry: &MarkedYamlOwned) -> Option<String> {
    let field = |key: &str| {
        get(entry, key)
            .and_then(scalar)
            .map(|v| format!("{key}={v}"))
    };
    if is_tun(entry) {
        field("device_name").or_else(|| field("device_fd"))
    } else {
        field("name")
            .or_else(|| field("address"))
            .or_else(|| field("dns_group"))
    }
}

/// The startup-only values of every entry, keyed by the entry's identity so
/// inserting or moving another entry doesn't count as changing them. An
/// identity two entries share falls back to the index for both.
fn restart_values(text: &str) -> BTreeMap<String, String> {
    let entries = entries(text);
    let ids: Vec<Option<String>> = entries.iter().map(identity).collect();
    let mut seen = BTreeMap::new();
    for id in ids.iter().flatten() {
        *seen.entry(id.clone()).or_insert(0) += 1;
    }
    let mut out = BTreeMap::new();
    for (i, entry) in entries.iter().enumerate() {
        let key = match &ids[i] {
            Some(id) if seen[id] == 1 => format!("[{id}]"),
            _ => format!("[{i}]"),
        };
        walk_fake_ip(entry, &key, &mut out);
        if let Some(v) = get(entry, CACHE_FILE_KEY) {
            out.insert(format!("[{CACHE_FILE_KEY}]"), canon(v));
        }
        for global in GLOBAL_KEYS {
            if let Some(v) = get(entry, global).and_then(|g| get(g, RULE_CACHE_DIR_KEY)) {
                out.insert(format!("[{RULE_CACHE_DIR_KEY}]"), canon(v));
            }
        }
        if is_tun(entry) {
            // With `auto_route` on either side its own value differs, or it's
            // on both and these are compared on both.
            let managed = get(entry, "auto_route").and_then(resolved) == Some(Value::Bool(true));
            let keys = TUN_RESTART_KEYS.iter().chain(
                managed
                    .then_some(MANAGED_TUN_RESTART_KEYS)
                    .into_iter()
                    .flatten(),
            );
            for name in keys {
                if let Some(v) = get(entry, name) {
                    out.insert(format!("{key}.{name}"), canon(v));
                }
            }
        }
    }
    out
}

/// The `path_permissions` of every Unix socket listener, by its `path` as
/// written. shoes keeps a listener's socket through a reload when its path
/// stays, and refuses one that changes its permissions: "changing
/// path_permissions for PATH requires a restart" (src/tcp/tcp_server/unix.rs
/// at panel-0.3.8-6). A new path takes them on a reload. shoes compares
/// canonical paths, so two spellings of one socket aren't caught here.
fn socket_permissions(text: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for entry in entries(text).iter().filter(|e| !is_wireguard(e)) {
        if let Some(path) = get(entry, "path").and_then(scalar) {
            let value = get(entry, "path_permissions").map_or_else(String::new, permissions);
            out.insert(path, value);
        }
    }
    out
}

/// A `path_permissions` mapping as shoes resolves it
/// (src/config/types/path_permissions.rs): a numeric ID is the same as an
/// integer or a decimal string, a mode is its octal value, and `{}` is none.
/// Names aren't looked up, so a name and its ID count as different.
fn permissions(node: &MarkedYamlOwned) -> String {
    if !matches!(node.data, YamlDataOwned::Mapping(_)) {
        return canon(node);
    }
    let id = |key: &str| match get(node, key).map(|v| (resolved(v), v)) {
        None => String::new(),
        Some((Some(Value::Number(n)), _)) => n.to_string(),
        Some((Some(Value::String(s)), _)) => match s.parse::<u64>() {
            Ok(n) if s.bytes().all(|b| b.is_ascii_digit()) => n.to_string(),
            _ => format!("name:{s}"),
        },
        Some((_, v)) => canon(v),
    };
    let mode = match get(node, "mode").map(|v| (resolved(v), v)) {
        None => String::new(),
        Some((Some(Value::String(s)), _)) => {
            u32::from_str_radix(&s, 8).map_or(format!("raw:{s}"), |m| format!("{m:o}"))
        }
        Some((_, v)) => canon(v),
    };
    let parts = [id("user"), id("group"), mode];
    if parts.iter().all(String::is_empty) {
        String::new()
    } else {
        parts.join("|")
    }
}

/// Whether a Unix socket listener in both texts has other permissions.
fn permissions_changed(old: &str, new: &str) -> bool {
    let new = socket_permissions(new);
    socket_permissions(old)
        .iter()
        .any(|(path, value)| new.get(path).is_some_and(|v| v != value))
}

/// Adds the listeners of `text` that drop their sessions. A WireGuard listener
/// keeps them when `kept` has its device.
fn dropped_labels(text: &str, kept: &BTreeSet<String>, out: &mut BTreeSet<String>) {
    for (i, entry) in entries(text).iter().enumerate() {
        let dropped = if is_wireguard(entry) {
            wireguard_device(entry).is_none_or(|d| !kept.contains(&d))
        } else {
            drops(entry)
        };
        if dropped {
            out.insert(label(entry, i));
        }
    }
}

/// Classify a change from `old_rendered` to `new_rendered`.
///
/// `main_yaml` is the user's main config, whose listeners a reload would also
/// drop. Text that does not parse counts as having no entries.
pub fn impact(old_rendered: &str, new_rendered: &str, main_yaml: &str) -> Impact {
    if rendered_hash(old_rendered) == rendered_hash(new_rendered) {
        return Impact {
            kind: ImpactKind::None,
            dropped: Vec::new(),
            downloads: false,
        };
    }
    let kind = if restart_values(old_rendered) != restart_values(new_rendered)
        || permissions_changed(old_rendered, new_rendered)
    {
        ImpactKind::Restart
    } else {
        ImpactKind::Reload
    };
    // The WireGuard listeners a reload leaves running.
    let mut kept = BTreeSet::new();
    if kind == ImpactKind::Reload
        && wireguard_buffer(old_rendered) == wireguard_buffer(new_rendered)
    {
        for text in [new_rendered, main_yaml] {
            kept.extend(entries(text).iter().filter_map(wireguard_device));
        }
    }
    // A reload drops the sessions of the listeners running now: the old
    // text's and main.yaml's. One only the new text has has none yet.
    let mut dropped = BTreeSet::new();
    for text in [old_rendered, main_yaml] {
        dropped_labels(text, &kept, &mut dropped);
    }
    Impact {
        kind,
        dropped: dropped.into_iter().collect(),
        downloads: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(old: &str, new: &str) -> Impact {
        impact(old, new, "")
    }

    const A: &str = "- address: 0.0.0.0:1080\n  protocol:\n    type: socks\n";
    const B: &str = "- address: 0.0.0.0:1081\n  protocol:\n    type: socks\n";

    #[test]
    fn unchanged_is_none() {
        let i = run(A, A);
        assert_eq!(i.kind, ImpactKind::None);
        assert!(i.dropped.is_empty());
    }

    #[test]
    fn plain_change_is_reload_with_no_drops() {
        let i = run(A, &format!("{A}{B}"));
        assert_eq!(i.kind, ImpactKind::Reload);
        assert!(i.dropped.is_empty());
    }

    #[test]
    fn users_copies_go_by_the_listeners_name() {
        let copy = |n: u8| {
            let user = hex::encode([n; 8]);
            format!(
                "- name: hy.{user}.0123abcd\n  address: 0.0.0.0:{n}\n  transport: quic\n  protocol:\n    type: hysteria2\n"
            )
        };
        let both = copy(1) + &copy(2);
        assert_eq!(run(&both, &copy(1)).dropped, ["hy"]);
    }

    #[test]
    fn quic_listener_dropped() {
        let q =
            "- name: hy\n  address: 0.0.0.0:443\n  transport: quic\n  protocol:\n    type: socks\n";
        assert_eq!(
            run(q, A).dropped,
            vec!["hy"],
            "removing it drops its sessions"
        );
        assert!(
            run(A, q).dropped.is_empty(),
            "a new listener has none to drop"
        );
    }

    #[test]
    fn hysteria2_and_tuic_by_type() {
        for ty in ["hysteria2", "hy2", "tuic", "tuicv5"] {
            let s = format!("- name: x\n  address: 0.0.0.0:443\n  protocol:\n    type: {ty}\n");
            assert_eq!(run(&s, A).dropped, vec!["x"], "{ty}");
        }
    }

    fn socket(path: &str, permissions: &str) -> String {
        format!("- path: {path}\n  protocol:\n    type: socks\n{permissions}")
    }

    #[test]
    fn socket_permissions_changed_on_a_running_listener_is_restart() {
        let none = socket("/run/s.sock", "");
        let mode = |m: &str| {
            socket(
                "/run/s.sock",
                &format!("  path_permissions:\n    mode: {m}\n"),
            )
        };
        let owner = socket("/run/s.sock", "  path_permissions:\n    user: shoes\n");
        for (old, new, what) in [
            (&none, &mode("\"0660\""), "added"),
            (&mode("\"0660\""), &mode("\"0600\""), "changed"),
            (&mode("\"0660\""), &none, "removed"),
            (&none, &owner, "owner added"),
        ] {
            assert_eq!(run(old, new).kind, ImpactKind::Restart, "{what}");
        }
    }

    #[test]
    fn socket_permissions_shoes_reads_alike_are_reload() {
        let with = |p: &str| socket("/run/s.sock", &format!("  path_permissions:{p}\n"));
        for (old, new) in [
            (with("\n    mode: \"0660\""), with("\n    mode: \"660\"")),
            // A plain 0660 is a string to shoes: digits with a leading zero.
            (with("\n    mode: \"0660\""), with("\n    mode: 0660")),
            (with("\n    user: 1000"), with("\n    user: \"1000\"")),
            (with(" {}"), socket("/run/s.sock", "")),
        ] {
            assert_eq!(run(&old, &new).kind, ImpactKind::Reload, "{old} -> {new}");
        }
    }

    #[test]
    fn socket_permissions_on_a_new_or_removed_listener_are_reload() {
        let a = socket("/run/a.sock", "");
        let b = socket("/run/b.sock", "  path_permissions:\n    mode: \"0600\"\n");
        assert_eq!(run(&a, &format!("{a}{b}")).kind, ImpactKind::Reload, "new");
        assert_eq!(
            run(&format!("{a}{b}"), &a).kind,
            ImpactKind::Reload,
            "removed"
        );
        assert_eq!(run(&a, &b).kind, ImpactKind::Reload, "another path");
    }

    fn wg(name: &str, device: &str, peers: &str) -> String {
        format!(
            "- name: {name}\n  address: 0.0.0.0:51820\n  protocol:\n    type: wireguard\n    private_key: k\n{device}    peers: [{peers}]\n"
        )
    }

    #[test]
    fn wireguard_survives_changes_around_it() {
        let old = wg("wg", "    mtu: 1408\n", "a");
        let survives = |new: &str| {
            let i = run(&old, new);
            assert_eq!(i.kind, ImpactKind::Reload);
            assert!(i.dropped.is_empty(), "{new}");
        };
        survives(&wg("wg", "    mtu: 1408\n", "a, b"));
        survives(&wg("renamed", "    mtu: 1408\n", "b"));
        survives(&format!("{A}{old}"));
        survives(&format!("{old}  rules: allow-all-direct\n"));
        survives(&old.replace(
            "    mtu: 1408\n    peers: [a]\n",
            "    peers: [a]\n    mtu: 1408\n",
        ));
    }

    #[test]
    fn wireguard_dropped_when_its_device_changes_or_goes() {
        let old = wg("wg", "", "a");
        for new in [
            A.to_string(),
            wg("wg", "    mtu: 1300\n", "a"),
            wg("wg", "    amnezia:\n      jc: 4\n", "a"),
            old.replace("51820", "51821"),
            old.replace("private_key: k", "private_key: other"),
        ] {
            assert_eq!(run(&old, &new).dropped, vec!["wg"], "{new}");
        }
        let chained = wg("wg", "    peer_client_chain: direct\n", "a");
        assert_eq!(run(&chained, &format!("{A}{chained}")).dropped, vec!["wg"]);
    }

    #[test]
    fn wireguard_dropped_when_shoes_restarts_or_its_buffer_changes() {
        let old = wg("wg", "", "a");
        let main = wg("main", "", "b");
        let restart = format!("{old}- cache_file_path: /tmp/a.json\n");
        assert_eq!(impact(&old, &restart, &main).dropped, vec!["main", "wg"]);
        for global in GLOBAL_KEYS {
            let set = |v: &str| format!("{old}- {global}:\n    {v}\n");
            let buffer = set("wireguard_socket_buffer: 4194304");
            assert_eq!(impact(&old, &buffer, &main).dropped, vec!["main", "wg"]);
            let other = impact(&old, &set("max_connections: 10"), &main);
            assert!(other.dropped.is_empty(), "{global}");
        }
    }

    #[test]
    fn main_yaml_wireguard_survives() {
        let i = impact(A, B, &wg("main", "", "a"));
        assert_eq!(i.kind, ImpactKind::Reload);
        assert!(i.dropped.is_empty());
    }

    /// Values read as shoes reads them: `0123` keeps its text, so it's a
    /// label of its own and differs from `123`.
    #[test]
    fn tag_only_change_is_a_change() {
        let tun = |v: &str| format!("- device_name: tun0\n  linux:\n    mark: {v}\n");
        assert_eq!(run(&tun("!a x"), &tun("!b x")).kind, ImpactKind::Restart);
        assert_eq!(run(&tun("!a x"), &tun("!a x # c")).kind, ImpactKind::Reload);
    }

    #[test]
    fn leading_zero_values_keep_their_text() {
        let s = "- name: 0123\n  address: 0.0.0.0:443\n  protocol:\n    type: hysteria2\n";
        assert_eq!(run(s, A).dropped, vec!["0123"]);
        let tun = |v: &str| format!("- device_name: tun0\n  linux:\n    mark: {v}\n");
        assert_eq!(run(&tun("0123"), &tun("123")).kind, ImpactKind::Restart);
        assert_eq!(run(&tun("0x1F"), &tun("31")).kind, ImpactKind::Reload);
    }

    #[test]
    fn tun_dropped() {
        let s = "- device_name: tun0\n  address: 10.0.0.1\n";
        assert_eq!(run(s, A).dropped, vec!["10.0.0.1"]);
        let s = "- device_name: tun0\n";
        assert_eq!(run(s, A).dropped, vec!["tun0"]);
        let s = "- name: t\n  device_name: tun0\n";
        assert_eq!(run(s, A).dropped, vec!["t"]);
    }

    #[test]
    fn device_fd_only_tun_is_detected() {
        let t = |r: &str| format!("- device_fd: 3\n  route_address: [{r}]\n");
        let i = run(&t("10.0.0.0/8"), &t("10.1.0.0/16"));
        assert_eq!(i.kind, ImpactKind::Restart);
        assert_eq!(i.dropped, vec!["config[0]"]);
    }

    #[test]
    fn tun_labelled_by_addresses() {
        let t = |r: &str| format!("- device_fd: 3\n  addresses: [{r}]\n");
        let i = run(&t("10.0.0.1/24"), &t("10.0.0.2/24"));
        assert_eq!(i.kind, ImpactKind::Restart);
        // The running TUN is the one whose sessions drop.
        assert_eq!(i.dropped, vec!["10.0.0.1/24"]);
    }

    #[test]
    fn label_fallback() {
        let t = "protocol:\n    type: hy2\n";
        let s = format!(
            "- address: 1.1.1.1:1\n  {t}- addresses: [2.2.2.2:2]\n  {t}- device_name: tunx\n- protocol:\n    type: hy2\n"
        );
        assert_eq!(
            run(&s, A).dropped,
            vec!["1.1.1.1:1", "2.2.2.2:2", "config[3]", "tunx"]
        );
    }

    fn fake_ip(range: &str, state: &str) -> String {
        format!(
            "- address: 0.0.0.0:1080\n  protocol:\n    type: socks\n  dns:\n    fake_ip:\n      ipv4_range: {range}\n      state_file: {state}\n"
        )
    }

    #[test]
    fn fake_ip_range_change_is_restart() {
        let i = run(
            &fake_ip("198.18.0.0/16", "a"),
            &fake_ip("198.19.0.0/16", "a"),
        );
        assert_eq!(i.kind, ImpactKind::Restart);
    }

    #[test]
    fn fake_ip_state_file_change_is_restart() {
        let i = run(
            &fake_ip("198.18.0.0/16", "a"),
            &fake_ip("198.18.0.0/16", "b"),
        );
        assert_eq!(i.kind, ImpactKind::Restart);
    }

    const SOCKS: &str = "- address: 0.0.0.0:1080\n  protocol:\n    type: socks\n";

    fn with_cache(path: &str) -> String {
        format!("{SOCKS}- cache_file_path: {path}\n")
    }

    #[test]
    fn cache_file_path_change_is_restart() {
        let i = run(&with_cache("/tmp/a.json"), &with_cache("/tmp/b.json"));
        assert_eq!(i.kind, ImpactKind::Restart);
    }

    #[test]
    fn cache_file_path_added_is_restart() {
        assert_eq!(
            run(SOCKS, &with_cache("/tmp/a.json")).kind,
            ImpactKind::Restart
        );
    }

    #[test]
    fn cache_file_path_removed_is_restart() {
        assert_eq!(
            run(&with_cache("/tmp/a.json"), SOCKS).kind,
            ImpactKind::Restart
        );
    }

    #[test]
    fn cache_file_path_moved_is_not_a_restart() {
        let moved = format!("- cache_file_path: /tmp/a.json\n{SOCKS}");
        assert_eq!(
            run(&with_cache("/tmp/a.json"), &moved).kind,
            ImpactKind::Reload
        );
    }

    #[test]
    fn global_limits_change_is_reload() {
        let l = |n: u32| format!("{SOCKS}- global_limits:\n    max_connections: {n}\n");
        assert_eq!(run(&l(100), &l(200)).kind, ImpactKind::Reload);
    }

    #[test]
    fn global_settings_change_is_reload() {
        let l = |n: u32| format!("{SOCKS}- global_settings:\n    max_connections: {n}\n");
        assert_eq!(run(&l(100), &l(200)).kind, ImpactKind::Reload);
    }

    fn with_rule_cache(global: &str, dir: Option<&str>) -> String {
        let dir = dir.map_or(String::new(), |d| format!("    rule_cache_dir: {d}\n"));
        format!("{SOCKS}- {global}:\n    max_connections: 10\n{dir}")
    }

    #[test]
    fn rule_cache_dir_added_changed_or_removed_is_restart() {
        for global in ["global_settings", "global_limits"] {
            let none = with_rule_cache(global, None);
            let a = with_rule_cache(global, Some("./cache-a"));
            let b = with_rule_cache(global, Some("./cache-b"));
            assert_eq!(run(&none, &a).kind, ImpactKind::Restart, "{global} added");
            assert_eq!(run(&a, &b).kind, ImpactKind::Restart, "{global} changed");
            assert_eq!(run(&a, &none).kind, ImpactKind::Restart, "{global} removed");
            assert_eq!(
                run(SOCKS, &a).kind,
                ImpactKind::Restart,
                "{global} entry added"
            );
            assert_eq!(
                run(&a, SOCKS).kind,
                ImpactKind::Restart,
                "{global} entry removed"
            );
        }
    }

    #[test]
    fn renaming_global_limits_keeps_its_rule_cache_dir() {
        let old = with_rule_cache("global_limits", Some("./cache"));
        let new = with_rule_cache("global_settings", Some("./cache"));
        assert_eq!(run(&old, &new).kind, ImpactKind::Reload);
        let moved = format!("- global_settings:\n    rule_cache_dir: ./cache\n{SOCKS}");
        assert_eq!(run(&new, &moved).kind, ImpactKind::Reload);
    }

    #[test]
    fn rule_cache_dir_outside_global_settings_is_ignored() {
        let e = |d: &str| format!("- address: 0.0.0.0:1\n  rule_cache_dir: {d}\n");
        assert_eq!(run(&e("a"), &e("b")).kind, ImpactKind::Reload);
    }

    fn managed_tun(auto_route: bool, key: &str, value: &str) -> String {
        if key == "device_name" {
            return format!("- device_name: {value}\n  auto_route: {auto_route}\n");
        }
        format!("- device_name: tun0\n  auto_route: {auto_route}\n  {key}: {value}\n")
    }

    #[test]
    fn every_managed_tun_key_is_restart_with_auto_route() {
        let expected = [
            "device_name",
            "addresses",
            "mtu",
            "segmentation_offload",
            "route_address",
            "route_exclude_address",
            "bootstrap_dns",
            "auto_redirect",
            "auto_dns",
            "dns_hijack",
            "icmp_enabled",
            "linux",
        ];
        assert_eq!(
            BTreeSet::from_iter(MANAGED_TUN_RESTART_KEYS.iter().copied()),
            BTreeSet::from(expected)
        );
        for key in expected {
            let (one, two) = (managed_tun(true, key, "one"), managed_tun(true, key, "two"));
            assert_eq!(run(&one, &two).kind, ImpactKind::Restart, "{key}");
            let added = "- device_name: tun0\n  auto_route: true\n";
            assert_eq!(run(added, &two).kind, ImpactKind::Restart, "{key} added");
        }
    }

    #[test]
    fn spec_keys_without_auto_route_keep_reload() {
        for key in [
            "mtu",
            "segmentation_offload",
            "bootstrap_dns",
            "auto_dns",
            "dns_hijack",
            "icmp_enabled",
        ] {
            let (one, two) = (
                managed_tun(false, key, "1500"),
                managed_tun(false, key, "1400"),
            );
            assert_eq!(run(&one, &two).kind, ImpactKind::Reload, "{key}");
            let plain = |v: &str| format!("- device_name: tun0\n  {key}: {v}\n");
            assert_eq!(
                run(&plain("1"), &plain("2")).kind,
                ImpactKind::Reload,
                "{key}"
            );
        }
    }

    #[test]
    fn auto_route_on_one_side_is_restart() {
        let off = managed_tun(false, "mtu", "1500");
        let on = managed_tun(true, "mtu", "1500");
        assert_eq!(run(&off, &on).kind, ImpactKind::Restart);
        assert_eq!(run(&on, &off).kind, ImpactKind::Restart);
        let changed = managed_tun(true, "mtu", "1400");
        assert_eq!(run(&off, &changed).kind, ImpactKind::Restart);
    }

    #[test]
    fn a_managed_tuns_entry_name_is_not_in_its_spec() {
        let n = |name: &str| {
            format!("- name: {name}\n  device_name: tun0\n  auto_route: true\n  mtu: 1500\n")
        };
        assert_eq!(run(&n("a"), &n("b")).kind, ImpactKind::Reload);
        let other = |v: &str| format!("- device_name: tun0\n  auto_route: true\n  sniff: {v}\n");
        assert_eq!(
            run(&other("true"), &other("false")).kind,
            ImpactKind::Reload
        );
    }

    #[test]
    fn managed_tun_route_change_is_restart() {
        let t = |r: &str| format!("- device_name: tun0\n  route_address: [{r}]\n");
        let i = run(&t("10.0.0.0/8"), &t("10.1.0.0/16"));
        assert_eq!(i.kind, ImpactKind::Restart);
        assert_eq!(i.dropped, vec!["tun0"]);
    }

    #[test]
    fn unrelated_dns_change_is_reload() {
        let d = |b: &str| {
            format!(
                "- address: 0.0.0.0:1080\n  protocol:\n    type: socks\n  dns:\n    bypass_domains: [{b}]\n"
            )
        };
        assert_eq!(run(&d("a.com"), &d("b.com")).kind, ImpactKind::Reload);
    }

    #[test]
    fn route_address_on_non_tun_is_ignored() {
        let t = |r: &str| format!("- address: 0.0.0.0:1\n  route_address: [{r}]\n");
        assert_eq!(run(&t("a"), &t("b")).kind, ImpactKind::Reload);
    }

    #[test]
    fn main_yaml_listeners_counted() {
        let main = "- name: mq\n  address: 0.0.0.0:443\n  transport: quic\n- device_name: tun9\n";
        let i = impact(A, B, main);
        assert_eq!(i.kind, ImpactKind::Reload);
        assert_eq!(i.dropped, vec!["mq", "tun9"]);
    }

    #[test]
    fn unparseable_yaml_does_not_panic() {
        let i = impact("a: [", A, "::: {");
        assert_eq!(i.kind, ImpactKind::Reload);
        assert!(i.dropped.is_empty());
    }

    #[test]
    fn every_fake_ip_restart_key_triggers_restart() {
        let expected = ["ipv4_range", "ipv6_range", "max_entries", "state_file"];
        assert_eq!(
            BTreeSet::from_iter(FAKE_IP_RESTART_KEYS.iter().copied()),
            BTreeSet::from(expected)
        );
        for key in expected {
            let e =
                |v: &str| format!("- address: 0.0.0.0:1\n  dns:\n    fake_ip:\n      {key}: {v}\n");
            assert_eq!(run(&e("one"), &e("two")).kind, ImpactKind::Restart, "{key}");
        }
    }

    #[test]
    fn every_tun_restart_key_triggers_restart() {
        let expected = [
            "auto_route",
            "auto_redirect",
            "addresses",
            "route_exclude_address",
            "route_address",
            "linux",
        ];
        assert_eq!(
            BTreeSet::from_iter(TUN_RESTART_KEYS.iter().copied()),
            BTreeSet::from(expected)
        );
        for key in expected {
            let e = |v: &str| format!("- device_name: tun0\n  {key}: [{v}]\n");
            assert_eq!(run(&e("one"), &e("two")).kind, ImpactKind::Restart, "{key}");
        }
    }

    const TUN: &str = "- device_name: tun0\n  route_address: [10.0.0.0/8]\n";

    #[test]
    fn inserting_above_a_tun_entry_is_reload() {
        assert_eq!(run(TUN, &format!("{A}{TUN}")).kind, ImpactKind::Reload);
        assert_eq!(run(&format!("{A}{TUN}"), TUN).kind, ImpactKind::Reload);
        let fd = "- device_fd: 3\n  route_address: [10.0.0.0/8]\n";
        assert_eq!(run(fd, &format!("{A}{fd}")).kind, ImpactKind::Reload);
    }

    #[test]
    fn tun_route_change_after_an_insert_is_restart() {
        let changed = "- device_name: tun0\n  route_address: [10.1.0.0/16]\n";
        assert_eq!(run(TUN, &format!("{A}{changed}")).kind, ImpactKind::Restart);
    }

    #[test]
    fn renaming_a_tun_is_restart() {
        let renamed = "- device_name: tun1\n  route_address: [10.0.0.0/8]\n";
        assert_eq!(run(TUN, renamed).kind, ImpactKind::Restart);
    }

    #[test]
    fn inserting_above_a_fake_ip_entry_is_reload() {
        let f = fake_ip("198.18.0.0/16", "a");
        assert_eq!(run(&f, &format!("{B}{f}")).kind, ImpactKind::Reload);
        let named = |r: &str| {
            format!("- dns_group: g\n  fake_ip:\n    ipv4_range: {r}\n  dns_servers: [system]\n")
        };
        let g = named("198.18.0.0/16");
        assert_eq!(run(&g, &format!("{B}{g}")).kind, ImpactKind::Reload);
        assert_eq!(
            run(&g, &format!("{B}{}", named("198.19.0.0/16"))).kind,
            ImpactKind::Restart
        );
    }

    #[test]
    fn renaming_a_fake_ip_owner_is_restart() {
        let f = fake_ip("198.18.0.0/16", "a");
        let moved = f.replace("0.0.0.0:1080", "0.0.0.0:1090");
        assert_eq!(run(&f, &moved).kind, ImpactKind::Restart);
    }

    #[test]
    fn duplicate_identities_fall_back_to_the_index() {
        // Two entries with one name: each keeps its own key, so a change in
        // either still counts.
        let e = |r: &str| format!("- name: x\n  dns:\n    fake_ip:\n      ipv4_range: {r}\n");
        let old = format!("{}{}", e("198.18.0.0/16"), e("198.19.0.0/16"));
        let new = format!("{}{}", e("198.18.0.0/16"), e("198.20.0.0/16"));
        assert_eq!(run(&old, &new).kind, ImpactKind::Restart);
    }
}
