//! Form-managed entries and their rendering into `panel.shoes.yaml`.
//!
//! A managed entry holds the object exactly as shoes reads it, stored as
//! JSON. Rendering is deterministic: keys keep the stored object's order
//! (`serde_json` runs with `preserve_order`), and strings are quoted whenever
//! a YAML reader could take them for something else.

use saphyr::{ScalarOwned, YamlOwned};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// One form-managed row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManagedEntry {
    pub id: u32,
    pub enabled: bool,
    #[serde(default)]
    pub note: String,
    /// A JSON object, in shoes' own shape.
    pub entry: Value,
}

/// Render the enabled rows, in order, each preceded by `# managed: <id>`.
/// Disabled rows are not rendered. Empty when nothing is enabled.
pub fn render_managed(entries: &[ManagedEntry]) -> String {
    let mut out = String::new();
    for row in entries.iter().filter(|r| r.enabled) {
        out.push_str(&format!("# managed: {}\n", row.id));
        out.push_str(&render_item(&row.entry));
    }
    out
}

/// Render one entry as a block sequence item (`- key: …`); ends with `\n`.
pub fn render_item(entry: &Value) -> String {
    let mut out = String::new();
    emit(entry, 2, "- ", &mut out);
    out
}

/// The kind shoes gives an entry, picked by key presence in shoes' order.
pub fn entry_kind(entry: &Value) -> &'static str {
    let has = |keys: &[&str]| {
        entry
            .as_object()
            .is_some_and(|m| keys.iter().any(|k| m.contains_key(*k)))
    };
    if has(&["clash_api_address", "clash_api_path"]) {
        "clash_api"
    } else if has(&["cache_file_path"]) {
        "cache_file"
    } else if has(&["global_limits"]) {
        "global_limits"
    } else if has(&["certificate_source"]) {
        "certificate_source"
    } else if has(&["pem"]) {
        "pem"
    } else if has(&["client_group"]) {
        "client_group"
    } else if has(&["rule_group"]) {
        "rule_group"
    } else if has(&["dns_group"]) {
        "dns_group"
    } else if has(&["device_name", "device_fd"]) {
        "tun"
    } else {
        "server"
    }
}

/// A loaded YAML node as the JSON value shoes' serde would see. Fails on
/// what JSON can't hold: tags, non-string keys, non-finite floats.
pub fn yaml_to_json(y: &YamlOwned) -> Result<Value, String> {
    Ok(match y {
        YamlOwned::Value(ScalarOwned::Null) => Value::Null,
        YamlOwned::Value(ScalarOwned::Boolean(b)) => Value::Bool(*b),
        YamlOwned::Value(ScalarOwned::Integer(i)) => Value::from(*i),
        YamlOwned::Value(ScalarOwned::FloatingPoint(f)) => serde_json::Number::from_f64(f.0)
            .map(Value::Number)
            .ok_or_else(|| format!("{} can't be stored as JSON", f.0))?,
        YamlOwned::Value(ScalarOwned::String(s)) => Value::String(s.clone()),
        YamlOwned::Representation(s, _, _) => Value::String(s.clone()),
        YamlOwned::Sequence(a) => {
            Value::Array(a.iter().map(yaml_to_json).collect::<Result<_, _>>()?)
        }
        YamlOwned::Mapping(m) => {
            let mut out = serde_json::Map::with_capacity(m.len());
            for (k, v) in m.iter() {
                let Value::String(key) = yaml_to_json(k)? else {
                    return Err("mapping keys must be strings".to_string());
                };
                out.insert(key, yaml_to_json(v)?);
            }
            Value::Object(out)
        }
        YamlOwned::Tagged(..) => return Err("YAML tags aren't supported here".to_string()),
        _ => return Err("this YAML node can't be stored as JSON".to_string()),
    })
}

fn pad(n: usize) -> String {
    " ".repeat(n)
}

/// A value that fits on the line of its key or dash: scalars and empty
/// containers.
fn inline(v: &Value) -> Option<String> {
    match v {
        Value::Null => Some("null".into()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) => Some(scalar_string(s)),
        Value::Array(a) if a.is_empty() => Some("[]".into()),
        Value::Object(o) if o.is_empty() => Some("{}".into()),
        _ => None,
    }
}

