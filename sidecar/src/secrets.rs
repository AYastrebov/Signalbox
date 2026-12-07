//! Which values are secret, for callers that may not see them (spec 30: read
//! tokens, and every MCP caller). The rule is the panel's (`forms/secrets.ts`):
//!
//! - a key the registry edits with a `secret` widget or a secret generator
//!   (`schema/secret-keys.json`, written from the registry by the panel's
//!   `npm run gen:secret-keys`), plus the controller `secret` and AmneziaWG's
//!   `header_protection_key`;
//! - Phobos's `key` (only under `phobos`: elsewhere `key` is a file);
//! - a PEM entry's `data`;
//! - any string holding a PEM private key;
//! - a `url` that carries credentials or a query.
//!
//! `schema/secret-cases.json` holds the panel's decisions on a set of cases;
//! a test here agrees with every one.

use std::collections::HashSet;
use std::sync::LazyLock;

use serde_json::Value;

/// What a hidden value reads as.
pub const MASK: &str = "••••••";

static KEYS: LazyLock<HashSet<String>> = LazyLock::new(|| {
    #[derive(serde::Deserialize)]
    struct File {
        keys: Vec<String>,
    }
    let file: File = serde_json::from_str(include_str!("../../schema/secret-keys.json"))
        .expect("schema/secret-keys.json is a key list");
    file.keys.into_iter().collect()
});

fn is_secret_key(key: &str) -> bool {
    KEYS.contains(key)
}

/// `-----BEGIN [WORD ]PRIVATE KEY-----`, as the panel's `PRIVATE_PEM`.
fn holds_private_pem(s: &str) -> bool {
    s.match_indices("-----BEGIN ").any(|(at, m)| {
        let rest = &s[at + m.len()..];
        let rest = match rest.split_once(' ') {
            Some((word, after))
                if !word.is_empty()
                    && word
                        .bytes()
                        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
                    && after.starts_with("PRIVATE KEY-----") =>
            {
                after
            }
            _ => rest,
        };
        rest.starts_with("PRIVATE KEY-----")
    })
}

/// A URL with a user or password before the host, or a query: either may be
/// a token (the panel's `urlHoldsSecret`).
pub fn url_holds_secret(v: &str) -> bool {
    let userinfo = v.split_once("://").is_some_and(|(scheme, rest)| {
        let scheme_ok = scheme
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic())
            && scheme
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c));
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
        scheme_ok && authority.contains('@')
    });
    let query = v.find('?').is_some_and(|i| i + 1 < v.len());
    userinfo || query
}

/// One step of a path into an entry.
#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    Key(String),
    Index(usize),
}

/// Whether the value at `path` in `entry` is secret.
pub fn is_secret(path: &[Step], value: &Value, entry: &Value) -> bool {
    match value {
        Value::Null => return false,
        Value::String(s) if s.is_empty() => return false,
        _ => {}
    }
    let key = match path.last() {
        Some(Step::Key(k)) => Some(k.as_str()),
        _ => None,
    };
    if key.is_some_and(is_secret_key) {
        return true;
    }
    if let [.., Step::Key(parent), Step::Key(k)] = path
        && parent == "phobos"
        && k == "key"
    {
        return true;
    }
    // A PEM entry's text, which may hold a private key.
    if path.len() == 1 && key == Some("data") && entry.get("pem").is_some() {
        return true;
    }
    match value {
        Value::String(s) => (key == Some("url") && url_holds_secret(s)) || holds_private_pem(s),
        _ => false,
    }
}

/// Every secret scalar in `entry` replaced by [`MASK`].
pub fn mask_entry(entry: &Value) -> Value {
    fn walk(v: &Value, path: &mut Vec<Step>, entry: &Value) -> Value {
        match v {
            Value::Object(map) => Value::Object(
                map.iter()
                    .map(|(k, v)| {
                        path.push(Step::Key(k.clone()));
                        let out = walk(v, path, entry);
                        path.pop();
                        (k.clone(), out)
                    })
                    .collect(),
            ),
            Value::Array(items) => Value::Array(
                items
                    .iter()
                    .enumerate()
                    .map(|(i, v)| {
                        path.push(Step::Index(i));
                        let out = walk(v, path, entry);
                        path.pop();
                        out
                    })
                    .collect(),
            ),
            scalar if is_secret(path, scalar, entry) => Value::String(MASK.into()),
            scalar => scalar.clone(),
        }
    }
    walk(entry, &mut Vec::new(), entry)
}

