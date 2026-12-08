//! Unique names, in the namespaces shoes 0.3.7 itself uses.
//!
//! shoes refuses a duplicate within each of these: rule groups and rule-set
//! groups, which share one set ("duplicate or empty rule group name",
//! src/rule_set/mod.rs:607-626; a second `rule_group` is also "rule group
//! already exists", src/config/validate.rs:192-201), named PEMs (`named pem
//! already exists`, validate.rs:219), DNS groups (`dns group already exists`,
//! validate.rs:228) and certificate sources (`invalid or duplicate
//! certificate_source name`, src/certificates/mod.rs:656). Client groups,
//! their named chain members and the explicit `name` of servers and TUNs
//! share one set of control names (`claim` in src/control/catalog.rs:214-262,
//! "invalid or duplicate control name"); the hub always has a controller, so
//! that set is always live, and a client group also has its own map
//! (validate.rs:187). Kinds in different namespaces don't clash: a
//! `rule_group: x` and a `client_group: x` are fine. This looks across the
//! form-managed rows (enabled or not, so re-enabling one can never clash),
//! the custom text and main.yaml. A clash between two main.yaml items is not
//! reported: the panel can't edit that file and `shoes check` catches real
//! duplicates there. The explicit `name` of an inline client, wherever it is
//! nested in an entry, and of a client group's `{name, chain}` member claim a
//! control name too (see [`inline_client_names`]) and are checked here. So
//! are the names shoes reserves: `DIRECT`, `REJECT` and `GLOBAL` as any
//! control name, and `direct` as a client group (see [`RESERVED`]). Names
//! that shoes derives (`inbound-N`, `tun-N`, `client-N-k`, `chain-N-k`) still
//! aren't, nor the 1–256 character, no-control-character rule for a control
//! name.
//!
//! The singletons are checked the same way: shoes allows one `global_settings`
//! (written `global_limits` too, its old name) and one `cache_file_path`
//! across all files ("… may only be specified once across all config files",
//! validate.rs:157, :167), so each counts as one name in a namespace of its
//! own (see [`SINGLETONS`]).

use std::collections::HashMap;

use saphyr::{MarkedYamlOwned, YamlDataOwned, YamlOwned};
use serde_json::Value;

use super::managed::{ManagedEntry, kind_noun, load_unresolved, resolve_scalar, yaml_to_json};
use super::render::validate_custom;
use super::{Problem, ProblemSource};

/// Stands in for the `name` of an inline client in `name_clashes`: it shares
/// the control namespace, but unlike an item's own names it always clashes
/// with an earlier name of the same item (shoes claims the item's own name
/// first, then each nested client's).
const INLINE: &str = "client";

/// The control names shoes keeps for itself (src/control/catalog.rs:214-218):
/// no server, TUN, client group or inline client may take one ("invalid or
/// duplicate control name: GLOBAL").
const RESERVED: [&str; 3] = ["DIRECT", "REJECT", "GLOBAL"];

/// shoes' built-in client group (validate.rs:112-120): a `client_group: direct`
/// is refused as "client group already exists: direct" (validate.rs:567-568).
const BUILTIN_GROUP: &str = "direct";

/// Why shoes refuses a name whatever else is defined, if it does.
fn reserved(key: &str, name: &str) -> Option<&'static str> {
    if namespace(key).0 == "control" && RESERVED.contains(&name) {
        Some("is reserved by shoes' controller")
    } else if key == "client_group" && name == BUILTIN_GROUP {
        Some("is shoes' built-in group")
    } else {
        None
    }
}

/// The top-level keys whose string value defines a name.
const NAME_KEYS: [&str; 7] = [
    "name",
    "client_group",
    "rule_source_group",
    "rule_group",
    "pem",
    "dns_group",
    "certificate_source",
];

/// Entry kinds shoes allows once across all files (validate.rs:157, :167),
/// each with the keys that make one: `global_limits` is the old name of
/// `global_settings`, and the two count as one ("global_settings may only be
/// specified once across all config files"). The first key stands in for
/// the name, so a second one clashes with the first.
const SINGLETONS: [&[&str]; 2] = [&["global_settings", "global_limits"], &["cache_file_path"]];

fn is_singleton(key: &str) -> bool {
    SINGLETONS.iter().any(|keys| keys[0] == key)
}

/// The singleton an entry is, as a name entry: `(key, key)`.
fn singleton(has: impl Fn(&str) -> bool) -> Option<(&'static str, String)> {
    SINGLETONS
        .iter()
        .find(|keys| keys.iter().any(|key| has(key)))
        .map(|keys| (keys[0], keys[0].to_string()))
}

/// The names an entry itself defines: its top-level `name`, `client_group`,
/// `rule_source_group`, `rule_group`, `pem`, `dns_group`,
/// `certificate_source` string values.
pub fn own_names(entry: &Value) -> Vec<(&'static str, String)> {
    let Some(map) = entry.as_object() else {
        return Vec::new();
    };
    NAME_KEYS
        .iter()
        .filter_map(|key| Some((*key, map.get(*key)?.as_str()?.to_string())))
        .collect()
}

/// Every name an entry defines: [`own_names`], then the explicit name of each
/// inline client nested in it, tagged [`INLINE`] (the control namespace).
fn entry_names(entry: &Value) -> Vec<(&'static str, String)> {
    let mut names = own_names(entry);
    if let Some(map) = entry.as_object() {
        names.extend(singleton(|key| map.contains_key(key)));
    }
    names.extend(inline_names(entry));
    names
}

fn inline_names(entry: &Value) -> impl Iterator<Item = (&'static str, String)> {
    inline_client_names(entry)
        .into_iter()
        .map(|name| (INLINE, name))
}

