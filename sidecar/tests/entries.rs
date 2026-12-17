//! The entries API: form-managed rows, Adopt and Edit as YAML over the pipeline.
mod common;

use axum::http::StatusCode;
use common::{Ctx, SECRET, ctx, get, login, post, put, text};
use serde_json::{Value, json};
use signalbox::panel_config::managed::ManagedEntry;
use signalbox::panel_config::pipeline::{ApplyRequest, Urgency};
use signalbox::panel_config::render::render;
use signalbox::panel_config::store::{self, NewRevision};
use signalbox::panel_config::{ApplyOutcome, Outcome};

const ENTRIES: &str = "/abc123/api/v1/entries";

fn socks(port: u16) -> String {
    format!("- address: 127.0.0.1:{port}\n  protocol:\n    type: socks\n")
}

fn server(name: &str, port: u16) -> Value {
    json!({ "name": name, "address": format!("127.0.0.1:{port}"), "protocol": { "type": "socks" } })
}

async fn json_of(r: axum::http::Response<axum::body::Body>) -> Value {
    serde_json::from_str(&text(r).await).unwrap()
}

fn leak(s: String) -> &'static str {
    Box::leak(s.into_boxed_str())
}

fn disk(c: &Ctx) -> String {
    std::fs::read_to_string(c._dir.path().join("panel.shoes.yaml")).unwrap()
}

fn tag(id: i64) -> String {
    format!("\"{id}\"")
}

/// Applies through the pipeline directly, to set a scene.
async fn seed(c: &Ctx, custom: &str, managed: Vec<ManagedEntry>) -> i64 {
    let res = c
        .pipeline
        .apply(ApplyRequest {
            custom_yaml: custom.to_string(),
            message: "seed".to_string(),
            actor: "admin".to_string(),
            expected_live: None,
            urgency: Urgency::Now,
            restored_from: None,
            managed: Some(managed),
        })
        .await
        .unwrap();
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    res.revision.unwrap().id
}

fn row(id: u32, entry: Value) -> ManagedEntry {
    ManagedEntry {
        user_ports: None,
        users: None,
        id,
        enabled: true,
        note: String::new(),
        entry,
    }
}

async fn list(c: &Ctx, t: &str) -> Value {
    let r = get(ENTRIES).cookie(t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-store");
    json_of(r).await
}

async fn live(c: &Ctx, t: &str) -> i64 {
    list(c, t).await["live"].as_i64().unwrap()
}

async fn revision_count(c: &Ctx) -> usize {
    store::list_revisions(&c.db, None, 100).await.unwrap().len()
}

/// Sends a mutation with `If-Match` set to `rev`, expecting `status`.
async fn mutate(
    c: &Ctx,
    t: &str,
    method: &'static str,
    uri: &'static str,
    body: Value,
    rev: i64,
    status: StatusCode,
) -> Value {
    let mut req = post(uri, &body.to_string());
    req.method = method;
    let r = req
        .cookie(t)
        .header("if-match", &tag(rev))
        .send(&c.app)
        .await;
    let got = r.status();
    let v = json_of(r).await;
    assert_eq!(got, status, "{v}");
    v
}

#[tokio::test]
async fn list_shows_all_sources() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let mut disabled = row(2, server("off", 1091));
    disabled.enabled = false;
    disabled.note = "spare".into();
    let rev = seed(
        &c,
        &format!("# mine\n{}", socks(1080)),
        vec![row(1, server("edge", 1090)), disabled],
    )
    .await;
    let v = list(&c, &t).await;
    assert_eq!(v["live"], rev);
    let rows = v["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 4, "{v}");

    assert_eq!(rows[0]["source"], "panel");
    assert_eq!(rows[0]["id"], 1);
    assert_eq!(rows[0]["index"], 0);
    assert_eq!(rows[0]["kind"], "server");
    assert_eq!(rows[0]["type"], "socks");
    assert_eq!(rows[0]["name"], "edge");
    assert_eq!(rows[0]["enabled"], true);
    assert_eq!(rows[0]["entry"], server("edge", 1090));

    assert_eq!(rows[1]["id"], 2);
    assert_eq!(rows[1]["enabled"], false);
    assert_eq!(rows[1]["note"], "spare");

    assert_eq!(rows[2]["source"], "custom");
    assert_eq!(rows[2]["index"], 0);
    assert_eq!(rows[2]["kind"], "server");
    assert!(rows[2].get("id").is_none_or(Value::is_null));
    assert_eq!(
        rows[2]["entry"],
        json!({ "address": "127.0.0.1:1080", "protocol": { "type": "socks" } })
    );

    assert_eq!(rows[3]["source"], "main");
    assert_eq!(rows[3]["index"], 0);
    assert_eq!(rows[3]["kind"], "clash_api");
    assert_eq!(rows[3]["entry"]["clash_api_address"], "127.0.0.1:19090");
}

#[tokio::test]
async fn list_without_live_revision() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let v = list(&c, &t).await;
    assert!(v["live"].is_null());
    let rows = v["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["source"], "main");
}

#[tokio::test]
async fn entries_redact_main_secret() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = get(ENTRIES).cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    let body = text(r).await;
    assert!(!body.contains(SECRET), "{body}");
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["rows"][0]["entry"]["secret"], "••••••");
}