/// Emit a block node. `lead` starts the first line (the caller's indent plus
/// `- `, or nothing for a nested mapping); later lines start at `indent`.
fn emit(v: &Value, indent: usize, lead: &str, out: &mut String) {
    if let Some(text) = inline(v) {
        out.push_str(lead);
        out.push_str(&text);
        out.push('\n');
        return;
    }
    match v {
        Value::Object(map) => {
            for (i, (k, val)) in map.iter().enumerate() {
                let start = if i == 0 { lead.to_owned() } else { pad(indent) };
                out.push_str(&start);
                out.push_str(&scalar_string(k));
                match inline(val) {
                    Some(text) => {
                        out.push_str(": ");
                        out.push_str(&text);
                        out.push('\n');
                    }
                    None => {
                        out.push_str(":\n");
                        emit(val, indent + 2, &pad(indent + 2), out);
                    }
                }
            }
        }
        Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                let start = if i == 0 { lead.to_owned() } else { pad(indent) };
                emit(item, indent + 2, &format!("{start}- "), out);
            }
        }
        _ => unreachable!("scalars are inline"),
    }
}

/// A string as a YAML scalar: plain when nothing could misread it, else
/// JSON-quoted (valid YAML double-quoted).
fn scalar_string(s: &str) -> String {
    if is_plain_safe(s) {
        s.to_owned()
    } else {
        serde_json::to_string(s).expect("a string always serializes")
    }
}

fn is_plain_safe(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    let first_ok = first.is_ascii_alphanumeric() || "_./+-".contains(first);
    let rest_ok = chars.all(|c| c.is_ascii_alphanumeric() || "_./+@:-".contains(c));
    if !(first_ok && rest_ok) || s == "-" || s.ends_with(':') {
        return false;
    }
    !(is_reserved_word(s) || looks_numeric(s) || looks_like_date(s))
}

fn is_reserved_word(s: &str) -> bool {
    matches!(
        s.to_ascii_lowercase().as_str(),
        "y" | "n" | "yes" | "no" | "on" | "off" | "true" | "false" | "null" | "~"
    )
}

fn looks_numeric(s: &str) -> bool {
    let t = s.strip_prefix(['+', '-']).unwrap_or(s);
    let lower = t.to_ascii_lowercase();
    if matches!(lower.as_str(), ".inf" | ".nan" | "inf" | "nan" | "infinity") {
        return true;
    }
    if s.parse::<f64>().is_ok() {
        return true;
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(digits) = lower.strip_prefix(prefix)
            && !digits.is_empty()
            && digits.chars().all(|c| c.is_digit(radix) || c == '_')
        {
            return true;
        }
    }
    // YAML 1.1: `1_000`, and sexagesimal `1:30` / `190:20:30.15`.
    if t.starts_with(|c: char| c.is_ascii_digit()) {
        if t.chars().all(|c| c.is_ascii_digit() || c == '_') {
            return true;
        }
        let (whole, _frac) = t.split_once('.').unwrap_or((t, ""));
        let parts: Vec<&str> = whole.split(':').collect();
        if parts.len() > 1
            && parts
                .iter()
                .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
            && !t.contains(|c: char| c.is_ascii_alphabetic())
            && t.matches('.').count() <= 1
        {
            return true;
        }
    }
    false
}

fn looks_like_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 10
        && b[..4].iter().all(u8::is_ascii_digit)
        && b[4] == b'-'
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[7] == b'-'
        && b[8..10].iter().all(u8::is_ascii_digit)
}

#[cfg(test)]
mod tests {
    use super::*;
    use saphyr::LoadableYamlNode;
    use serde_json::json;
    use std::path::Path;

    fn to_json(y: &YamlOwned) -> Value {
        yaml_to_json(y).unwrap_or_else(|e| panic!("{e}: {y:?}"))
    }

    fn load(text: &str) -> Option<Vec<Value>> {
        let docs = YamlOwned::load_from_str(text).ok()?;
        docs.iter()
            .map(|d| matches!(d, YamlOwned::Sequence(_)).then(|| to_json(d)))
            .collect::<Option<Vec<_>>>()
            .map(|v| {
                v.into_iter()
                    .flat_map(|d| d.as_array().cloned().unwrap())
                    .collect()
            })
    }

    #[test]
    fn render_round_trips_fixtures() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../schema/fixtures/shoes-v0.3.6");
        let mut checked = 0;
        let mut skipped = Vec::new();
        for file in std::fs::read_dir(&dir).unwrap() {
            let path = file.unwrap().path();
            if path.extension().is_none_or(|e| e != "yaml") {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            let Some(entries) = load(&text).filter(|e| e.iter().all(Value::is_object)) else {
                skipped.push(name);
                continue;
            };
            for entry in entries {
                let rendered = render_item(&entry);
                let back = load(&rendered)
                    .unwrap_or_else(|| panic!("{name}: rendered text does not load:\n{rendered}"));
                assert_eq!(back, vec![entry], "{name}:\n{rendered}");
                checked += 1;
            }
        }
        eprintln!("skipped fixtures: {skipped:?}");
        assert!(checked > 50, "only {checked} entries checked");
    }

