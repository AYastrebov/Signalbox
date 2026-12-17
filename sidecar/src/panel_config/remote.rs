//! Remote rule sources (`{url, download}`, shoes 0.3.7) in the pipeline.
//!
//! `shoes check` never downloads: a remote source with no cached copy fails
//! it ("remote cache unavailable; offline checks never download; …",
//! src/rule_set/mod.rs:693-701 at v0.3.7), while a real reload or start
//! fetches the source before it prepares the listeners
//! (src/rule_updater/bootstrap.rs). So a row that adds one is checked with
//! every remote source in the managed rows swapped for an empty local file,
//! which checks everything else for real, and the apply then waits for the
//! download. Remote sources written by hand (custom YAML, `main.yaml`) aren't
//! swapped: they need a cached copy to pass the check, as before.

use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};

use super::managed::ManagedEntry;

/// In shoes' refusal of a remote source with no cached copy while a
/// `rule_cache_dir` is set. Without one the message is "remote rules
/// unavailable in memory; …" (:681-684), which no stub is tried for: a source
/// kept only in memory would have to download at every start.
pub(super) const UNCACHED: &str = "remote cache unavailable";

/// A key every remote source has (`download.bootstrap_url` is required), so
/// a text without it has none. A comment naming it only costs a short wait.
const REMOTE_MARK: &str = "bootstrap_url";

/// The keys of a rule source (`RuleSource`, schema `$defs/ruleSource`). A
/// flat source in a policy has others beside them (`action`), which stay.
const SOURCE_KEYS: &[&str] = &[
    "path",
    "url",
    "download",
    "update_interval",
    "format",
    "behavior",
    "code",
    "attributes",
];

/// Whether shoes running `text` may reload on its own (a remote source
/// refreshing), or an apply of it may download.
pub(super) fn mentions_remote(text: &str) -> bool {
    text.contains(REMOTE_MARK)
}

fn is_remote(map: &Map<String, Value>) -> bool {
    map.get("url").is_some_and(Value::is_string)
        && map.get("download").is_some_and(Value::is_object)
}

fn stub_value(value: &mut Value, stub: &str, found: &mut bool) {
    match value {
        Value::Array(items) => items.iter_mut().for_each(|v| stub_value(v, stub, found)),
        Value::Object(map) if is_remote(map) => {
            *found = true;
            map.retain(|k, _| !SOURCE_KEYS.contains(&k.as_str()));
            // An empty Mihomo text list of domains is valid and matches
            // nothing (checked against the pinned 0.3.7).
            map.insert("path".into(), json!(stub));
            map.insert("format".into(), json!("mihomo_text"));
            map.insert("behavior".into(), json!("domain"));
        }
        Value::Object(map) => map.values_mut().for_each(|v| stub_value(v, stub, found)),
        _ => {}
    }
}

/// The rows with every remote source of an enabled row replaced by the
/// local file `stub`; `None` when they have none.
pub(super) fn stub_rows(rows: &[ManagedEntry], stub: &Path) -> Option<Vec<ManagedEntry>> {
    let stub = stub.to_string_lossy();
    let mut found = false;
    let mut out = rows.to_vec();
    for row in out.iter_mut().filter(|r| r.enabled) {
        stub_value(&mut row.entry, &stub, &mut found);
    }
    found.then_some(out)
}

/// Whether any enabled row has a remote source.
pub(super) fn rows_have_remote(rows: &[ManagedEntry]) -> bool {
    stub_rows(rows, Path::new("x")).is_some()
}

/// The empty file a stub check points at, removed when dropped.
pub(super) struct StubFile(pub(super) PathBuf);

impl Drop for StubFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    fn remote() -> Value {
        json!({
            "url": "https://example.net/list.srs",
            "format": "srs",
            "update_interval": "7d",
            "download": {"client_chain": "direct", "bootstrap_url": "system"},
        })
    }

    #[test]
    fn a_remote_source_in_a_group_becomes_the_stub_file() {
        let rows = [row(
            1,
            true,
            json!({"rule_source_group": "lists", "rules": ["/etc/signalbox/a.srs", remote()]}),
        )];
        let out = stub_rows(&rows, Path::new("/etc/signalbox/.stub")).unwrap();
        assert_eq!(
            out[0].entry,
            json!({"rule_source_group": "lists", "rules": [
                "/etc/signalbox/a.srs",
                {"path": "/etc/signalbox/.stub", "format": "mihomo_text", "behavior": "domain"},
            ]})
        );
    }

    #[test]
    fn a_flat_source_keeps_its_action_and_nested_ones_are_found() {
        let mut flat = remote();
        flat["action"] = json!("block");
        let rows = [row(
            1,
            true,
            json!({"rule_group": "g", "rules": [flat, {"conditions": {"not": remote()}, "action": "allow"}]}),
        )];
        let out = stub_rows(&rows, Path::new("/s")).unwrap();
        let stub = json!({"path": "/s", "format": "mihomo_text", "behavior": "domain"});
        let mut flat_stub = stub.clone();
        flat_stub["action"] = json!("block");
        assert_eq!(out[0].entry["rules"][0], flat_stub);
        assert_eq!(out[0].entry["rules"][1]["conditions"]["not"], stub);
    }

    #[test]
    fn no_remote_source_no_stub() {
        // A URL-test group has a `url` and no `download`; a disabled row
        // isn't rendered.
        let rows = [
            row(
                1,
                true,
                json!({"client_group": "g", "type": "url-test", "url": "http://x/"}),
            ),
            row(
                2,
                false,
                json!({"rule_source_group": "l", "rules": [remote()]}),
            ),
            row(
                3,
                true,
                json!({"rule_source_group": "m", "rules": [{"path": "/a.srs"}]}),
            ),
        ];
        assert!(stub_rows(&rows, Path::new("/s")).is_none());
        assert!(!rows_have_remote(&rows));
    }

    #[test]
    fn the_mark_is_in_every_remote_source() {
        assert!(mentions_remote(&super::super::managed::render_item(
            &json!({"rule_source_group": "l", "rules": [remote()]})
        )));
        assert!(!mentions_remote("- address: 0.0.0.0:1080\n"));
    }
}