#[tokio::test]
async fn add_edit_disable_delete() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev0 = seed(&c, &socks(1080), vec![]).await;

    // Add.
    let v = mutate(
        &c,
        &t,
        "POST",
        ENTRIES,
        json!({ "entry": server("edge", 1090), "note": "first" }),
        rev0,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["outcome"], "applied");
    let rev1 = v["revision"]["id"].as_i64().unwrap();
    assert!(rev1 > rev0);
    assert_eq!(v["revision"]["message"], "Add listener edge");
    let file = disk(&c);
    assert!(file.contains("# managed: 1\n- name: edge\n"), "{file}");
    let rows = list(&c, &t).await["rows"].clone();
    assert_eq!(rows[0]["id"], 1);
    assert_eq!(rows[0]["note"], "first");

    // Edit: the note stays when not given.
    let v = mutate(
        &c,
        &t,
        "PUT",
        leak(format!("{ENTRIES}/1")),
        json!({ "entry": server("edge", 1091), "message": "port" }),
        rev1,
        StatusCode::OK,
    )
    .await;
    let rev2 = v["revision"]["id"].as_i64().unwrap();
    assert_eq!(v["revision"]["message"], "port");
    assert!(disk(&c).contains("127.0.0.1:1091"));
    assert_eq!(list(&c, &t).await["rows"][0]["note"], "first");

    // Disable: the row stays, the file loses it.
    let v = mutate(
        &c,
        &t,
        "PUT",
        leak(format!("{ENTRIES}/1")),
        json!({ "entry": server("edge", 1091), "enabled": false }),
        rev2,
        StatusCode::OK,
    )
    .await;
    let rev3 = v["revision"]["id"].as_i64().unwrap();
    assert_eq!(v["revision"]["message"], "Disable listener edge");
    let file = disk(&c);
    assert!(!file.contains("# managed:"), "{file}");
    assert!(!file.contains("127.0.0.1:1091"), "{file}");
    assert_eq!(list(&c, &t).await["rows"][0]["enabled"], false);

    // Delete.
    let r = put(leak(format!("{ENTRIES}/1")), "")
        .cookie(&t)
        .header("if-match", &tag(rev3));
    let mut r = r;
    r.method = "DELETE";
    r.body = None;
    let r = r.send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    let v = json_of(r).await;
    assert_eq!(v["revision"]["message"], "Delete listener edge");
    let rows = list(&c, &t).await["rows"].clone();
    assert_eq!(rows.as_array().unwrap().len(), 2, "{rows}");
    assert_eq!(rows[0]["source"], "custom");
    assert_eq!(revision_count(&c).await, 5);

    // A missing row is a 404.
    let live = live(&c, &t).await;
    let v = mutate(
        &c,
        &t,
        "PUT",
        leak(format!("{ENTRIES}/9")),
        json!({ "entry": server("x", 1) }),
        live,
        StatusCode::NOT_FOUND,
    )
    .await;
    assert!(v["message"].is_string());
}

#[tokio::test]
async fn unchanged_save_is_a_no_op() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = seed(&c, "", vec![row(1, server("edge", 1090))]).await;
    let v = mutate(
        &c,
        &t,
        "PUT",
        leak(format!("{ENTRIES}/1")),
        json!({ "entry": server("edge", 1090) }),
        rev,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["outcome"], "unchanged");
    assert_eq!(revision_count(&c).await, 1);
}

#[tokio::test]
async fn move_reorders_render() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = seed(
        &c,
        "",
        vec![
            row(1, server("a", 1090)),
            row(2, server("b", 1091)),
            row(3, server("c", 1092)),
        ],
    )
    .await;
    let v = mutate(
        &c,
        &t,
        "POST",
        leak(format!("{ENTRIES}/3/move")),
        json!({ "position": 0 }),
        rev,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["outcome"], "applied");
    let file = disk(&c);
    let at = |s: &str| file.find(s).unwrap();
    assert!(
        at("# managed: 3") < at("# managed: 1") && at("# managed: 1") < at("# managed: 2"),
        "{file}"
    );
    let ids: Vec<i64> = list(&c, &t).await["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|r| r["id"].as_i64())
        .collect();
    assert_eq!(ids, vec![3, 1, 2]);

    let live = live(&c, &t).await;
    mutate(
        &c,
        &t,
        "POST",
        leak(format!("{ENTRIES}/3/move")),
        json!({ "position": 3 }),
        live,
        StatusCode::UNPROCESSABLE_ENTITY,
    )
    .await;
}