/// The explicit `name` of every inline client in the entry, in the order
/// shoes visits them (`client_visit::visit_source_configs`,
/// src/config/client_visit.rs at v0.3.7): a client group's members; a rule
/// group's rules; a server's `rules`, then its protocol's nested clients,
/// then its DNS servers; a TUN's `rules` then DNS; a DNS group's servers. A
/// client's WireGuard `peer_client_chain` is visited before the client. A
/// client group's `{name, chain}` members come first, before any client:
/// shoes claims them right after the group's own name (catalog.rs:229-243).
/// shoes puts these names in the same controller namespace as groups,
/// servers and TUNs (catalog.rs:266-292). A client or chain member with no
/// `name` claims a derived one, which isn't returned. A string hop or member
/// is a group reference.
pub fn inline_client_names(entry: &Value) -> Vec<String> {
    let mut names = Vec::new();
    let Some(map) = entry.as_object() else {
        return names;
    };
    if map.contains_key("client_group") {
        // groups.rs:149-161: `client_chains` (alias `client_chain`), and the
        // deprecated `client_proxies` (alias `client_proxy`).
        walk_keys(
            map,
            &["client_chains", "client_chain"],
            &mut names,
            member_names,
        );
        walk_keys(
            map,
            &[
                "client_chains",
                "client_chain",
                "client_proxies",
                "client_proxy",
            ],
            &mut names,
            chain,
        );
    } else if map.contains_key("rule_source_group") {
        // Plain rule sources hold no clients. A remote source's
        // `download.client_chain` does (rule_set::visit_sources), and comes
        // with the remote sources' forms (spec 28, stage B).
    } else if map.contains_key("rule_group") {
        walk_keys(map, &["rules", "rule"], &mut names, rules);
    } else if map.contains_key("dns_group") {
        // dns.rs:197: `dns_servers`, alias `dns_server`.
        walk_keys(map, &["dns_servers", "dns_server"], &mut names, dns_specs);
    } else {
        // Server: rules, protocol, dns (client_visit.rs `visit_source_configs`);
        // a TUN has no protocol. server.rs:179 and dns.rs:211 give the aliases.
        walk_keys(map, &["rules", "rule"], &mut names, rules);
        if let Some(protocol) = map.get("protocol") {
            server_protocol(protocol, &mut names);
        }
        if let Some(dns) = map.get("dns").and_then(Value::as_object) {
            walk_keys(dns, &["servers", "server"], &mut names, dns_specs);
        }
    }
    names
}

/// A client group's `{name, chain}` members (`ClientGroupMember`,
/// groups.rs:81-105): the explicit name of each, in order. A member without
/// `chain` is a group reference or a one-hop chain, named only through its
/// inline client, which [`chain`] finds.
fn member_names(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Array(items) => items.iter().for_each(|v| member_names(v, out)),
        Value::Object(member) if member.contains_key("chain") => {
            if let Some(name) = member.get("name").and_then(Value::as_str) {
                out.push(name.to_string());
            }
        }
        _ => {}
    }
}

type Walker = fn(&Value, &mut Vec<String>);

fn walk_keys(
    map: &serde_json::Map<String, Value>,
    keys: &[&str],
    out: &mut Vec<String>,
    walk: Walker,
) {
    for key in keys {
        if let Some(v) = map.get(*key) {
            walk(v, out);
        }
    }
}

/// A chain, hop, pool or selection value of any shape: a group name defines
/// nothing, a list is walked in order, `{chain}` and `{pool}` are walked
/// into, and an object with a `protocol` is an inline client.
fn chain(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Array(items) => items.iter().for_each(|v| chain(v, out)),
        Value::Object(map) if map.contains_key("chain") => walk_keys(map, &["chain"], out, chain),
        Value::Object(map) if map.contains_key("pool") => walk_keys(map, &["pool"], out, chain),
        Value::Object(map) if map.contains_key("protocol") => client(map, out),
        _ => {}
    }
}

/// An inline client: its WireGuard `peer_client_chain` first (visit_client),
/// then its own explicit name.
fn client(map: &serde_json::Map<String, Value>, out: &mut Vec<String>) {
    if let Some(protocol) = map.get("protocol").and_then(Value::as_object) {
        walk_keys(protocol, &["peer_client_chain"], out, chain);
    }
    if let Some(name) = map.get("name").and_then(Value::as_str) {
        out.push(name.to_string());
    }
}

/// Rules, or one rule: only a rule's chains hold clients. `client_chain` is
/// the alias of `client_chains`, `client_proxy` of the legacy
/// `client_proxies` (rules.rs:242-247).
fn rules(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Array(items) => items.iter().for_each(|v| rules(v, out)),
        // A block rule's chain is parsed and dropped (rules.rs:229-263,
        // `visit_action` visits only Allow): its clients claim nothing.
        Value::Object(rule) if rule.get("action").and_then(Value::as_str) == Some("block") => {}
        Value::Object(rule) => walk_keys(
            rule,
            &[
                "client_proxies",
                "client_proxy",
                "client_chains",
                "client_chain",
            ],
            out,
            chain,
        ),
        _ => {}
    }
}

/// DNS servers: only the option form has a `client_chain`, alias
/// `client_chains` (dns.rs:43-44).
fn dns_specs(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Array(items) => items.iter().for_each(|v| dns_specs(v, out)),
        Value::Object(spec) => walk_keys(spec, &["client_chain", "client_chains"], out, chain),
        _ => {}
    }
}

