//! Unique names, in the namespaces shoes 0.3.6 itself uses.
//!
//! shoes refuses a duplicate within each of these: rule groups
//! (`rule group already exists`, src/config/validate.rs:~159), named PEMs
//! (`named pem already exists`, validate.rs:~194 and src/config/pem.rs:~151),
//! DNS groups (`dns group already exists`, validate.rs:~203) and certificate
//! sources (`invalid or duplicate certificate_source name`,
//! src/certificates/mod.rs:572-581). Client groups and the explicit `name` of
//! servers and TUNs share one set of control names (`claim` in
//! src/control/catalog.rs:210-260, "invalid or duplicate control name"); the
//! hub always has a controller, so that set is always live, and a client group
//! also has its own map (validate.rs:~173). Kinds in different namespaces
//! don't clash: a `rule_group: x` and a `client_group: x` are fine. This looks
//! across the form-managed rows (enabled or not, so re-enabling one can never
//! clash), the custom text and main.yaml. A clash between two main.yaml items
//! is not reported: the panel can't edit that file and `shoes check` catches
//! real duplicates there. Names that shoes derives (`inbound-N`, `tun-N`,
//! `client-N-k`) and names of nested clients aren't checked here.

use std::collections::HashMap;

use saphyr::{MarkedYamlOwned, YamlDataOwned};
use serde_json::Value;

use super::managed::{ManagedEntry, load_unresolved, resolve_scalar};
use super::render::validate_custom;
use super::{Problem, ProblemSource};

/// The top-level keys whose string value defines a name.
const NAME_KEYS: [&str; 6] = [
    "name",
    "client_group",
    "rule_group",
    "pem",
    "dns_group",
    "certificate_source",
];

/// The names an entry defines: its top-level `name`, `client_group`,
/// `rule_group`, `pem`, `dns_group`, `certificate_source` string values.
pub fn defined_names(entry: &Value) -> Vec<(&'static str, String)> {
    let Some(map) = entry.as_object() else {
        return Vec::new();
    };
    NAME_KEYS
        .iter()
        .filter_map(|key| Some((*key, map.get(*key)?.as_str()?.to_string())))
        .collect()
}

/// The namespace a defining key belongs to, and how messages call the kind.
fn namespace(key: &str) -> (&'static str, &'static str) {
    match key {
        "name" => ("control", "name"),
        "client_group" => ("control", "client group"),
        "rule_group" => ("rule_group", "rule group"),
        "pem" => ("pem", "pem"),
        "dns_group" => ("dns_group", "dns group"),
        _ => ("certificate_source", "certificate source"),
    }
}

/// Where a name is defined.
#[derive(Clone, Copy)]
enum Place {
    Managed(u32),
    Custom(u32),
    Main(u32),
}

impl Place {
    fn describe(self) -> String {
        match self {
            Place::Managed(id) => format!("panel entry {id}"),
            Place::Custom(line) => format!("the custom entry at line {line}"),
            Place::Main(line) => format!("main.yaml line {line}"),
        }
    }

    fn line(self) -> Option<u32> {
        match self {
            Place::Custom(line) => Some(line),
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
    items
        .iter()
        .map(|item| {
            let line = item.span.start.line() as u32;
            let mut names = Vec::new();
            if let YamlDataOwned::Mapping(map) = &item.data {
                for (key, value) in map.iter() {
                    if let Some(k) =
                        string_value(key).and_then(|k| NAME_KEYS.iter().find(|n| **n == k))
                        && let Some(name) = string_value(value)
                    {
                        names.push((*k, name.to_string()));
                    }
                }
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
        .map(|row| (Place::Managed(row.id), defined_names(&row.entry)))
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
        let mut seen_here: Vec<(&str, &str)> = Vec::new();
        for (key, name) in names {
            let (ns, label) = namespace(key);
            let id = (ns, name.as_str());
            if seen_here.contains(&id) {
                continue;
            }
            seen_here.push(id);
            match first.get(&id) {
                Some(Place::Main(_)) if matches!(place, Place::Main(_)) => {}
                Some(other) => problems.push(Problem {
                    source: ProblemSource::Rules,
                    line: place.line().or_else(|| other.line()),
                    entry: None,
                    message: format!(
                        "{label} `{name}` is already defined by {}",
                        other.describe()
                    ),
                }),
                None => {
                    first.insert(id, *place);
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
            "name `edge` is already defined by panel entry 3"
        );
    }

    #[test]
    fn clash_with_main() {
        let managed = [row(1, true, json!({ "name": "edge" }))];
        let main = "- name: edge\n  address: a:1\n";
        let p = name_clashes(&managed, "", main);
        assert_eq!(p.len(), 1);
        assert!(p[0].message.contains("`edge`"));
        assert!(p[0].message.contains("panel entry 1"));
        let p = name_clashes(&[], "- name: edge\n", main);
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].line, Some(1));
        assert!(p[0].message.contains("custom entry at line 1"));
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
                "rule group `x` is already defined by panel entry 1",
                "pem `p` is already defined by panel entry 2",
                "dns group `d` is already defined by panel entry 3",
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
        assert_eq!(p[0].message, "name `x` is already defined by panel entry 1");
        assert_eq!(p[1].message, "name `y` is already defined by panel entry 2");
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
    fn defined_names_reads_top_level_strings() {
        let got = defined_names(&json!({ "name": "a", "protocol": { "name": "n" }, "pem": "p" }));
        assert_eq!(
            got,
            vec![("name", "a".to_string()), ("pem", "p".to_string())]
        );
    }
}