#[tokio::test]
async fn stale_entry_save_is_412() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = seed(&c, "", vec![row(1, server("edge", 1090))]).await;
    // Someone else applies.
    let v = mutate(
        &c,
        &t,
        "POST",
        ENTRIES,
        json!({ "entry": server("other", 1091) }),
        rev,
        StatusCode::OK,
    )
    .await;
    let newer = v["revision"]["id"].as_i64().unwrap();
    let before = revision_count(&c).await;
    let v = mutate(
        &c,
        &t,
        "PUT",
        leak(format!("{ENTRIES}/1")),
        json!({ "entry": server("edge", 2000) }),
        rev,
        StatusCode::PRECONDITION_FAILED,
    )
    .await;
    assert_eq!(v["live"], newer);
    assert!(v["message"].as_str().unwrap().contains(&newer.to_string()));
    assert_eq!(revision_count(&c).await, before);

    // Without If-Match: 428.
    let r = post(ENTRIES, &json!({ "entry": server("x", 1) }).to_string())
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::PRECONDITION_REQUIRED);
}

#[tokio::test]
async fn tun_entries_have_forms_too() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev0 = seed(&c, &socks(1080), vec![]).await;
    let v = mutate(
        &c,
        &t,
        "POST",
        ENTRIES,
        json!({ "entry": { "name": "vpn", "device_name": "tun0", "address": "10.9.0.1", "netmask": "255.255.255.0" } }),
        rev0,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["revision"]["message"], "Add TUN vpn");
    let rev1 = v["revision"]["id"].as_i64().unwrap();
    let rows = list(&c, &t).await["rows"].clone();
    assert_eq!(rows[0]["kind"], "tun");
    let v = mutate(
        &c,
        &t,
        "POST",
        ENTRIES,
        json!({ "entry": { "device_name": "tun1" } }),
        rev1,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["revision"]["message"], "Add TUN");
}

#[tokio::test]
async fn client_group_entries_have_forms() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let custom = format!(
        "{}- client_group: edge-exit\n  client_proxies:\n    - address: 203.0.113.9:443\n      protocol:\n        type: socks\n",
        socks(1080)
    );
    let rev0 = seed(&c, &custom, vec![]).await;
    let group = json!({ "client_group": "nl", "client_proxies": [
        { "name": "nl-1", "address": "203.0.113.7:443", "protocol": { "type": "socks" } }
    ] });
    let v = mutate(
        &c,
        &t,
        "POST",
        leak(format!("{ENTRIES}/check")),
        json!({ "entry": group }),
        rev0,
        StatusCode::OK,
    )
    .await;
    assert!(v.is_object(), "{v}");
    let v = mutate(
        &c,
        &t,
        "POST",
        ENTRIES,
        json!({ "entry": group }),
        rev0,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["revision"]["message"], "Add exit nl");
    let rev1 = v["revision"]["id"].as_i64().unwrap();
    let rows = list(&c, &t).await["rows"].clone();
    assert_eq!(rows[0]["kind"], "client_group");
    let mut edited = group.clone();
    edited["client_proxies"][0]["address"] = json!("203.0.113.8:443");
    let v = mutate(
        &c,
        &t,
        "PUT",
        leak(format!("{ENTRIES}/1")),
        json!({ "entry": edited }),
        rev1,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["revision"]["message"], "Edit exit nl");
    let rev2 = v["revision"]["id"].as_i64().unwrap();
    // The custom client group (index 1 in the custom text) is adopted.
    let v = mutate(
        &c,
        &t,
        "POST",
        leak(format!("{ENTRIES}/adopt")),
        json!({ "index": 1 }),
        rev2,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["revision"]["message"], "Adopt exit edge-exit");
    let rev3 = v["revision"]["id"].as_i64().unwrap();
    let v = mutate(
        &c,
        &t,
        "POST",
        leak(format!("{ENTRIES}/2/to-yaml")),
        json!({}),
        rev3,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["outcome"], "applied", "{v}");
}

/// One entry per stage 4 kind (and spec 28's rule-set group), its edited
/// form, and the noun its revision messages use.
fn stage4_entries() -> Vec<(Value, Value, &'static str)> {
    vec![
        (
            json!({ "rule_source_group": "lists", "rules": ["ads.srs"] }),
            json!({ "rule_source_group": "lists", "rules": ["ads.srs", { "path": "more.srs" }] }),
            "rule-set group lists",
        ),
        (
            json!({ "rule_group": "ads", "rules": [{ "masks": "ads.example", "action": "block" }] }),
            json!({ "rule_group": "ads", "rules": [{ "masks": "ads.example.net", "action": "block" }] }),
            "rule group ads",
        ),
        (
            json!({ "dns_group": "cf", "dns_servers": "https://1.1.1.1/dns-query" }),
            json!({ "dns_group": "cf", "dns_servers": "tls://1.1.1.1" }),
            "DNS group cf",
        ),
        (
            json!({ "certificate_source": "web", "type": "files", "cert": "/etc/signalbox/web.crt", "key": "/etc/signalbox/web.key" }),
            json!({ "certificate_source": "web", "type": "files", "cert": "/etc/signalbox/web2.crt", "key": "/etc/signalbox/web2.key" }),
            "certificate web",
        ),
        (
            json!({ "pem": "ca", "path": "/etc/signalbox/ca.pem" }),
            json!({ "pem": "ca", "path": "/etc/signalbox/ca2.pem" }),
            "PEM ca",
        ),
        (
            json!({ "global_settings": { "max_connections": 1000 } }),
            json!({ "global_settings": { "max_connections": 2000 } }),
            "global settings",
        ),
        (
            json!({ "cache_file_path": "/var/lib/signalbox/selections.json" }),
            json!({ "cache_file_path": "/var/lib/signalbox/picks.json" }),
            "selection cache",
        ),
    ]
}