/// The targets of a map, in lexical key order (`sorted_targets`).
fn sorted_targets(value: &Value, out: &mut Vec<String>, walk: Walker) {
    if let Some(map) = value.as_object() {
        let mut targets: Vec<_> = map.iter().collect();
        targets.sort_unstable_by_key(|(key, _)| *key);
        targets.into_iter().for_each(|(_, v)| walk(v, out));
    }
}

/// A server protocol body (server.rs:705-830), by `type`.
fn server_protocol(value: &Value, out: &mut Vec<String>) {
    let Some(map) = value.as_object() else {
        return;
    };
    match map.get("type").and_then(Value::as_str) {
        Some("wireguard") => walk_keys(map, &["peer_client_chain"], out, chain),
        Some("xhttp" | "splithttp") => {
            if let Some(protocol) = map.get("protocol") {
                server_protocol(protocol, out);
            }
        }
        Some("websocket" | "ws") => {
            for key in ["targets", "target"] {
                match map.get(key) {
                    Some(Value::Array(items)) => items.iter().for_each(|v| target(v, out)),
                    Some(one) => target(one, out),
                    None => {}
                }
            }
        }
        Some("tls") => {
            // tls_targets (aliases sni_targets, targets), then the default
            // target, then shadowtls and reality targets.
            for key in ["tls_targets", "sni_targets", "targets"] {
                if let Some(v) = map.get(key) {
                    sorted_targets(v, out, target);
                }
            }
            for key in ["default_tls_target", "default_target"] {
                if let Some(v) = map.get(key) {
                    target(v, out);
                }
            }
            if let Some(v) = map.get("shadowtls_targets") {
                sorted_targets(v, out, target);
            }
            if let Some(v) = map.get("reality_targets") {
                sorted_targets(v, out, target);
            }
        }
        _ => {}
    }
}

/// A TLS, ShadowTLS, REALITY or WebSocket target: `override_rules` (alias
/// `override_rule`), its protocol, then what only some targets carry: a
/// ShadowTLS remote handshake's `client_chain` (alias `client_proxies`,
/// server.rs:505-560) and a REALITY target's `dest_client_chain`.
fn target(value: &Value, out: &mut Vec<String>) {
    let Some(map) = value.as_object() else {
        return;
    };
    walk_keys(map, &["override_rules", "override_rule"], out, rules);
    if let Some(protocol) = map.get("protocol") {
        server_protocol(protocol, out);
    }
    if let Some(handshake) = map.get("handshake").and_then(Value::as_object) {
        walk_keys(
            handshake,
            &["client_proxies", "client_proxy", "client_chain"],
            out,
            chain,
        );
    }
    walk_keys(map, &["dest_client_chain"], out, chain);
}

/// The namespace a defining key belongs to, and how messages call the kind.
fn namespace(key: &str) -> (&'static str, &'static str) {
    match key {
        "name" | INLINE => ("control", "name"),
        "client_group" => ("control", "client group"),
        // One set for both (src/rule_set/mod.rs:607-626).
        "rule_group" => ("rule_group", "rule group"),
        "rule_source_group" => ("rule_group", "rule-set group"),
        "pem" => ("pem", "pem"),
        "dns_group" => ("dns_group", "dns group"),
        "global_settings" => ("global_settings", "global_settings"),
        "cache_file_path" => ("cache_file_path", "cache_file_path"),
        _ => ("certificate_source", "certificate source"),
    }
}

/// Where a name is defined. A managed row is its id and how it is called.
#[derive(Clone, PartialEq)]
enum Place {
    Managed(u32, String),
    Custom(u32),
    Main(u32),
}

/// How a message calls a managed row: by its kind's noun and name, as the
/// panel's pages do ("the panel's DNS group `x`"), a singleton by its noun
/// ("the panel's global settings"), an unnamed listener by its address ("the
/// panel's listener at 0.0.0.0:443"), and otherwise by its id ("the panel's
/// TUN #3"), never the hub's bare "entry N".
fn managed_place(row: &ManagedEntry) -> String {
    let (noun, key) = kind_noun(&row.entry);
    match key.map(|k| row.entry.get(k).and_then(Value::as_str)) {
        None => format!("the panel's {noun}"),
        Some(Some(name)) if !name.is_empty() => format!("the panel's {noun} `{name}`"),
        Some(_) => match row.entry.get("address").and_then(Value::as_str) {
            Some(address) if !address.is_empty() => format!("the panel's {noun} at {address}"),
            _ => format!("the panel's {noun} #{}", row.id),
        },
    }
}

impl Place {
    fn describe(&self) -> String {
        match self {
            Place::Managed(_, label) => label.clone(),
            Place::Custom(line) => format!("the custom entry at line {line}"),
            Place::Main(line) => format!("main.yaml line {line}"),
        }
    }

    fn line(&self) -> Option<u32> {
        match self {
            Place::Custom(line) => Some(*line),
            _ => None,
        }
    }
}

/// A scalar node's string value as shoes reads it: `0123` is the string
/// "0123", a plain `5` is a number and so `None`.
fn string_value(node: &MarkedYamlOwned) -> Option<String> {
    match &node.data {
        YamlDataOwned::Representation(v, style, tag) => {
            match resolve_scalar(v, *style, tag.as_ref()) {
                Ok(Value::String(s)) => Some(s),
                _ => None,
            }
        }
        _ => None,
    }
}

