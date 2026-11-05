//! One namespace for the names entries define.
//!
//! shoes 0.3.6 keeps separate maps for `client_group`, `rule_group`, `pem` and
//! `dns_group` (src/config/validate.rs). One namespace is a deliberate panel
//! rule (spec 27), stricter than shoes, so that a name means one thing to a
//! form operator. This looks across the form-managed rows (enabled or not, so
//! re-enabling one can never clash), the custom text and main.yaml. A clash
//! between two main.yaml items is not reported: the panel can't edit that file
//! and `shoes check` catches real duplicates there.

use std::collections::HashMap;

use saphyr::{LoadableYamlNode, MarkedYamlOwned, YamlDataOwned};
use serde_json::Value;

use super::managed::ManagedEntry;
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

/// The names each top-level mapping item of a YAML list defines, with the
/// item's start line. Text that isn't a list of mappings yields nothing: the
/// other checks report that.
fn yaml_names(text: &str) -> Vec<(u32, Vec<String>)> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let Ok(docs) = MarkedYamlOwned::load_from_str(text) else {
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
                    if key.data.as_str().is_some_and(|k| NAME_KEYS.contains(&k))
                        && let Some(name) = value.data.as_str()
                    {
                        names.push(name.to_string());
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
    let mut defs: Vec<(Place, Vec<String>)> = managed
        .iter()
        .map(|row| {
            let names = defined_names(&row.entry).into_iter().map(|(_, n)| n);
            (Place::Managed(row.id), names.collect())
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

    let mut first: HashMap<&str, Place> = HashMap::new();
    let mut problems = Vec::new();
    for (place, names) in &defs {
        let mut seen_here: Vec<&str> = Vec::new();
        for name in names {
            if seen_here.contains(&name.as_str()) {
                continue;
            }
            seen_here.push(name);
            match first.get(name.as_str()) {
                Some(Place::Main(_)) if matches!(place, Place::Main(_)) => {}
                Some(other) => problems.push(Problem {
                    source: ProblemSource::Rules,
                    line: place.line().or_else(|| other.line()),
                    entry: None,
                    message: format!("name `{name}` is already defined by {}", other.describe()),
                }),
                None => {
                    first.insert(name, *place);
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
    fn distinct_kinds_share_one_namespace() {
        let managed = [row(1, true, json!({ "rule_group": "x", "rules": [] }))];
        let p = name_clashes(&managed, "- name: x\n  address: a:1\n", "");
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].line, Some(1));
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