/// `next` with each [`MASK`] put back to the value at the same path in
/// `stored`, when that value is a secret: a caller that never saw a secret
/// (MCP) sends the mask back to mean "unchanged". A mask anywhere else stays
/// a mask, and the caller is told so (the second value lists those paths).
pub fn unmask(next: &Value, stored: &Value) -> (Value, Vec<String>) {
    fn walk(v: &Value, path: &mut Vec<Step>, stored: &Value, missing: &mut Vec<String>) -> Value {
        match v {
            Value::Object(map) => Value::Object(
                map.iter()
                    .map(|(k, v)| {
                        path.push(Step::Key(k.clone()));
                        let out = walk(v, path, stored, missing);
                        path.pop();
                        (k.clone(), out)
                    })
                    .collect(),
            ),
            Value::Array(items) => Value::Array(
                items
                    .iter()
                    .enumerate()
                    .map(|(i, v)| {
                        path.push(Step::Index(i));
                        let out = walk(v, path, stored, missing);
                        path.pop();
                        out
                    })
                    .collect(),
            ),
            Value::String(s) if s == MASK => {
                let old = path.iter().try_fold(stored, |v, step| match step {
                    Step::Key(k) => v.get(k),
                    Step::Index(i) => v.get(i),
                });
                match old {
                    Some(old) if is_secret(path, old, stored) => old.clone(),
                    _ => {
                        missing.push(
                            path.iter()
                                .map(|s| match s {
                                    Step::Key(k) => k.clone(),
                                    Step::Index(i) => i.to_string(),
                                })
                                .collect::<Vec<_>>()
                                .join("."),
                        );
                        v.clone()
                    }
                }
            }
            other => other.clone(),
        }
    }
    let mut missing = Vec::new();
    let out = walk(next, &mut Vec::new(), stored, &mut missing);
    (out, missing)
}

/// Every secret string in `entry`, for [`scrub_values`].
pub fn secret_values(entry: &Value, out: &mut Vec<String>) {
    fn walk(v: &Value, path: &mut Vec<Step>, entry: &Value, out: &mut Vec<String>) {
        match v {
            Value::Object(map) => map.iter().for_each(|(k, v)| {
                path.push(Step::Key(k.clone()));
                walk(v, path, entry, out);
                path.pop();
            }),
            Value::Array(items) => items.iter().enumerate().for_each(|(i, v)| {
                path.push(Step::Index(i));
                walk(v, path, entry, out);
                path.pop();
            }),
            Value::String(s) if is_secret(path, v, entry) => out.push(s.clone()),
            _ => {}
        }
    }
    walk(entry, &mut Vec::new(), entry, out);
}

/// `text` (shoes' messages, which can quote the config) with every known
/// secret value replaced; the longest first, so a value inside another
/// doesn't leave the rest showing. Values shorter than four characters are
/// left: they'd mask ordinary words, and nothing that short guards anything.
pub fn scrub_values(text: &str, values: &[String]) -> String {
    let mut values: Vec<&String> = values.iter().filter(|v| v.chars().count() >= 4).collect();
    values.sort_by_key(|v| std::cmp::Reverse(v.len()));
    values.dedup();
    let mut out = text.to_owned();
    for v in values {
        if out.contains(v.as_str()) {
            out = out.replace(v.as_str(), MASK);
        }
    }
    out
}

/// A YAML line's indentation and `- ` markers, its key (unquoted) and what
/// follows the colon, when it is a `key: value` line.
fn split_line(line: &str) -> Option<(&str, &str, &str)> {
    let body_at = {
        let mut at = line.len() - line.trim_start().len();
        while line[at..].starts_with("- ") {
            at += 2;
            at += line[at..].len() - line[at..].trim_start().len();
        }
        at
    };
    let body = &line[body_at..];
    let (key, rest) = body.split_once(':')?;
    if !(rest.is_empty() || rest.starts_with([' ', '\t'])) {
        return None;
    }
    let key = key.trim_matches(['"', '\'']);
    if key.is_empty() || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        return None;
    }
    Some((&line[..body_at], key, rest.trim()))
}