/// The names each top-level mapping item of a YAML list defines, with the
/// item's start line. Text that isn't a list of mappings yields nothing: the
/// other checks report that. Scalars are read as shoes reads them.
fn yaml_names(text: &str) -> Vec<(u32, Vec<(&'static str, String)>)> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let Ok(docs) = load_unresolved::<MarkedYamlOwned>(text) else {
        return Vec::new();
    };
    let Some(YamlDataOwned::Sequence(items)) = docs.first().map(|d| &d.data) else {
        return Vec::new();
    };
    // The same items as JSON, the way GET entries reads them, for the names
    // of nested clients; an item JSON can't hold has none here.
    let plain = load_unresolved::<YamlOwned>(text).unwrap_or_default();
    let plain = match plain.first() {
        Some(YamlOwned::Sequence(plain)) => plain.as_slice(),
        _ => &[],
    };
    items
        .iter()
        .enumerate()
        .map(|(idx, item)| {
            let line = item.span.start.line() as u32;
            let mut names = Vec::new();
            if let YamlDataOwned::Mapping(map) = &item.data {
                let keys: Vec<String> = map.keys().filter_map(string_value).collect();
                names.extend(singleton(|key| keys.iter().any(|k| k == key)));
                for (key, value) in map.iter() {
                    if let Some(k) =
                        string_value(key).and_then(|k| NAME_KEYS.iter().find(|n| **n == k))
                        && let Some(name) = string_value(value)
                    {
                        names.push((*k, name.to_string()));
                    }
                }
            }
            if let Some(Ok(json)) = plain.get(idx).map(yaml_to_json) {
                names.extend(inline_names(&json));
            }
            (line, names)
        })
        .collect()
}