#[tokio::test]
async fn stage4_entries_have_forms() {
    for (entry, edited, noun) in stage4_entries() {
        let c = ctx(false).await;
        let t = login(&c).await;
        let yaml = serde_json::to_string(&entry).unwrap();
        let custom = format!("{}- {yaml}\n", socks(1080));
        let rev0 = seed(&c, &socks(1080), vec![]).await;
        let v = mutate(
            &c,
            &t,
            "POST",
            leak(format!("{ENTRIES}/check")),
            json!({ "entry": entry }),
            rev0,
            StatusCode::OK,
        )
        .await;
        assert!(v.is_object(), "{noun}: {v}");
        let v = mutate(
            &c,
            &t,
            "POST",
            ENTRIES,
            json!({ "entry": entry }),
            rev0,
            StatusCode::OK,
        )
        .await;
        assert_eq!(v["revision"]["message"], format!("Add {noun}"));
        let rev1 = v["revision"]["id"].as_i64().unwrap();
        let v = mutate(
            &c,
            &t,
            "PUT",
            leak(format!("{ENTRIES}/1")),
            json!({ "entry": edited }),
            rev1,
            StatusCode::OK,
        )
        .await;
        // A singleton has no name: "Change global settings".
        let verb =
            if entry.get("global_settings").is_some() || entry.get("cache_file_path").is_some() {
                "Change"
            } else {
                "Edit"
            };
        assert_eq!(v["revision"]["message"], format!("{verb} {noun}"));
        let rev2 = v["revision"]["id"].as_i64().unwrap();
        let v = mutate(
            &c,
            &t,
            "DELETE",
            leak(format!("{ENTRIES}/1")),
            json!({}),
            rev2,
            StatusCode::OK,
        )
        .await;
        assert_eq!(v["revision"]["message"], format!("Delete {noun}"));
        // Adopt the same entry from the custom text, on a fresh hub.
        let c = ctx(false).await;
        let t = login(&c).await;
        let rev3 = seed(&c, &custom, vec![]).await;
        let v = mutate(
            &c,
            &t,
            "POST",
            leak(format!("{ENTRIES}/adopt")),
            json!({ "index": 1 }),
            rev3,
            StatusCode::OK,
        )
        .await;
        assert_eq!(v["revision"]["message"], format!("Adopt {noun}"));
        let rev4 = v["revision"]["id"].as_i64().unwrap();
        let rows = list(&c, &t).await["rows"].clone();
        let id = rows
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["source"] == "panel")
            .unwrap()["id"]
            .as_u64()
            .unwrap();
        let v = mutate(
            &c,
            &t,
            "POST",
            leak(format!("{ENTRIES}/{id}/to-yaml")),
            json!({}),
            rev4,
            StatusCode::OK,
        )
        .await;
        assert_eq!(v["revision"]["message"], format!("Move {noun} to YAML"));
    }
}

/// Nothing is written with `global_limits`, the old name of
/// `global_settings` in shoes 0.3.7: a form save or check with it is a 422.
#[tokio::test]
async fn global_limits_key_is_422() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = seed(
        &c,
        &socks(1080),
        vec![row(
            1,
            json!({ "global_settings": { "max_connections": 10 } }),
        )],
    )
    .await;
    let old = json!({ "entry": { "global_limits": { "max_connections": 20 } } });
    for (method, uri) in [
        ("POST", ENTRIES),
        ("PUT", leak(format!("{ENTRIES}/1"))),
        ("POST", leak(format!("{ENTRIES}/check"))),
    ] {
        let v = mutate(
            &c,
            &t,
            method,
            uri,
            old.clone(),
            rev,
            StatusCode::UNPROCESSABLE_ENTITY,
        )
        .await;
        assert_eq!(
            v["message"], "Write `global_settings`: `global_limits` is its old name",
            "{method} {uri}"
        );
    }
    assert_eq!(revision_count(&c).await, 1);
    let rows = list(&c, &t).await["rows"].clone();
    assert_eq!(rows[0]["kind"], "global_settings");
    assert_eq!(
        rows[0]["entry"],
        json!({ "global_settings": { "max_connections": 10 } })
    );
}