    #[test]
    fn render_quotes_ambiguous_strings() {
        for s in [
            "yes",
            "No",
            "null",
            "~",
            "0123",
            "1e3",
            "1:2",
            "#x",
            "-",
            "",
            " lead",
            "a: b",
            "[x]",
            "*a",
            "&a",
            "!t",
            "|",
            ">",
            "@x",
            "`x",
            "TRUE",
            "0x1F",
            "1_000",
            ".inf",
            "2001-12-14",
            "a:",
        ] {
            let rendered = render_item(&json!({ "k": s }));
            assert!(
                rendered.starts_with("- k: \"") || s.is_empty() && rendered == "- k: \"\"\n",
                "{s:?} should be quoted: {rendered}"
            );
            assert_eq!(load(&rendered), Some(vec![json!({ "k": s })]), "{s:?}");
        }
        for s in ["vless", "0.0.0.0:443", "example.com", "/etc/x.pem"] {
            let rendered = render_item(&json!({ "k": s }));
            assert_eq!(rendered, format!("- k: {s}\n"));
            assert_eq!(load(&rendered), Some(vec![json!({ "k": s })]), "{s:?}");
        }
    }

    #[test]
    fn render_managed_skips_disabled_and_marks_ids() {
        let rows = [
            ManagedEntry {
                id: 3,
                enabled: true,
                note: String::new(),
                entry: json!({"address": "0.0.0.0:443", "protocol": {"type": "socks"}}),
            },
            ManagedEntry {
                id: 5,
                enabled: false,
                note: "off".into(),
                entry: json!({"address": "0.0.0.0:444"}),
            },
        ];
        assert_eq!(
            render_managed(&rows),
            "# managed: 3\n- address: 0.0.0.0:443\n  protocol:\n    type: socks\n"
        );
        assert_eq!(render_managed(&[]), "");
    }

    #[test]
    fn render_is_deterministic() {
        let entry = json!({"z": 1, "a": [{"b": true, "a": null}, "x"], "m": {"k": 2.5}});
        let first = render_item(&entry);
        assert_eq!(first, render_item(&entry));
        assert_eq!(
            first,
            "- z: 1\n  a:\n    - b: true\n      a: null\n    - x\n  m:\n    k: 2.5\n"
        );
    }

    #[test]
    fn empty_containers() {
        let entry = json!({"a": {}, "b": [], "c": [[], {}]});
        let rendered = render_item(&entry);
        assert_eq!(rendered, "- a: {}\n  b: []\n  c:\n    - []\n    - {}\n");
        assert_eq!(load(&rendered), Some(vec![entry]));
    }

    #[test]
    fn nested_sequences_round_trip() {
        let entry = json!({"a": [["x", "y"], [{"p": 1, "q": [1, 2]}]]});
        let rendered = render_item(&entry);
        assert_eq!(load(&rendered), Some(vec![entry]), "{rendered}");
    }

    #[test]
    fn yaml_to_json_refuses_what_json_cant_hold() {
        for text in ["- !t x\n", "- {1: a}\n", "- .nan\n"] {
            let docs = YamlOwned::load_from_str(text).unwrap();
            assert!(yaml_to_json(&docs[0]).is_err(), "{text:?}");
        }
    }

    #[test]
    fn entry_kind_follows_shoes_order() {
        assert_eq!(entry_kind(&json!({"pem": "x", "path": "y"})), "pem");
        assert_eq!(
            entry_kind(&json!({"address": "a", "protocol": {}})),
            "server"
        );
        assert_eq!(entry_kind(&json!({"device_name": "tun0"})), "tun");
        assert_eq!(
            entry_kind(&json!({"rule_group": "g", "rules": []})),
            "rule_group"
        );
        assert_eq!(entry_kind(&json!({"clash_api_path": "p"})), "clash_api");
        assert_eq!(entry_kind(&json!({"client_group": "c"})), "client_group");
        assert_eq!(entry_kind(&json!({"cache_file_path": "p"})), "cache_file");
        assert_eq!(entry_kind(&json!({"global_limits": {}})), "global_limits");
        assert_eq!(
            entry_kind(&json!({"certificate_source": "s"})),
            "certificate_source"
        );
        assert_eq!(entry_kind(&json!({"dns_group": "d"})), "dns_group");
    }
}