/// Every clash among managed rows (enabled or not), the custom text's items
/// and main.yaml's items, as problems. Each later definition is reported
/// against the first one, and carries the custom item's line when it is one.
pub fn name_clashes(managed: &[ManagedEntry], custom: &str, main_yaml: &str) -> Vec<Problem> {
    let mut defs: Vec<(Place, Vec<(&'static str, String)>)> = managed
        .iter()
        .map(|row| {
            (
                Place::Managed(row.id, managed_place(row)),
                entry_names(&row.entry),
            )
        })
        .collect();
    // validate_custom's lines point at the item's `-`; fall back to the
    // node's own line when the text doesn't validate (it's refused earlier).
    let item_lines = validate_custom(custom).map(|i| i.item_lines).ok();
    for (idx, (line, names)) in yaml_names(custom).into_iter().enumerate() {
        let line = item_lines
            .as_ref()
            .and_then(|l| l.get(idx).copied())
            .unwrap_or(line);
        defs.push((Place::Custom(line), names));
    }
    for (line, names) in yaml_names(main_yaml) {
        defs.push((Place::Main(line), names));
    }

    let mut first: HashMap<(&str, &str), Place> = HashMap::new();
    let mut problems = Vec::new();
    for (place, names) in &defs {
        // One item can't be two kinds at once, so its own `name` and
        // `client_group` of the same text are not a clash; a nested client
        // repeating any name of the item is.
        let mut seen_here: Vec<(&str, &str, &str)> = Vec::new();
        for (key, name) in names {
            let (ns, label) = namespace(key);
            let id = (ns, name.as_str());
            if seen_here
                .iter()
                .any(|s| (s.0, s.1) == id && s.2 != *key && s.2 != INLINE && *key != INLINE)
            {
                continue;
            }
            seen_here.push((ns, name.as_str(), key));
            if let Some(why) = reserved(key, name) {
                // main.yaml is the hub's to write, and `shoes check` catches it there.
                if !matches!(place, Place::Main(_)) {
                    problems.push(Problem {
                        source: ProblemSource::Rules,
                        line: place.line(),
                        entry: None,
                        message: format!("{label} `{name}` {why}, in {}", place.describe()),
                    });
                }
                continue;
            }
            match first.get(&id) {
                Some(Place::Main(_)) if matches!(place, Place::Main(_)) => {}
                Some(other) if other == place => problems.push(Problem {
                    source: ProblemSource::Rules,
                    line: place.line(),
                    entry: None,
                    message: format!(
                        "{label} `{name}` is defined more than once in {}",
                        place.describe()
                    ),
                }),
                Some(other) => problems.push(Problem {
                    source: ProblemSource::Rules,
                    line: place.line().or_else(|| other.line()),
                    entry: None,
                    message: if is_singleton(key) {
                        format!(
                            "{label} is already defined by {}; shoes allows one",
                            other.describe()
                        )
                    } else {
                        format!(
                            "{label} `{name}` is already defined by {}",
                            other.describe()
                        )
                    },
                }),
                None => {
                    first.insert(id, place.clone());
                }
            }
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(id: u32, enabled: bool, entry: Value) -> ManagedEntry {
        ManagedEntry {
            user_ports: None,
            users: None,
            id,
            enabled,
            note: String::new(),
            entry,
        }
    }

    /// shoes reads a plain `0123` as the string "0123" (serde_yaml 0.9), so
    /// it clashes with a managed `"0123"`; a plain `5` is a number, no name.
    #[test]
    fn leading_zero_names_clash() {
        let managed = [row(1, true, json!({ "name": "0123", "address": "a:1" }))];
        let custom = "- address: b:1\n\n- name: 0123\n  address: b:2\n";
        let p = name_clashes(&managed, custom, "");
        assert_eq!(p.len(), 1, "{p:?}");
        assert!(p[0].message.contains("`0123`"), "{p:?}");
        assert_eq!(p[0].line, Some(3));

        let managed = [row(1, true, json!({ "name": "5", "address": "a:1" }))];
        assert!(name_clashes(&managed, "- name: 5\n  address: b:2\n", "").is_empty());
        let p = name_clashes(&managed, "- name: '5'\n  address: b:2\n", "");
        assert_eq!(p.len(), 1, "{p:?}");
    }

    /// The place names a managed row as the panel's pages do, never "panel entry N".
    #[test]
    fn managed_place_says_the_kind_and_name() {
        let place = |id, entry| managed_place(&row(id, true, entry));
        assert_eq!(
            place(4, json!({ "dns_group": "x", "dns_servers": ["system"] })),
            "the panel's DNS group `x`"
        );
        assert_eq!(
            place(5, json!({ "certificate_source": "edge", "type": "files" })),
            "the panel's certificate `edge`"
        );
        assert_eq!(
            place(6, json!({ "name": "t", "device_name": "tun0" })),
            "the panel's TUN `t`"
        );
        assert_eq!(
            place(7, json!({ "global_settings": {} })),
            "the panel's global settings"
        );
        assert_eq!(
            place(8, json!({ "cache_file_path": "/x" })),
            "the panel's selection cache"
        );
        // An unnamed listener (an inline client's name can still clash) by
        // its address, and without one by its id.
        assert_eq!(
            place(9, json!({ "address": "0.0.0.0:443" })),
            "the panel's listener at 0.0.0.0:443"
        );
        assert_eq!(
            place(10, json!({ "path": "/run/s.sock" })),
            "the panel's listener #10"
        );
    }

    #[test]
    fn clash_between_managed_and_custom() {
        let managed = [row(3, true, json!({ "name": "edge", "address": "a:1" }))];
        let custom = "- address: b:2\n- name: edge\n  address: c:3\n";
        let p = name_clashes(&managed, custom, "");
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].source, ProblemSource::Rules);
        assert_eq!(p[0].line, Some(2));
        assert_eq!(
            p[0].message,
            "name `edge` is already defined by the panel's listener `edge`"
        );
    }

    #[test]
    fn clash_with_main() {
        let managed = [row(1, true, json!({ "name": "edge" }))];
        let main = "- name: edge\n  address: a:1\n";
        let p = name_clashes(&managed, "", main);
        assert_eq!(p.len(), 1);
        assert!(p[0].message.contains("`edge`"));
        assert!(p[0].message.contains("the panel's listener `edge`"));
        let p = name_clashes(&[], "- name: edge\n", main);
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].line, Some(1));
        assert!(p[0].message.contains("custom entry at line 1"));
    }

    #[test]
    fn second_global_settings_is_refused() {
        let managed = [row(
            1,
            false,
            json!({ "global_settings": { "max_connections": 9 } }),
        )];
        let p = name_clashes(&managed, "- global_settings:\n    max_streams: 4\n", "");
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].line, Some(1));
        assert_eq!(
            p[0].message,
            "global_settings is already defined by the panel's global settings; shoes allows one"
        );
        // A null value is still the entry (all defaults).
        assert_eq!(name_clashes(&managed, "- global_settings:\n", "").len(), 1);
    }

    /// shoes 0.3.7 counts `global_limits`, the old name, as `global_settings`:
    /// "global_settings may only be specified once across all config files".
    #[test]
    fn global_limits_counts_as_global_settings() {
        let managed = [row(1, true, json!({ "global_settings": {} }))];
        let p = name_clashes(&managed, "- global_limits:\n    max_streams: 4\n", "");
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(
            p[0].message,
            "global_settings is already defined by the panel's global settings; shoes allows one"
        );
        let managed = [row(1, true, json!({ "global_limits": {} }))];
        let p = name_clashes(&managed, "", "- global_settings: null\n");
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(
            p[0].message,
            "global_settings is already defined by the panel's global settings; shoes allows one"
        );
    }

    #[test]
    fn cache_file_in_main_yaml_blocks_a_managed_one() {
        let managed = [row(2, true, json!({ "cache_file_path": "/tmp/a.json" }))];
        let main = "- cache_file_path: /tmp/b.json\n";
        let p = name_clashes(&managed, "", main);
        assert_eq!(p.len(), 1);
        assert_eq!(
            p[0].message,
            "cache_file_path is already defined by the panel's selection cache; shoes allows one"
        );
    }

    #[test]
    fn one_of_each_singleton_is_fine() {
        let managed = [
            row(1, true, json!({ "global_settings": {} })),
            row(2, true, json!({ "cache_file_path": "/tmp/a.json" })),
        ];
        assert!(
            name_clashes(&managed, "- rule_group: global_settings\n  rules: []\n", "").is_empty()
        );
    }

    #[test]
    fn disabled_rows_reserve_names() {
        let managed = [
            row(1, false, json!({ "name": "edge" })),
            row(2, true, json!({ "name": "edge" })),
        ];
        assert_eq!(name_clashes(&managed, "", "").len(), 1);
        assert_eq!(name_clashes(&managed[..1], "- name: edge\n", "").len(), 1);
    }

    #[test]
    fn distinct_kinds_dont_clash() {
        let managed = [
            row(
                1,
                true,
                json!({ "client_group": "x", "client_proxies": [] }),
            ),
            row(2, true, json!({ "rule_group": "x", "rules": [] })),
            row(3, true, json!({ "pem": "x", "data": "d" })),
            row(4, true, json!({ "dns_group": "x" })),
            row(5, true, json!({ "certificate_source": "x" })),
        ];
        assert!(name_clashes(&managed, "", "").is_empty());
    }

    #[test]
    fn same_kind_clashes() {
        let managed = [
            row(1, true, json!({ "rule_group": "x" })),
            row(2, true, json!({ "pem": "p" })),
            row(3, false, json!({ "dns_group": "d" })),
        ];
        let custom = "- rule_group: x\n- pem: p\n- dns_group: d\n- certificate_source: c\n- certificate_source: c\n";
        let msgs: Vec<_> = name_clashes(&managed, custom, "")
            .into_iter()
            .map(|p| p.message)
            .collect();
        assert_eq!(
            msgs,
            [
                "rule group `x` is already defined by the panel's rule group `x`",
                "pem `p` is already defined by the panel's PEM `p`",
                "dns group `d` is already defined by the panel's DNS group `d`",
                "certificate source `c` is already defined by the custom entry at line 4",
            ]
        );
    }

    #[test]
    fn control_names_are_shared_by_servers_and_client_groups() {
        let managed = [
            row(1, true, json!({ "name": "x", "address": "a:1" })),
            row(2, true, json!({ "client_group": "y" })),
        ];
        let custom = "- name: x\n  address: b:2\n- name: y\n  address: c:3\n";
        let p = name_clashes(&managed, custom, "");
        assert_eq!(p.len(), 2);
        assert_eq!(
            p[0].message,
            "name `x` is already defined by the panel's listener `x`"
        );
        assert_eq!(
            p[1].message,
            "name `y` is already defined by the panel's exit `y`"
        );
        assert_eq!(p[1].line, Some(3));
    }

    #[test]
    fn unnamed_entries_never_clash() {
        let managed = [
            row(1, true, json!({ "address": "a:1" })),
            row(2, true, json!({ "address": "a:1" })),
            row(3, true, json!({ "name": 5 })),
            row(4, true, json!({ "name": 5 })),
        ];
        assert!(
            name_clashes(
                &managed,
                "- address: a:1\n- address: a:1\n",
                "- address: a:1\n"
            )
            .is_empty()
        );
    }

    #[test]
    fn main_only_clash_is_ignored() {
        let main = "- name: edge\n- name: edge\n";
        assert!(name_clashes(&[], "", main).is_empty());
        // Still reported once a managed row or custom item is involved.
        assert_eq!(name_clashes(&[], "- name: edge\n", main).len(), 2);
    }

    #[test]
    fn clash_between_two_custom_items() {
        let custom = "- name: edge\n  address: a:1\n- address: b:2\n- name: edge\n";
        let p = name_clashes(&[], custom, "");
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].line, Some(4));
        assert!(p[0].message.contains("custom entry at line 1"));
    }

    #[test]
    fn one_item_repeating_a_name_is_not_a_clash() {
        let managed = [row(1, true, json!({ "name": "x", "client_group": "x" }))];
        assert!(name_clashes(&managed, "- name: y\n  pem: y\n", "").is_empty());
    }

    #[test]
    fn entry_names_reads_top_level_strings() {
        let got = entry_names(&json!({ "name": "a", "protocol": { "name": "n" }, "pem": "p" }));
        assert_eq!(
            got,
            vec![("name", "a".to_string()), ("pem", "p".to_string())]
        );
    }

    /// Each refusal confirmed with the pinned shoes 0.3.7: "invalid or
    /// duplicate control name: GLOBAL", "client group already exists: direct".
    #[test]
    fn reserved_names_are_refused() {
        let managed = [
            row(1, true, json!({ "name": "GLOBAL", "address": "a:1" })),
            row(
                2,
                false,
                json!({ "client_group": "direct", "client_proxies": [client("REJECT")] }),
            ),
            row(3, true, json!({ "client_group": "DIRECT" })),
        ];
        let got: Vec<_> = name_clashes(&managed, "- device_name: t\n  name: REJECT\n", "")
            .into_iter()
            .map(|p| (p.message, p.line))
            .collect();
        assert_eq!(
            got,
            [
                (
                    "name `GLOBAL` is reserved by shoes' controller, in the panel's listener `GLOBAL`".to_string(),
                    None
                ),
                (
                    "client group `direct` is shoes' built-in group, in the panel's exit `direct`".to_string(),
                    None
                ),
                (
                    "name `REJECT` is reserved by shoes' controller, in the panel's exit `direct`".to_string(),
                    None
                ),
                (
                    "client group `DIRECT` is reserved by shoes' controller, in the panel's exit `DIRECT`"
                        .to_string(),
                    None
                ),
                (
                    "name `REJECT` is reserved by shoes' controller, in the custom entry at line 1"
                        .to_string(),
                    Some(1)
                ),
            ]
        );
        // Only the control names are reserved, in their exact case, and only
        // a group can't be `direct`.
        let fine = [
            row(1, true, json!({ "rule_group": "GLOBAL", "rules": [] })),
            row(2, true, json!({ "name": "direct", "address": "a:1" })),
            row(3, true, json!({ "client_group": "global" })),
        ];
        assert!(name_clashes(&fine, "", "").is_empty());
        // main.yaml is the hub's: not reported.
        assert!(name_clashes(&[], "", "- name: GLOBAL\n  address: a:1\n").is_empty());
    }

    fn client(name: &str) -> Value {
        json!({ "name": name, "protocol": { "type": "direct" } })
    }

    #[test]
    fn inline_member_clashes_with_server_name() {
        let managed = [
            row(
                1,
                true,
                json!({ "client_group": "g", "client_proxies": [client("edge"), "other"] }),
            ),
            row(2, true, json!({ "name": "edge", "address": "a:1" })),
        ];
        let p = name_clashes(&managed, "", "");
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(
            p[0].message,
            "name `edge` is already defined by the panel's exit `g`"
        );
    }

    #[test]
    fn inline_rule_client_clashes_with_group() {
        let managed = [
            row(
                1,
                true,
                json!({ "address": "a:1", "rules": [{
                    "masks": "0.0.0.0/0",
                    "action": "allow",
                    "client_chain": [client("nl")],
                }] }),
            ),
            row(
                2,
                true,
                json!({ "client_group": "nl", "client_proxies": ["direct"] }),
            ),
        ];
        let p = name_clashes(&managed, "", "");
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(
            p[0].message,
            "client group `nl` is already defined by the panel's listener at a:1"
        );
    }

    #[test]
    fn pool_and_wireguard_chain_clients_are_named() {
        let wg = json!({
            "name": "wg",
            "protocol": { "type": "wireguard", "peer_client_chain": [client("hop")] },
        });
        let entry = json!({
            "address": "a:1",
            "rules": { "masks": "0.0.0.0/0", "client_chains": [
                { "chain": [{ "pool": [client("p1"), "grp", client("p2")] }, wg] },
                client("last"),
            ] },
        });
        // The WireGuard client's own chain is visited before the client.
        assert_eq!(
            inline_client_names(&entry),
            ["p1", "p2", "hop", "wg", "last"]
        );
    }

    #[test]
    fn nested_places_are_walked_in_shoes_order() {
        let entry = json!({
            "name": "srv",
            "address": "a:1",
            "protocol": {
                "type": "tls",
                "tls_targets": {
                    "b.example": { "protocol": { "type": "socks" }, "override_rule": {
                        "mask": "0.0.0.0/0", "client_proxy": client("tb") } },
                    "a.example": { "protocol": { "type": "socks" }, "override_rules": [{
                        "masks": "0.0.0.0/0", "client_chain": client("ta") }] },
                },
                "default_tls_target": { "protocol": { "type": "socks" }, "override_rules": [{
                    "masks": "0.0.0.0/0", "client_chain": client("td") }] },
                "shadowtls_targets": { "s": {
                    "password": "p",
                    "handshake": { "address": "x:443", "client_chain": [client("sh")] },
                    "protocol": { "type": "socks" },
                } },
                "reality_targets": { "r": {
                    "private_key": "k", "dest": "x:443",
                    "dest_client_chain": client("rd"),
                    "protocol": { "type": "websocket", "targets": [{
                        "protocol": { "type": "socks" },
                        "override_rules": [{ "masks": "0.0.0.0/0", "client_chain": client("ws") }],
                    }] },
                } },
            },
            "dns": { "servers": [
                "system",
                { "url": "tls://1.1.1.1", "client_chain": client("dns") },
            ] },
        });
        assert_eq!(
            inline_client_names(&entry),
            ["ta", "tb", "td", "sh", "ws", "rd", "dns"]
        );
        let tun = json!({ "device_name": "t", "rules": [{ "masks": "::/0", "client_chain": client("t1") }],
            "dns": { "server": { "url": "udp://1.1.1.1", "client_chain": client("t2") } } });
        assert_eq!(inline_client_names(&tun), ["t1", "t2"]);
        let rg = json!({ "rule_group": "r", "rules": [{ "masks": "::/0", "client_chain": client("rg") }] });
        assert_eq!(inline_client_names(&rg), ["rg"]);
        let dg = json!({ "dns_group": "d", "dns_server": { "url": "udp://1.1.1.1", "client_chain": client("dg") } });
        assert_eq!(inline_client_names(&dg), ["dg"]);
        let grp = json!({ "client_group": "g", "client_proxy": client("m") });
        assert_eq!(inline_client_names(&grp), ["m"]);
    }

    #[test]
    fn group_references_are_not_names() {
        let entry = json!({
            "client_group": "g",
            "client_proxies": ["a", "direct"],
        });
        assert!(inline_client_names(&entry).is_empty());
        let entry = json!({ "address": "a:1", "rules": [
            "some-group",
            { "masks": "0.0.0.0/0", "client_chain": ["x", { "pool": ["y", "z"] }] },
        ] });
        assert!(inline_client_names(&entry).is_empty());
        assert!(entry_names(&entry).is_empty());
    }

    #[test]
    fn own_names_leave_out_inline_clients() {
        let entry = json!({ "client_group": "g", "client_proxies": [client("m")] });
        assert_eq!(own_names(&entry), [("client_group", "g".to_string())]);
        assert_eq!(
            entry_names(&entry),
            [("client_group", "g".to_string()), (INLINE, "m".to_string())]
        );
    }

    #[test]
    fn unnamed_inline_clients_never_clash() {
        let bare = json!({ "protocol": { "type": "direct" } });
        let managed = [
            row(
                1,
                true,
                json!({ "client_group": "a", "client_proxies": [bare, bare] }),
            ),
            row(
                2,
                true,
                json!({ "client_group": "b", "client_proxies": [bare] }),
            ),
        ];
        assert!(name_clashes(&managed, "", "").is_empty());
    }

    #[test]
    fn repeated_inline_name_in_one_entry_clashes() {
        let managed = [row(
            4,
            true,
            json!({ "client_group": "g", "client_proxies": [client("a"), client("a")] }),
        )];
        let p = name_clashes(&managed, "", "");
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(
            p[0].message,
            "name `a` is defined more than once in the panel's exit `g`"
        );
    }

    #[test]
    fn custom_inline_names_clash() {
        let custom = "- client_group: g1\n  client_proxies:\n    - name: nl\n      protocol:\n        type: direct\n\
- address: a:1\n  rules:\n    - masks: 0.0.0.0/0\n      client_chain:\n        - pool:\n            - name: nl\n              protocol:\n                type: direct\n";
        let p = name_clashes(&[], custom, "");
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(p[0].line, Some(6));
        assert_eq!(
            p[0].message,
            "name `nl` is already defined by the custom entry at line 1"
        );
    }

    #[test]
    fn inline_name_clashes_with_its_own_item() {
        let member = client("g");
        let managed = [row(
            1,
            true,
            json!({ "client_group": "g", "client_proxies": [member] }),
        )];
        let p = name_clashes(&managed, "", "");
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(
            p[0].message,
            "name `g` is defined more than once in the panel's exit `g`"
        );

        let managed = [row(
            2,
            true,
            json!({ "name": "edge", "address": "a:1", "rules": [{
                "masks": "0.0.0.0/0", "client_chain": client("edge") }] }),
        )];
        let p = name_clashes(&managed, "", "");
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(
            p[0].message,
            "name `edge` is defined more than once in the panel's listener `edge`"
        );
    }

    #[test]
    fn block_rule_clients_claim_nothing() {
        let managed = [
            row(1, true, json!({ "name": "edge", "address": "a:1" })),
            row(
                2,
                true,
                json!({ "address": "a:2", "rules": [{
                    "masks": "0.0.0.0/0", "action": "block", "client_chain": client("edge") }] }),
            ),
        ];
        assert!(name_clashes(&managed, "", "").is_empty());
        let allow = json!({ "rules": [{ "action": "allow", "client_chain": client("a") }] });
        assert_eq!(inline_client_names(&allow), ["a"]);
    }

    /// Confirmed with the pinned shoes 0.3.7: a `rule_source_group: x` beside
    /// a `rule_group: x` is "duplicate or empty rule group name: x", and so
    /// are two `rule_source_group: x`.
    #[test]
    fn rule_groups_and_rule_set_groups_share_names() {
        let managed = [row(
            1,
            true,
            json!({ "rule_group": "x", "rules": [{ "masks": "a.example", "action": "block" }] }),
        )];
        let p = name_clashes(&managed, "- rule_source_group: x\n  rules: [a.srs]\n", "");
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(p[0].line, Some(1));
        assert_eq!(
            p[0].message,
            "rule-set group `x` is already defined by the panel's rule group `x`"
        );
        let managed = [
            row(
                1,
                true,
                json!({ "rule_source_group": "y", "rules": ["a.srs"] }),
            ),
            row(
                2,
                true,
                json!({ "rule_source_group": "y", "rules": ["b.srs"] }),
            ),
            row(3, true, json!({ "rule_group": "y", "rules": [] })),
        ];
        let msgs: Vec<_> = name_clashes(&managed, "", "")
            .into_iter()
            .map(|p| p.message)
            .collect();
        assert_eq!(
            msgs,
            [
                "rule-set group `y` is already defined by the panel's rule-set group `y`",
                "rule group `y` is already defined by the panel's rule-set group `y`",
            ]
        );
        // Still apart from the other namespaces.
        let managed = [
            row(
                1,
                true,
                json!({ "rule_source_group": "z", "rules": ["a.srs"] }),
            ),
            row(
                2,
                true,
                json!({ "client_group": "z", "client_chains": ["direct"] }),
            ),
            row(
                3,
                true,
                json!({ "dns_group": "z", "dns_servers": ["system"] }),
            ),
        ];
        assert!(name_clashes(&managed, "", "").is_empty());
    }

    /// A client group's `{name, chain}` member claims a control name
    /// (src/control/catalog.rs:229-243 at v0.3.7), so it clashes with a
    /// listener's name: the pinned shoes 0.3.7 says "invalid or duplicate
    /// control name: edge".
    #[test]
    fn named_chain_member_clashes_with_server_name() {
        let managed = [
            row(
                1,
                true,
                json!({ "client_group": "g", "type": "selector", "client_chains": [
                    { "name": "edge", "chain": ["nl", "direct"] },
                    { "chain": ["direct"] },
                ] }),
            ),
            row(2, true, json!({ "name": "edge", "address": "a:1" })),
        ];
        let p = name_clashes(&managed, "", "");
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(
            p[0].message,
            "name `edge` is already defined by the panel's exit `g`"
        );
        // The group's own name repeated by a member is a clash in one entry.
        let managed = [row(
            1,
            true,
            json!({ "client_group": "g", "client_chain": { "name": "g", "chain": ["direct"] } }),
        )];
        let p = name_clashes(&managed, "", "");
        assert_eq!(p.len(), 1, "{p:?}");
        assert_eq!(
            p[0].message,
            "name `g` is defined more than once in the panel's exit `g`"
        );
    }

    #[test]
    fn group_chains_are_walked_into_chain_and_pool() {
        let entry = json!({ "client_group": "g", "client_chains": [
            { "name": "m1", "chain": [{ "pool": [client("p1"), "x"] }, client("h2")] },
            { "chain": [client("only")] },
            "nl",
        ] });
        // The members' names first (shoes claims them right after the
        // group's), then the inline clients in visit order.
        assert_eq!(inline_client_names(&entry), ["m1", "p1", "h2", "only"]);
        // One sequential chain `[a, b]`, with an inline hop.
        let entry = json!({ "client_group": "g", "client_chain": ["nl", client("h")] });
        assert_eq!(inline_client_names(&entry), ["h"]);
        // The deprecated spelling walks as before.
        let entry = json!({ "client_group": "g", "client_proxies": [client("a"), { "pool": [client("b")] }] });
        assert_eq!(inline_client_names(&entry), ["a", "b"]);
        // A `name` beside `chain` in a rule's chain is no member: rules have
        // no named alternatives.
        let entry = json!({ "address": "a:1", "rules": [{ "masks": "::/0",
            "client_chains": [{ "name": "n", "chain": [client("c")] }] }] });
        assert_eq!(inline_client_names(&entry), ["c"]);
        // DNS's `client_chains` alias.
        let entry = json!({ "dns_group": "d", "dns_servers": [{ "url": "tls://1.1.1.1",
            "client_chains": [{ "chain": [client("d1")] }] }] });
        assert_eq!(inline_client_names(&entry), ["d1"]);
    }
}