/// Adopting a `global_limits` item from the custom text renames the key to
/// `global_settings`, keeping its values and its place, and the revision
/// message says so. The custom row is listed as the kind it will be.
#[tokio::test]
async fn adopt_renames_global_limits() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let custom = format!(
        "{}# the limits\n- global_limits:\n    max_connections: 100\n    # streams\n    max_streams: 8\n  # after\n",
        socks(1080)
    );
    let rev = seed(&c, &custom, vec![]).await;
    let rows = list(&c, &t).await["rows"].clone();
    assert_eq!(rows[1]["source"], "custom");
    assert_eq!(rows[1]["kind"], "global_settings");
    let v = mutate(
        &c,
        &t,
        "POST",
        leak(format!("{ENTRIES}/adopt")),
        json!({ "index": 1 }),
        rev,
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        v["revision"]["message"],
        "Adopt global settings, renaming global_limits to global_settings"
    );
    let rev = v["revision"]["id"].as_i64().unwrap();
    let rows = list(&c, &t).await["rows"].clone();
    let adopted = rows
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["source"] == "panel")
        .unwrap()
        .clone();
    assert_eq!(adopted["kind"], "global_settings");
    assert_eq!(
        adopted["entry"],
        json!({ "global_settings": { "max_connections": 100, "max_streams": 8 } })
    );
    assert!(disk(&c).contains("- global_settings:\n"), "{}", disk(&c));
    assert!(!disk(&c).contains("global_limits"), "{}", disk(&c));
    // Edit as YAML gives back the same entry, under its new name.
    let v = mutate(
        &c,
        &t,
        "POST",
        leak(format!("{ENTRIES}/{}/to-yaml", adopted["id"])),
        json!({}),
        rev,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["outcome"], "applied", "{v}");
    let rows = list(&c, &t).await["rows"].clone();
    assert_eq!(rows[1]["source"], "custom");
    assert_eq!(
        rows[1]["entry"],
        json!({ "global_settings": { "max_connections": 100, "max_streams": 8 } })
    );
}

/// Through the check route: a rule-set group can't take a rule group's name.
#[tokio::test]
async fn check_reports_a_rule_set_group_named_as_a_rule_group() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = seed(
        &c,
        &socks(1080),
        vec![row(
            1,
            json!({ "rule_group": "lists", "rules": [{ "masks": "a.example", "action": "block" }] }),
        )],
    )
    .await;
    let v = mutate(
        &c,
        &t,
        "POST",
        leak(format!("{ENTRIES}/check")),
        json!({ "entry": { "rule_source_group": "lists", "rules": ["ads.srs"] } }),
        rev,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["ok"], false, "{v}");
    assert_eq!(
        v["problems"][0]["message"],
        "rule-set group `lists` is already defined by the panel's rule group `lists`"
    );
}

#[tokio::test]
async fn controller_entry_stays_in_main_yaml() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = seed(&c, &socks(1080), vec![]).await;
    let v = mutate(
        &c,
        &t,
        "POST",
        ENTRIES,
        json!({ "entry": { "clash_api_address": "127.0.0.1:1", "secret": "s" } }),
        rev,
        StatusCode::UNPROCESSABLE_ENTITY,
    )
    .await;
    assert_eq!(v["message"], "The controller is defined in main.yaml");
}

#[tokio::test]
async fn kinds_without_forms_are_422() {
    let c = ctx(false).await;
    let t = login(&c).await;
    // Every mapping but the controller has a form from stage 4 on. The
    // custom text holds mappings only, so Adopt can't meet a refused kind.
    let rev = seed(&c, &socks(1080), vec![]).await;
    for entry in [
        json!({ "clash_api_address": "127.0.0.1:1" }),
        json!("not an object"),
    ] {
        let v = mutate(
            &c,
            &t,
            "POST",
            ENTRIES,
            json!({ "entry": entry }),
            rev,
            StatusCode::UNPROCESSABLE_ENTITY,
        )
        .await;
        assert!(v["message"].is_string(), "{v}");
    }
    assert_eq!(revision_count(&c).await, 1);
}