/// Whether a flow collection on this line names a secret key (`{password: x}`).
fn flow_names_secret(line: &str) -> bool {
    let Some(open) = line.find(['{', '[']) else {
        return false;
    };
    let flow = &line[open..];
    flow.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .filter(|w| !w.is_empty())
        .any(|w| {
            (is_secret_key(w) || w == "data" || w == "url" || w == "phobos")
                && flow
                    .match_indices(w)
                    .any(|(i, _)| flow[i + w.len()..].trim_start().starts_with(':'))
        })
}

/// YAML text with every secret value hidden, line by line, as the panel's
/// fallback for text it can't parse: a secret key's value (and a block
/// scalar's lines under it), every `data:` value, a `url:` that holds a
/// secret, a `phobos` block's `key`, a PEM private key from its BEGIN to its
/// END line, and a flow collection that names a secret key, whole. Lines stay where they were.
pub fn mask_yaml(text: &str) -> String {
    let mut out = Vec::new();
    let mut block_indent: Option<usize> = None;
    let mut phobos_indent: Option<usize> = None;
    let mut in_pem = false;
    for line in text.split('\n') {
        let indent = line.len() - line.trim_start().len();
        if let Some(b) = block_indent {
            if line.trim().is_empty() || indent > b {
                continue;
            }
            block_indent = None;
        }
        if in_pem {
            if line.contains("-----END ") {
                in_pem = false;
            }
            continue;
        }
        if holds_private_pem(line) {
            let at = line.find("-----BEGIN").unwrap_or(line.len());
            out.push(format!("{}{MASK}", &line[..at]));
            in_pem = !line[at..].contains("-----END ");
            continue;
        }
        if phobos_indent.is_some_and(|b| !line.trim().is_empty() && indent <= b) {
            phobos_indent = None;
        }
        if let Some((lead, key, value)) = split_line(line) {
            let phobos = key == "phobos" || (key == "key" && phobos_indent.is_some());
            if key == "phobos" {
                phobos_indent = Some(indent);
            }
            let unquoted = value.trim_matches(['"', '\'']);
            let secret = is_secret_key(key)
                || key == "data"
                || (key == "url" && url_holds_secret(unquoted))
                || phobos;
            if secret && !value.is_empty() && !value.starts_with('#') {
                if value.starts_with(['|', '>']) {
                    block_indent = Some(lead.len());
                }
                out.push(format!("{lead}{key}: {MASK}"));
                continue;
            }
        }
        if flow_names_secret(line) {
            let open = line.find(['{', '[']).unwrap_or(line.len());
            out.push(format!("{}{MASK}", &line[..open]));
            continue;
        }
        out.push(line.to_owned());
    }
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[derive(serde::Deserialize)]
    struct Case {
        path: Vec<Value>,
        value: Value,
        entry: Value,
        secret: bool,
    }

    /// Every decision the panel's rule made (`schema/secret-cases.json`).
    #[test]
    fn agrees_with_the_panel() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../schema/secret-cases.json")).unwrap();
        assert!(cases.len() > 20);
        for c in cases {
            let path: Vec<Step> = c
                .path
                .iter()
                .map(|p| match p {
                    Value::Number(n) => Step::Index(n.as_u64().unwrap() as usize),
                    Value::String(s) => Step::Key(s.clone()),
                    other => panic!("{other}"),
                })
                .collect();
            assert_eq!(
                is_secret(&path, &c.value, &c.entry),
                c.secret,
                "{:?} = {}",
                c.path,
                c.value
            );
        }
    }

    #[test]
    fn masks_an_entry_and_lists_its_secrets() {
        let entry = json!({
            "name": "t",
            "protocol": { "type": "trojan", "password": "hunter22", "users": [{ "uuid": "u-1-2-3", "name": "a" }] },
            "rules": [{ "url": "https://x.example/a?token=abc" }],
        });
        let masked = mask_entry(&entry);
        assert_eq!(masked["protocol"]["password"], MASK);
        assert_eq!(masked["protocol"]["users"][0]["uuid"], MASK);
        assert_eq!(masked["protocol"]["users"][0]["name"], "a");
        assert_eq!(masked["rules"][0]["url"], MASK);
        assert_eq!(masked["name"], "t");
        let mut values = Vec::new();
        secret_values(&entry, &mut values);
        let scrubbed = scrub_values("bad password hunter22 for u-1-2-3; ok", &values);
        assert_eq!(scrubbed, format!("bad password {MASK} for {MASK}; ok"));
    }

    #[test]
    fn masks_yaml_text_line_by_line() {
        let text = "\
- name: t
  protocol:
    type: trojan
    password: \"hunter22\" # kept? no
    users:
      - uuid: u-1
        name: a
- pem: k
  data: |
    -----BEGIN PRIVATE KEY-----
    abc
    -----END PRIVATE KEY-----
- inline: {user_id: x, name: y}
- key: |
    -----BEGIN EC PRIVATE KEY-----
    zzz
    -----END EC PRIVATE KEY-----
- url: https://x.example/a.srs?token=t
- url: https://x.example/b.srs
- after: 1
";
        let m = mask_yaml(text);
        for leaked in ["hunter22", "u-1", "abc", "zzz", "token=t", "user_id: x"] {
            assert!(!m.contains(leaked), "{leaked} in\n{m}");
        }
        for kept in [
            "name: a",
            "url: https://x.example/b.srs",
            "- after: 1",
            "type: trojan",
        ] {
            assert!(m.contains(kept), "{kept} missing in\n{m}");
        }
        assert_eq!(m.lines().count(), text.lines().count() - 5, "{m}");
    }

    #[test]
    fn masks_amnezia_and_phobos_keys() {
        let entry = json!({ "client_chains": [{ "protocol": {
            "type": "wireguard",
            "amnezia": { "jc": 3, "header_protection_key": "hpk-secret" },
            "phobos": { "key": "phobos-secret", "masking": "stun" },
        }}]});
        let masked = mask_entry(&entry);
        let protocol = &masked["client_chains"][0]["protocol"];
        assert_eq!(protocol["amnezia"]["header_protection_key"], MASK);
        assert_eq!(protocol["amnezia"]["jc"], 3);
        assert_eq!(protocol["phobos"]["key"], MASK);
        assert_eq!(protocol["phobos"]["masking"], "stun");
        assert_eq!(unmask(&masked, &entry), (entry, vec![]));

        let text = "\
- client_group: vpn
  client_chains:
    - protocol:
        type: wireguard
        phobos:
          masking: stun

          \"key\": phobos-secret
        mtu: 1400
    - phobos: {key: phobos-flow}
    - {type: wireguard, phobos: {key: phobos-inline}}
    - protocol:
        phobos: {
          key: phobos-lines
        }
- protocol:
    amnezia:
      jc: 3
      header_protection_key: hpk-secret
- name: tls
  key: /etc/ssl/key.pem
";
        let m = mask_yaml(text);
        for leaked in ["-secret", "phobos-flow", "phobos-inline", "phobos-lines"] {
            assert!(!m.contains(leaked), "{leaked} in\n{m}");
        }
        for kept in [
            "masking: stun",
            "mtu: 1400",
            "jc: 3",
            "key: /etc/ssl/key.pem",
        ] {
            assert!(m.contains(kept), "{kept} missing in\n{m}");
        }
    }

    #[test]
    fn a_key_with_a_nested_map_stays_and_its_children_are_checked() {
        let m = mask_yaml("private_key:\n  password: x1234\n");
        assert_eq!(m, format!("private_key:\n  password: {MASK}\n"));
    }

    #[test]
    fn a_mask_sent_back_keeps_the_stored_secret() {
        let stored = json!({ "name": "a", "protocol": { "type": "trojan", "password": "hunter22", "users": [{ "uuid": "u-1" }] } });
        let next = json!({ "name": "b", "protocol": { "type": "trojan", "password": MASK, "users": [{ "uuid": MASK }, { "uuid": MASK }] } });
        let (out, missing) = unmask(&next, &stored);
        assert_eq!(out["protocol"]["password"], "hunter22");
        assert_eq!(out["protocol"]["users"][0]["uuid"], "u-1");
        assert_eq!(out["name"], "b");
        assert_eq!(missing, ["protocol.users.1.uuid"]);
    }

    #[test]
    fn urls() {
        assert!(url_holds_secret("https://a.example/x?t=1"));
        assert!(url_holds_secret("https://u:p@a.example/x"));
        assert!(!url_holds_secret("https://a.example/x@y"));
        assert!(!url_holds_secret("https://a.example/x?"));
    }
}
