//! Form-managed entries and their rendering into `panel.shoes.yaml`.
//!
//! A managed entry holds the object exactly as shoes reads it, stored as
//! JSON. Rendering is deterministic: keys keep the stored object's order
//! (`serde_json` runs with `preserve_order`), and strings are quoted whenever
//! a YAML reader could take them for something else. Reading YAML back
//! ([`load_yaml`], [`yaml_to_json`]) follows shoes' own YAML crate.

use saphyr::{LoadableYamlNode, ScalarOwned, ScalarStyle, Tag, YamlLoader, YamlOwned};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// One form-managed row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct ManagedEntry {
    pub id: u32,
    pub enabled: bool,
    // Old stored rows may lack it; the hub always sends it.
    #[serde(default)]
    #[schema(required = true)]
    pub note: String,
    /// A JSON object, in shoes' own shape.
    pub entry: Value,
    /// Set on a listener shared with users (spec 31): a random id, under
    /// which the hub keeps what each user has on it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub users: Option<String>,
    /// The ports for users' copies of it, when it isn't WireGuard's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub user_ports: Option<UserPorts>,
}

/// A range of ports, both ends in it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct UserPorts {
    pub first: u16,
    pub last: u16,
}

impl UserPorts {
    pub fn count(self) -> u16 {
        self.last.saturating_sub(self.first).saturating_add(1)
    }

    /// Port `n` of them, from 0.
    pub fn port(self, n: u16) -> Option<u16> {
        self.first.checked_add(n).filter(|p| *p <= self.last)
    }