#[tokio::test]
async fn adopt_then_to_yaml_records_two_revisions() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let custom = format!(
        "# first\n{}\n# about edge\n- name: edge\n  address: 127.0.0.1:1090 # inline\n  protocol:\n    type: socks\n# about last\n{}",
        socks(1080),
        socks(1082)
    );
    let rev0 = seed(&c, &custom, vec![]).await;

    let v = mutate(
        &c,
        &t,
        "POST",
        leak(format!("{ENTRIES}/adopt")),
        json!({ "index": 1 }),
        rev0,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["outcome"], "applied", "{v}");
    let rev1 = v["revision"]["id"].as_i64().unwrap();
    let rev = store::get_revision(&c.db, rev1).await.unwrap().unwrap();
    assert_eq!(
        rev.custom_yaml,
        format!("# first\n{}# about last\n{}", socks(1080), socks(1082))
    );
    assert_eq!(rev.managed.len(), 1);
    assert_eq!(rev.managed[0].id, 1);
    assert_eq!(rev.managed[0].entry, server("edge", 1090));
    let rows = list(&c, &t).await["rows"].clone();
    assert_eq!(rows[0]["source"], "panel");
    assert_eq!(rows[0]["name"], "edge");

    let v = mutate(
        &c,
        &t,
        "POST",
        leak(format!("{ENTRIES}/1/to-yaml")),
        json!({}),
        rev1,
        StatusCode::OK,
    )
    .await;
    assert_eq!(v["outcome"], "applied", "{v}");
    let rev2 = v["revision"]["id"].as_i64().unwrap();
    let rev = store::get_revision(&c.db, rev2).await.unwrap().unwrap();
    assert!(rev.managed.is_empty());
    assert!(
        rev.custom_yaml.starts_with(&format!(
            "# first\n{}# about last\n{}",
            socks(1080),
            socks(1082)
        )),
        "{}",
        rev.custom_yaml
    );
    let rows = list(&c, &t).await["rows"].clone();
    assert_eq!(rows[2]["source"], "custom");
    assert_eq!(rows[2]["index"], 2);
    assert_eq!(rows[2]["entry"], server("edge", 1090));
    assert_eq!(revision_count(&c).await, 3);

    // Out of range.
    mutate(
        &c,
        &t,
        "POST",
        leak(format!("{ENTRIES}/adopt")),
        json!({ "index": 7 }),
        rev2,
        StatusCode::UNPROCESSABLE_ENTITY,
    )
    .await;
}

#[tokio::test]
async fn to_yaml_without_body() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = seed(&c, "", vec![row(1, server("edge", 1090))]).await;
    let r = post(leak(format!("{ENTRIES}/1/to-yaml")), "")
        .cookie(&t)
        .header("if-match", &tag(rev));
    let mut r = r;
    r.body = None;
    let r = r.send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    let v = json_of(r).await;
    assert_eq!(v["revision"]["message"], "Move listener edge to YAML");
}

/// Entries render without comments, so the fake shoes' `check-fail` marker
/// sits in the live custom text, stored directly: an apply through the
/// pipeline would refuse it.
#[tokio::test]
async fn check_reports_shoes_problem() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let custom = format!("{}# fake: check-fail bad entry\n", socks(1080));
    let rendered = render("", &custom);
    store::insert_revision(
        &c.db,
        NewRevision {
            actor: "admin".into(),
            message: "seed".into(),
            custom_yaml: custom.clone(),
            rendered_yaml: rendered.clone(),
            rendered_hash: signalbox::panel_config::render::rendered_hash(&rendered),
            outcome: Outcome::Applied,
            shoes_message: None,
            restored_from: None,
            managed: vec![],
        },
    )
    .await
    .unwrap();
    let r = post(
        leak(format!("{ENTRIES}/check")),
        &json!({ "entry": server("edge", 1090) }).to_string(),
    )
    .cookie(&t)
    .send(&c.app)
    .await;
    assert_eq!(r.status(), StatusCode::OK);
    let v = json_of(r).await;
    assert_eq!(v["ok"], false, "{v}");
    assert_eq!(v["problems"][0]["source"], "shoes");
    assert!(
        v["problems"][0]["message"]
            .as_str()
            .unwrap()
            .contains("bad entry"),
        "{v}"
    );
}

#[tokio::test]
async fn check_reports_a_clash_and_passes_a_good_entry() {
    let c = ctx(false).await;
    let t = login(&c).await;
    seed(&c, &socks(1080), vec![row(1, server("edge", 1090))]).await;
    let check = |body: Value| {
        let app = c.app.clone();
        let t = t.clone();
        async move {
            let r = post(leak(format!("{ENTRIES}/check")), &body.to_string())
                .cookie(&t)
                .send(&app)
                .await;
            assert_eq!(r.status(), StatusCode::OK);
            json_of(r).await
        }
    };
    let v = check(json!({ "entry": server("edge", 1091) })).await;
    assert_eq!(v["ok"], false, "{v}");
    assert_eq!(v["problems"][0]["source"], "rules");
    // Replacing row 1 with itself renamed doesn't clash.
    let v = check(json!({ "entry": server("edge", 1091), "id": 1 })).await;
    assert_eq!(v["ok"], true, "{v}");
    assert!(v["impact"].is_object());
    // The row as it is changes nothing; turned off, shoes reloads without it.
    let v = check(json!({ "entry": server("edge", 1090), "id": 1 })).await;
    assert_eq!(v["impact"]["kind"], "none", "{v}");
    let v = check(json!({ "entry": server("edge", 1090), "id": 1, "enabled": false })).await;
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(v["impact"]["kind"], "reload", "{v}");
}

#[tokio::test]
async fn routes_need_session_and_same_origin() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let body = json!({ "entry": server("edge", 1090) }).to_string();
    for (method, uri) in [
        ("GET", ENTRIES),
        ("POST", ENTRIES),
        ("POST", "/abc123/api/v1/entries/check"),
        ("PUT", "/abc123/api/v1/entries/1"),
        ("DELETE", "/abc123/api/v1/entries/1"),
        ("POST", "/abc123/api/v1/entries/1/move"),
        ("POST", "/abc123/api/v1/entries/adopt"),
        ("POST", "/abc123/api/v1/entries/1/to-yaml"),
        ("POST", "/abc123/api/v1/entries/1/share"),
        ("POST", "/abc123/api/v1/entries/share"),
    ] {
        let mut r = post(uri, &body);
        r.method = method;
        if method == "GET" {
            r.body = None;
        }
        let r = r.header("if-match", "\"0\"").send(&c.app).await;
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED, "{method} {uri}");
        assert_eq!(text(r).await, r#"{"message":"Not signed in"}"#);

        if method != "GET" {
            let mut r = post(uri, &body);
            r.method = method;
            let r = r
                .cookie(&t)
                .origin("https://evil.example")
                .header("if-match", "\"0\"")
                .send(&c.app)
                .await;
            assert_eq!(r.status(), StatusCode::FORBIDDEN, "{method} {uri}");
        }
    }
    // The body cap.
    let big = json!({ "entry": { "name": "x".repeat(2 << 20) } }).to_string();
    let r = post(ENTRIES, &big)
        .cookie(&t)
        .header("if-match", "\"0\"")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(revision_count(&c).await, 0);
}

/// The live revision changes after the handler's own `If-Match` check: an
/// apply is running when the request arrives and lands first. The worker's
/// `expected_live` check refuses the request, and nothing of it is written.
#[tokio::test]
async fn stale_in_the_worker_is_412() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while c.supervisor.status().state != signalbox::supervisor::ShoesState::Ready {
        assert!(std::time::Instant::now() < deadline, "shoes never ready");
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    let rev0 = seed(&c, &socks(1080), vec![]).await;

    // An apply whose reload answers half a second late.
    let pipeline = c.pipeline.clone();
    let slow = tokio::spawn(async move {
        pipeline
            .apply(ApplyRequest {
                custom_yaml: format!("{}# fake: hup-late 0.5\n", socks(1081)),
                message: "slow".to_string(),
                actor: "admin".to_string(),
                expected_live: Some(rev0),
                urgency: Urgency::Now,
                restored_from: None,
                managed: None,
            })
            .await
    });
    // Wait until it is recorded, still pending: rev0 is the live one.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let list = store::list_revisions(&c.db, None, 10).await.unwrap();
        if list.iter().any(|r| r.outcome == Outcome::Pending) {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "never pending");
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(live(&c, &t).await, rev0);

    let v = mutate(
        &c,
        &t,
        "POST",
        ENTRIES,
        json!({ "entry": server("late", 1099) }),
        rev0,
        StatusCode::PRECONDITION_FAILED,
    )
    .await;
    let slow = slow.await.unwrap().unwrap();
    assert_eq!(slow.outcome, ApplyOutcome::Applied, "{slow:?}");
    let rev1 = slow.revision.unwrap().id;
    assert_eq!(v["live"], rev1, "{v}");
    assert_eq!(revision_count(&c).await, 2);
    assert!(!disk(&c).contains("1099"));
    assert!(list(&c, &t).await["rows"][0]["source"] != "panel");
}

/// Custom rows read plain scalars as shoes does: a leading zero keeps a
/// string, and `0b11` is a number.
#[tokio::test]
async fn list_reads_scalars_like_shoes() {
    let c = ctx(false).await;
    let t = login(&c).await;
    seed(
        &c,
        "- address: 127.0.0.1:1080\n  protocol:\n    type: shadowsocks\n    password: 0123456\n    n: 0b11\n",
        vec![],
    )
    .await;
    let v = list(&c, &t).await;
    assert_eq!(v["rows"][0]["source"], "custom");
    assert_eq!(v["rows"][0]["entry"]["protocol"]["password"], "0123456");
    assert_eq!(v["rows"][0]["entry"]["protocol"]["n"], 3);
}

/// An item whose anchor libyaml would read differently is listed as
/// unknown, so it can't be adopted; its neighbours read as usual.
#[tokio::test]
async fn list_marks_odd_anchors_unknown() {
    let c = ctx(false).await;
    let t = login(&c).await;
    seed(
        &c,
        &format!("- address: 127.0.0.1:1081\n  note: &b:x\n{}", socks(1080)),
        vec![],
    )
    .await;
    let v = list(&c, &t).await;
    assert_eq!(v["rows"][0]["kind"], "unknown", "{v}");
    assert!(v["rows"][0]["entry"].is_null());
    assert_eq!(v["rows"][1]["kind"], "server");
    assert_eq!(v["rows"][1]["entry"]["address"], "127.0.0.1:1080");
}