    pub fn overlaps(self, other: UserPorts) -> bool {
        self.first <= other.last && other.first <= self.last
    }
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

/// The kind shoes gives an entry, picked by key presence in shoes' order
/// (`Config::deserialize`, src/config/types/groups.rs:707-830 at v0.3.7).
/// `global_limits` is the old name of `global_settings` (its serde alias,
/// :712-730), so both keys are the kind `global_settings`. A top-level
/// `rule_cache_dir`, which shoes refuses before anything else (:707-711),
/// gets no kind of its own: it falls through to whatever its other keys make
/// it, and `shoes check` refuses it.
pub fn entry_kind(entry: &Value) -> &'static str {
    let has = |keys: &[&str]| {
        entry
            .as_object()
            .is_some_and(|m| keys.iter().any(|k| m.contains_key(*k)))
    };
    if has(&["global_settings", "global_limits"]) {
        "global_settings"
    } else if has(&["clash_api_address", "clash_api_path"]) {
        "clash_api"
    } else if has(&["cache_file_path"]) {
        "cache_file"
    } else if has(&["certificate_source"]) {
        "certificate_source"
    } else if has(&["pem"]) {
        "pem"
    } else if has(&["client_group"]) {
        "client_group"
    } else if has(&["rule_source_group"]) {
        "rule_source_group"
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

/// The noun the hub uses for an entry's kind, as the panel's pages do, and
/// the key that holds its name: revision messages ("Add DNS group x") and the
/// name check's places ("the panel's DNS group `x`"). `global_settings` and
/// `cache_file_path` are singletons, so they have no name.
pub fn kind_noun(entry: &Value) -> (&'static str, Option<&'static str>) {
    match entry_kind(entry) {
        "tun" => ("TUN", Some("name")),
        "client_group" => ("exit", Some("client_group")),
        "rule_source_group" => ("rule-set group", Some("rule_source_group")),
        "rule_group" => ("rule group", Some("rule_group")),
        "dns_group" => ("DNS group", Some("dns_group")),
        "certificate_source" => ("certificate", Some("certificate_source")),
        "pem" => ("PEM", Some("pem")),
        "global_settings" => ("global settings", None),
        "cache_file" => ("selection cache", None),
        _ => ("listener", Some("name")),
    }
}

/// Loads YAML with scalars left unresolved ([`YamlOwned::Representation`]),
/// for [`yaml_to_json`] to read the way shoes does. Aliases are resolved,
/// within saphyr's default budget.
pub fn load_yaml(text: &str) -> Result<Vec<YamlOwned>, saphyr::ScanError> {
    load_unresolved(text)
}

/// [`load_yaml`] for any saphyr node type, such as `MarkedYamlOwned` when the
/// caller needs spans; scalars come back as `Representation`, to read with
/// [`resolve_scalar`].
pub fn load_unresolved<'a, N: LoadableYamlNode<'a>>(
    text: &'a str,
) -> Result<Vec<N>, saphyr::ScanError> {
    let mut loader = YamlLoader::<N>::default();
    loader.early_parse(false);
    saphyr_parser::Parser::new_from_str(text).load(&mut loader, true)?;
    if let Some(e) = loader.error() {
        return Err(e.clone());
    }
    Ok(loader.into_documents())
}

/// A node from [`load_yaml`] as the JSON value shoes 0.3.7 reads: its config
/// loader goes through serde_yaml 0.9, whose scalar resolution this follows
/// (see [`plain_scalar`]); quoted and block scalars are strings. Fails on
/// what JSON can't hold or shoes would refuse: tags other than the core
/// `!!str`/`!!int`/`!!float`/`!!bool`/`!!null`, non-string keys, `.inf` and
/// `.nan`, integers beyond 64 bits.
pub fn yaml_to_json(y: &YamlOwned) -> Result<Value, String> {
    Ok(match y {
        YamlOwned::Representation(v, style, tag) => resolve_scalar(v, *style, tag.as_ref())?,
        // Resolved scalars, from a loader that resolved them itself.
        YamlOwned::Value(ScalarOwned::Null) => Value::Null,
        YamlOwned::Value(ScalarOwned::Boolean(b)) => Value::Bool(*b),
        YamlOwned::Value(ScalarOwned::Integer(i)) => Value::from(*i),
        YamlOwned::Value(ScalarOwned::FloatingPoint(f)) => float(f.0)?,
        YamlOwned::Value(ScalarOwned::String(s)) => Value::String(s.clone()),
        YamlOwned::Sequence(a) => {
            Value::Array(a.iter().map(yaml_to_json).collect::<Result<_, _>>()?)
        }
        YamlOwned::Mapping(m) => {
            let mut out = serde_json::Map::with_capacity(m.len());
            for (k, v) in m.iter() {
                let Value::String(key) = yaml_to_json(k)? else {
                    return Err("mapping keys must be strings".to_string());
                };
                // serde_yaml refuses a key that repeats once resolved
                // (`a` and `'a'`); saphyr only compares them unresolved.
                if out.contains_key(&key) {
                    return Err(format!("the key `{key}` is repeated"));
                }
                out.insert(key, yaml_to_json(v)?);
            }
            Value::Object(out)
        }
        YamlOwned::Tagged(..) => return Err("YAML tags aren't supported here".to_string()),
        _ => return Err("this YAML node can't be stored as JSON".to_string()),
    })
}

/// Anchor (`&`) or alias (`*`) names in the text, found lexically: outside
/// comments and quotes, where a token starts.
pub fn anchor_names(text: &str, sigil: char) -> Vec<String> {
    let mut found = Vec::new();
    for line in text.lines() {
        let mut quote: Option<char> = None;
        let mut prev = ' ';
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            if let Some(q) = quote {
                if c == q {
                    quote = None;
                }
                prev = c;
                continue;
            }
            let at_start = prev.is_whitespace() || "[{,".contains(prev);
            match c {
                '#' if prev.is_whitespace() => break,
                '"' | '\'' if at_start || prev == ':' => quote = Some(c),
                c if c == sigil && at_start => {
                    let mut name = String::new();
                    while let Some(&n) = chars.peek() {
                        if n.is_whitespace() || ",[]{}".contains(n) {
                            break;
                        }
                        name.push(n);
                        chars.next();
                    }
                    if !name.is_empty() {
                        found.push(name);
                    }
                }
                _ => {}
            }
            prev = c;
        }
    }
    found
}

/// The first anchor (`&name`) or alias (`*name`) in the text whose name
/// libyaml would read differently from saphyr. libyaml, which shoes reads
/// YAML with, takes only `[A-Za-z0-9_-]` into a name (unsafe-libyaml
/// 0.2.11, `yaml_parser_scan_anchor`) and lets `:`, `?`, `%`, `@` or a
/// backtick end it, so `&b:x` is the anchor `b` and the text `:x` there,
/// while saphyr takes the anchor `b:x`. Any other character is an error for
/// libyaml. Found lexically, with `anchor_names`, since saphyr's loader only
/// reports anchor ids.
pub fn odd_anchor(text: &str) -> Option<String> {
    let odd = |n: &String| {
        !n.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    ['&', '*'].into_iter().find_map(|sigil| {
        anchor_names(text, sigil)
            .into_iter()
            .find(odd)
            .map(|n| format!("{sigil}{n}"))
    })
}

/// For each top-level item of a YAML list, the odd anchor it holds, if any
/// (see [`odd_anchor`]). An item runs from the line of its `-` to the line
/// before the next item's. Empty when the text doesn't load as a list.
pub fn odd_anchors_by_item(text: &str) -> Vec<Option<String>> {
    use saphyr::{MarkedYamlOwned, YamlDataOwned};
    let Ok(docs) = load_unresolved::<MarkedYamlOwned>(text) else {
        return Vec::new();
    };
    let Some(YamlDataOwned::Sequence(items)) = docs.first().map(|d| &d.data) else {
        return Vec::new();
    };
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    // 0-indexed dash lines: saphyr places an item at its first key, which
    // may sit below the `-`.
    let starts: Vec<usize> = items
        .iter()
        .map(|item| {
            let mut i = item.span.start.line().saturating_sub(1);
            while i > 0 && !lines.get(i).is_some_and(|l| l.starts_with('-')) {
                i -= 1;
            }
            i
        })
        .collect();
    starts
        .iter()
        .enumerate()
        .map(|(n, &from)| {
            let to = starts.get(n + 1).copied().unwrap_or(lines.len());
            odd_anchor(&lines[from.min(to)..to].concat())
        })
        .collect()
}

/// The items of a YAML list, as JSON; an item JSON can't hold, or whose
/// anchors libyaml would read differently, is `null` (it can't be adopted).
/// Text that isn't a list yields nothing.
pub fn yaml_items(text: &str) -> Vec<Value> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let odd = odd_anchors_by_item(text);
    match load_yaml(text).as_deref() {
        Ok([YamlOwned::Sequence(items), ..]) => items
            .iter()
            .enumerate()
            .map(|(n, i)| match odd.get(n) {
                Some(Some(_)) => Value::Null,
                _ => yaml_to_json(i).unwrap_or(Value::Null),
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn float(f: f64) -> Result<Value, String> {
    serde_json::Number::from_f64(f)
        .map(Value::Number)
        .ok_or_else(|| format!("{f} can't be stored as JSON"))
}

/// One unresolved scalar as shoes reads it, following serde_yaml's
/// `visit_scalar`: core tags force a type, any other tag is refused, and only
/// a plain scalar is resolved (see [`plain_scalar`]).
pub fn resolve_scalar(v: &str, style: ScalarStyle, tag: Option<&Tag>) -> Result<Value, String> {
    let bad = |what: &str| format!("`{v}` is not {what}");
    if let Some(tag) = tag {
        if !tag.is_yaml_core_schema() {
            return Err("YAML tags aren't supported here".to_string());
        }
        return match tag.suffix.as_str() {
            "str" => Ok(Value::String(v.to_owned())),
            "bool" => parse_bool(v)
                .map(Value::Bool)
                .ok_or_else(|| bad("a boolean")),
            "null" => parse_null(v)
                .then_some(Value::Null)
                .ok_or_else(|| bad("null")),
            "int" => int(v)?.ok_or_else(|| bad("an integer")),
            "float" => parse_f64(v).map_or_else(|| Err(bad("a float")), float),
            _ => Err(format!("YAML tag !!{} isn't supported here", tag.suffix)),
        };
    }
    if style == ScalarStyle::Plain {
        plain_scalar(v)
    } else {
        Ok(Value::String(v.to_owned()))
    }
}

/// A plain scalar as serde_yaml 0.9.34 resolves it (`visit_untagged_scalar`
/// in its de.rs): YAML 1.2 core names, but digits with a leading zero stay a
/// string, `0x`/`0o`/`0b` take a sign, and integers fill u64 before i64.
/// Integers beyond 64 bits are refused, as shoes refuses them.
fn plain_scalar(v: &str) -> Result<Value, String> {
    if v.is_empty() || parse_null(v) {
        return Ok(Value::Null);
    }
    if let Some(b) = parse_bool(v) {
        return Ok(Value::Bool(b));
    }
    if let Some(n) = int(v)? {
        return Ok(n);
    }
    if !digits_but_not_number(v)
        && let Some(f) = parse_f64(v)
    {
        return float(f);
    }
    Ok(Value::String(v.to_owned()))
}

fn parse_null(v: &str) -> bool {
    matches!(v, "null" | "Null" | "NULL" | "~")
}

fn parse_bool(v: &str) -> Option<bool> {
    match v {
        "true" | "True" | "TRUE" => Some(true),
        "false" | "False" | "FALSE" => Some(false),
        _ => None,
    }
}

/// serde_yaml's `visit_int`: u64, then i64; a value that only fits 128 bits
/// is an error (its `Value` can't hold one).
fn int(v: &str) -> Result<Option<Value>, String> {
    if let Some(n) = parse_unsigned(v, u64::from_str_radix) {
        return Ok(Some(Value::from(n)));
    }
    if let Some(n) = parse_negative(v, i64::from_str_radix) {
        return Ok(Some(Value::from(n)));
    }
    if parse_unsigned(v, u128::from_str_radix).is_some()
        || parse_negative(v, i128::from_str_radix).is_some()
    {
        return Err(format!("the integer {v} is out of range"));
    }
    Ok(None)
}

type Radix<T> = fn(&str, u32) -> Result<T, std::num::ParseIntError>;

fn parse_unsigned<T>(v: &str, from_str_radix: Radix<T>) -> Option<T> {
    let unpositive = v.strip_prefix('+').unwrap_or(v);
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(rest) = unpositive.strip_prefix(prefix) {
            if rest.starts_with(['+', '-']) {
                return None;
            }
            if let Ok(n) = from_str_radix(rest, radix) {
                return Some(n);
            }
        }
    }
    if unpositive.starts_with(['+', '-']) || digits_but_not_number(v) {
        return None;
    }
    from_str_radix(unpositive, 10).ok()
}

fn parse_negative<T>(v: &str, from_str_radix: Radix<T>) -> Option<T> {
    for (prefix, radix) in [("-0x", 16), ("-0o", 8), ("-0b", 2)] {
        if let Some(rest) = v.strip_prefix(prefix)
            && let Ok(n) = from_str_radix(&format!("-{rest}"), radix)
        {
            return Some(n);
        }
    }
    if digits_but_not_number(v) {
        return None;
    }
    from_str_radix(v, 10).ok()
}

fn parse_f64(v: &str) -> Option<f64> {
    let unpositive = match v.strip_prefix('+') {
        Some(u) if u.starts_with(['+', '-']) => return None,
        Some(u) => u,
        None => v,
    };
    if matches!(unpositive, ".inf" | ".Inf" | ".INF") {
        return Some(f64::INFINITY);
    }
    if matches!(v, "-.inf" | "-.Inf" | "-.INF") {
        return Some(f64::NEG_INFINITY);
    }
    if matches!(v, ".nan" | ".NaN" | ".NAN") {
        return Some(f64::NAN);
    }
    unpositive.parse::<f64>().ok().filter(|f| f.is_finite())
}

/// YAML 1.2: leading zeros followed by digits are a string.
fn digits_but_not_number(v: &str) -> bool {
    let v = v.strip_prefix(['-', '+']).unwrap_or(v);
    v.len() > 1 && v.starts_with('0') && v[1..].bytes().all(|b| b.is_ascii_digit())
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
    use serde_json::json;
    use std::path::Path;

    fn to_json(y: &YamlOwned) -> Value {
        yaml_to_json(y).unwrap_or_else(|e| panic!("{e}: {y:?}"))
    }

    fn load(text: &str) -> Option<Vec<Value>> {
        let docs = load_yaml(text).ok()?;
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
        let dir =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../schema/fixtures/shoes-panel-0.3.8-5");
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
                user_ports: None,
                users: None,
                id: 3,
                enabled: true,
                note: String::new(),
                entry: json!({"address": "0.0.0.0:443", "protocol": {"type": "socks"}}),
            },
            ManagedEntry {
                user_ports: None,
                users: None,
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

    /// One value as shoes reads it, through `load_yaml` and `yaml_to_json`.
    fn shoes_reads(value: &str) -> Result<Value, String> {
        let docs = load_yaml(&format!("- k: {value}\n")).map_err(|e| e.to_string())?;
        Ok(yaml_to_json(&docs[0])?[0]["k"].clone())
    }

    /// Each value as shoes 0.3.7's serde_yaml 0.9.34 reads it (checked by
    /// running that crate); saphyr's own reading differs on the marked ones.
    #[test]
    fn plain_scalars_follow_shoes() {
        let cases: &[(&str, Option<Value>)] = &[
            ("0123", Some(json!("0123"))),         // saphyr: 123
            ("00112233", Some(json!("00112233"))), // saphyr: 112233
            ("00", Some(json!("00"))),             // saphyr: 0
            ("08", Some(json!("08"))),             // saphyr: 8
            ("-0123", Some(json!("-0123"))),
            ("0", Some(json!(0))),
            ("-0", Some(json!(0))),
            ("0o17", Some(json!(15))),
            ("0x1F", Some(json!(31))),
            ("0xff", Some(json!(255))),
            ("0b11", Some(json!(3))),    // saphyr: "0b11"
            ("+0x1F", Some(json!(31))),  // saphyr: "+0x1F"
            ("-0x1F", Some(json!(-31))), // saphyr: "-0x1F"
            ("+0o17", Some(json!(15))),  // saphyr: "+0o17"
            ("-0b11", Some(json!(-3))),
            ("0X1F", Some(json!("0X1F"))),
            ("0O17", Some(json!("0O17"))),
            ("0x_1F", Some(json!("0x_1F"))),
            ("0x", Some(json!("0x"))),
            ("+5", Some(json!(5))),
            ("-5", Some(json!(-5))),
            ("1_000", Some(json!("1_000"))),
            ("1:30", Some(json!("1:30"))),
            ("1e3", Some(json!(1000.0))),
            ("1E3", Some(json!(1000.0))),
            ("+1e+3", Some(json!(1000.0))),
            ("1e-3", Some(json!(0.001))),
            (".5", Some(json!(0.5))),
            ("-.5", Some(json!(-0.5))),
            ("5.", Some(json!(5.0))),
            ("012.5", Some(json!(12.5))),
            ("1e", Some(json!("1e"))),
            (".inf", None),
            ("-.Inf", None),
            (".nan", None),
            (".NaN", None),
            ("inf", Some(json!("inf"))),
            ("nan", Some(json!("nan"))),
            ("~", Some(Value::Null)),
            ("", Some(Value::Null)),
            ("null", Some(Value::Null)),
            ("Null", Some(Value::Null)),
            ("NULL", Some(Value::Null)),
            ("nUll", Some(json!("nUll"))),
            ("yes", Some(json!("yes"))),
            ("no", Some(json!("no"))),
            ("on", Some(json!("on"))),
            ("off", Some(json!("off"))),
            ("y", Some(json!("y"))),
            ("n", Some(json!("n"))),
            ("true", Some(json!(true))),
            ("True", Some(json!(true))),
            ("TRUE", Some(json!(true))),
            ("tRue", Some(json!("tRue"))),
            ("False", Some(json!(false))),
            ("9223372036854775807", Some(json!(9223372036854775807_i64))),
            ("9223372036854775808", Some(json!(9223372036854775808_u64))), // saphyr: a float
            ("18446744073709551615", Some(json!(u64::MAX))),               // saphyr: a float
            ("-9223372036854775808", Some(json!(i64::MIN))),
            ("18446744073709551616", None), // serde_yaml: an error
            ("-9223372036854775809", None), // serde_yaml: an error
            ("2001-12-14", Some(json!("2001-12-14"))),
            ("'0123'", Some(json!("0123"))),
            ("\"1e3\"", Some(json!("1e3"))),
            ("'true'", Some(json!("true"))),
            ("\"\"", Some(json!(""))),
            ("|-\n    0123", Some(json!("0123"))),
            (">-\n    true", Some(json!("true"))),
            ("!!str 0123", Some(json!("0123"))),
            ("!!str 123", Some(json!("123"))),
            ("!!int 0123", None), // serde_yaml: "invalid value", as for an untagged leading zero
            ("!!float 1", Some(json!(1.0))),
            ("!!bool true", Some(json!(true))),
            ("!!null ''", None), // serde_yaml: only the null words
            ("!!null ~", Some(Value::Null)),
        ];
        for (text, want) in cases {
            let got = shoes_reads(text);
            match want {
                Some(want) => assert_eq!(got.as_ref(), Ok(want), "{text:?}"),
                None => assert!(got.is_err(), "{text:?} should be refused, got {got:?}"),
            }
        }
    }

    #[test]
    fn rendered_strings_read_back_as_strings() {
        for s in [
            "0123",
            "00112233",
            "00",
            "0b11",
            "+0x1F",
            "-0x1F",
            "+0o17",
            "0o17",
            "0x1F",
            "+5",
            "1e3",
            ".5",
            "5.",
            "-0",
            "0",
            ".inf",
            ".nan",
            "~",
            "",
            "null",
            "NULL",
            "True",
            "FALSE",
            "yes",
            "1_000",
            "18446744073709551616",
            "inf",
            "nan",
        ] {
            let rendered = render_item(&json!({ "k": s }));
            assert_eq!(
                load(&rendered),
                Some(vec![json!({ "k": s })]),
                "{s:?}: {rendered}"
            );
        }
        for v in [
            json!(1000.0),
            json!(u64::MAX),
            json!(i64::MIN),
            json!(0.001),
            json!(-0.5),
        ] {
            let rendered = render_item(&json!({ "k": v }));
            assert_eq!(
                load(&rendered),
                Some(vec![json!({ "k": v })]),
                "{v}: {rendered}"
            );
        }
    }

    #[test]
    fn yaml_to_json_refuses_repeated_keys() {
        // saphyr tells `a` from `'a'` before resolution; serde_yaml doesn't.
        for text in [
            "- {a: 1, 'a': 2}\n",
            "- {0123: 1, \"0123\": 2}\n",
            "- x: 1\n  !!str x: 2\n",
        ] {
            let docs = load_yaml(text).unwrap();
            let err = yaml_to_json(&docs[0]).unwrap_err();
            assert!(err.contains("repeated"), "{text:?}: {err}");
        }
        let docs = load_yaml("- {a: {b: 1}, c: {b: 2}}\n").unwrap();
        assert!(yaml_to_json(&docs[0]).is_ok());
    }

    #[test]
    fn odd_anchor_names_are_found() {
        assert_eq!(odd_anchor("- k: &b:x\n"), Some("&b:x".to_string()));
        assert_eq!(odd_anchor("- k: *b?x\n"), Some("*b?x".to_string()));
        assert_eq!(odd_anchor("- k: &b`x 1\n"), Some("&b`x".to_string()));
        assert_eq!(odd_anchor("- &ok-1_A {p: 1}\n- c: *ok-1_A\n"), None);
        // Not anchors: inside a word, quotes or comments.
        assert_eq!(odd_anchor("- k: a&b:x\n  q: '&b:x'\n# &b:x\n"), None);
    }

    #[test]
    fn yaml_to_json_refuses_what_json_cant_hold() {
        for text in ["- !t x\n", "- {1: a}\n", "- .nan\n"] {
            let docs = load_yaml(text).unwrap();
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
        // shoes 0.3.7: `global_limits` is the alias of `global_settings`,
        // read before every other kind; a rule-set group before a rule group.
        assert_eq!(entry_kind(&json!({"global_limits": {}})), "global_settings");
        assert_eq!(
            entry_kind(&json!({"global_settings": null, "clash_api_path": "p"})),
            "global_settings"
        );
        assert_eq!(
            entry_kind(&json!({"rule_source_group": "s", "rules": ["a.srs"]})),
            "rule_source_group"
        );
        assert_eq!(
            entry_kind(&json!({"rule_source_group": "s", "rule_group": "g"})),
            "rule_source_group"
        );
        assert_eq!(
            entry_kind(&json!({"certificate_source": "s"})),
            "certificate_source"
        );
        assert_eq!(entry_kind(&json!({"dns_group": "d"})), "dns_group");
    }

    #[test]
    fn kind_nouns_for_the_0_3_7_kinds() {
        assert_eq!(
            kind_noun(&json!({"rule_source_group": "lists", "rules": ["a.srs"]})),
            ("rule-set group", Some("rule_source_group"))
        );
        for key in ["global_settings", "global_limits"] {
            assert_eq!(kind_noun(&json!({ key: {} })), ("global settings", None));
        }
    }
}