/// Spec 29: a listener's share links. A link is a credential, so the answer
/// is `no-store` and nothing about it reaches the audit log.
#[tokio::test]
async fn share_gives_a_listeners_links() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let reality: Value = serde_json::from_str(
        &std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/presets/vless-reality-vision.json"),
        )
        .unwrap(),
    )
    .unwrap();
    let private = reality["protocol"]["reality_targets"]["www.google.com"]["private_key"]
        .as_str()
        .unwrap()
        .to_string();
    let mut off = row(2, server("off", 1091));
    off.enabled = false;
    seed(
        &c,
        "",
        vec![
            row(1, reality),
            off,
            row(3, json!({ "client_group": "nl", "client_chains": ["direct"] })),
            row(4, json!({ "name": "snell", "address": "127.0.0.1:1092", "protocol": { "type": "snell", "password": "pw" } })),
        ],
    )
    .await;
    let share = |id: u32, body: Value| {
        let uri = leak(format!("{ENTRIES}/{id}/share"));
        post(uri, &body.to_string()).cookie(&t).send(&c.app)
    };

    let r = share(1, json!({ "host": "vpn.example.com", "port": 2083 })).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-store");
    let body = text(r).await;
    assert!(!body.contains(&private), "the private key is never sent");
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["unsupported"], json!([]));
    assert_eq!(v["links"].as_array().unwrap().len(), 1);
    assert_eq!(v["links"][0]["protocol"], "vless");
    assert_eq!(v["links"][0]["assumed"], json!(["fp"]));
    let uri = v["links"][0]["uri"].as_str().unwrap().to_string();
    assert!(
        uri.starts_with("vless://00000000-0000-4000-8000-000000000001@vpn.example.com:2083?"),
        "{uri}"
    );
    assert!(
        uri.contains("security=reality") && uri.contains("flow=xtls-rprx-vision"),
        "{uri}"
    );

    // No link convention: said, not guessed.
    let v = json_of(share(4, json!({ "host": "vpn.example.com" })).await).await;
    assert_eq!(v["links"], json!([]));
    assert_eq!(
        v["unsupported"],
        json!([{ "label": "", "protocol": "snell", "reason": "no_link_format" }])
    );

    // An unknown or disabled row, a row that isn't a listener, a bad address.
    for id in [2, 99] {
        let r = share(id, json!({ "host": "vpn.example.com" })).await;
        assert_eq!(r.status(), StatusCode::NOT_FOUND, "row {id}");
    }
    let r = share(3, json!({ "host": "vpn.example.com" })).await;
    assert_eq!(r.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        json_of(r).await["message"],
        "only a listener has share links"
    );
    let r = share(1, json!({ "host": "http://vpn.example.com/" })).await;
    assert_eq!(r.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        json_of(r).await["message"],
        "host must be a hostname or an IP address"
    );
    let r = share(1, json!({})).await;
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);

    // Nothing shared is audited, and no revision is made.
    let rows: Vec<String> =
        c.db.call(|conn| {
            let mut s = conn.prepare("SELECT action || ' ' || detail FROM audit_log")?;
            let rows = s.query_map([], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()
        })
        .await
        .unwrap();
    assert!(
        rows.iter().all(|r| !r.contains("share")
            && !r.contains("vpn.example.com")
            && !r.contains("vless://")),
        "{rows:?}"
    );
    assert_eq!(
        store::list_revisions(&c.db, None, 100).await.unwrap().len(),
        1
    );
    c.shutdown().await;
}

/// Spec 29: a listener written in the YAML editor has share links too, by
/// its item index and the live revision, without being adopted.
#[tokio::test]
async fn share_serves_a_yaml_editor_listener() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let custom = "# mine\n- client_group: nl\n  client_chains: [direct]\n- name: edge\n  address: 0.0.0.0:2083\n  protocol:\n    type: socks\n    username: u\n    password: \"p w\"\n";
    let rev = seed(&c, custom, vec![row(1, server("panel", 1090))]).await;
    let share = |body: Value, tag: String| {
        post("/abc123/api/v1/entries/share", &body.to_string())
            .cookie(&t)
            .header("if-match", &tag)
            .send(&c.app)
    };

    let r = share(json!({ "index": 1, "host": "vpn.example.com" }), tag(rev)).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-store");
    let v = json_of(r).await;
    assert_eq!(
        v["links"][0]["uri"],
        "socks://dTpwIHc=@vpn.example.com:2083#edge"
    );

    // Not a listener; no such item; a stale revision; no If-Match at all.
    let r = share(json!({ "index": 0, "host": "vpn.example.com" }), tag(rev)).await;
    assert_eq!(r.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let r = share(json!({ "index": 7, "host": "vpn.example.com" }), tag(rev)).await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    let r = share(
        json!({ "index": 1, "host": "vpn.example.com" }),
        tag(rev + 1),
    )
    .await;
    assert_eq!(r.status(), StatusCode::PRECONDITION_FAILED);
    let r = post(
        "/abc123/api/v1/entries/share",
        &json!({ "index": 1, "host": "vpn.example.com" }).to_string(),
    )
    .cookie(&t)
    .send(&c.app)
    .await;
    assert_ne!(r.status(), StatusCode::OK);
    assert_eq!(
        store::list_revisions(&c.db, None, 100).await.unwrap().len(),
        1
    );
    c.shutdown().await;
}
