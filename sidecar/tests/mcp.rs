//! The MCP server (spec 30), driven as an MCP client would, over HTTP.
mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::{Ctx, ctx, login, peer, post, text};
use serde_json::{Value, json};
use tower::ServiceExt;

const MCP: &str = "/abc123/mcp";

async fn make_token(c: &Ctx, s: &str, name: &str, scope: &str) -> String {
    let body = json!({ "name": name, "scope": scope }).to_string();
    let r = post("/abc123/api/v1/tokens", &body)
        .cookie(s)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::CREATED);
    let v: Value = serde_json::from_str(&text(r).await).unwrap();
    v["token"].as_str().unwrap().to_owned()
}

async fn switch(c: &Ctx, s: &str, on: bool) {
    let mut r = post(
        "/abc123/api/v1/settings/mcp",
        &json!({ "enabled": on }).to_string(),
    )
    .cookie(s);
    r.method = "PUT";
    assert_eq!(r.send(&c.app).await.status(), StatusCode::OK);
}

/// One JSON-RPC call; the answer's status and its message (from JSON or the
/// first SSE `data:` line).
async fn rpc(
    c: &Ctx,
    token: Option<&str>,
    extra: &[(&str, &str)],
    method: &str,
    params: Value,
) -> (StatusCode, Value) {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
    let mut b = Request::builder()
        .method("POST")
        .uri(MCP)
        .header("host", "panel.example:8443")
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .header("mcp-protocol-version", "2025-06-18");
    if let Some(t) = token {
        b = b.header("authorization", format!("Bearer {t}"));
    }
    for (k, v) in extra {
        b = b.header(*k, *v);
    }
    let mut req = b.body(Body::from(body.to_string())).unwrap();
    req.extensions_mut().insert(peer("203.0.113.9"));
    let r = c.app.clone().oneshot(req).await.unwrap();
    let status = r.status();
    let t = text(r).await;
    let json_text = t
        .lines()
        .find_map(|l| l.strip_prefix("data:"))
        .map(str::trim)
        .unwrap_or(t.trim());
    (
        status,
        serde_json::from_str(json_text).unwrap_or(json!({ "raw": t })),
    )
}

fn tool_text(v: &Value) -> String {
    v["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

fn is_error(v: &Value) -> bool {
    v["result"]["isError"] == json!(true)
}

async fn call(c: &Ctx, t: &str, name: &str, args: Value) -> Value {
    let (st, v) = rpc(
        c,
        Some(t),
        &[],
        "tools/call",
        json!({ "name": name, "arguments": args }),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{v}");
    v
}

fn listener(name: &str, port: u16, password: &str) -> Value {
    json!({
        "name": name,
        "address": format!("127.0.0.1:{port}"),
        "protocol": { "type": "socks", "username": "u", "password": password },
    })
}

async fn audit(c: &Ctx) -> Vec<(String, String)> {
    c.db.call(|c| {
        let mut st = c.prepare("SELECT actor, action FROM audit_log ORDER BY id")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect()
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn off_until_switched_on_then_a_token_only() {
    let c = ctx(false).await;
    let s = login(&c).await;
    let t = make_token(&c, &s, "agent", "admin").await;
    let (st, _) = rpc(&c, Some(&t), &[], "tools/list", json!({})).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "off by default");
    switch(&c, &s, true).await;
    assert!(audit(&c).await.iter().any(|a| a.1 == "mcp_enabled"));

    let (st, _) = rpc(&c, None, &[], "tools/list", json!({})).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let cookie = format!("shoes_admin_session={s}");
    let (st, _) = rpc(
        &c,
        None,
        &[("cookie", cookie.as_str())],
        "tools/list",
        json!({}),
    )
    .await;
    assert_eq!(st, StatusCode::UNAUTHORIZED, "a session never reaches MCP");
    let (st, _) = rpc(&c, Some("shp_nope"), &[], "tools/list", json!({})).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _) = rpc(
        &c,
        Some(&t),
        &[("origin", "https://evil.example")],
        "tools/list",
        json!({}),
    )
    .await;
    assert_eq!(st, StatusCode::FORBIDDEN, "a page's Origin is refused");
    let (st, v) = rpc(&c, Some(&t), &[], "tools/list", json!({})).await;
    assert_eq!(st, StatusCode::OK, "{v}");

    // The switch is the session's: a token can't flip it.
    let mut r = post("/abc123/api/v1/settings/mcp", r#"{"enabled":false}"#)
        .header("authorization", &format!("Bearer {t}"));
    r.method = "PUT";
    assert_eq!(r.send(&c.app).await.status(), StatusCode::FORBIDDEN);
    switch(&c, &s, false).await;
    let (st, _) = rpc(&c, Some(&t), &[], "tools/list", json!({})).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "off again at once");
}

#[tokio::test]
async fn a_read_token_sees_and_calls_the_read_tools_only() {
    let c = ctx(false).await;
    let s = login(&c).await;
    switch(&c, &s, true).await;
    let read = make_token(&c, &s, "watcher", "read").await;
    let admin = make_token(&c, &s, "agent", "admin").await;
    let names = |v: &Value| -> Vec<String> {
        v["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_owned())
            .collect()
    };
    let (_, v) = rpc(&c, Some(&read), &[], "tools/list", json!({})).await;
    let read_tools = names(&v);
    assert_eq!(
        read_tools,
        [
            "get_entry",
            "get_logs",
            "get_revision",
            "get_status",
            "get_usage",
            "list_clients",
            "list_connections",
            "list_entries",
            "list_revisions",
            "list_users"
        ]
    );
    let (_, v) = rpc(&c, Some(&admin), &[], "tools/list", json!({})).await;
    let all = names(&v);
    assert_eq!(all.len(), 24, "{all:?}");
    let mut sorted = all.clone();
    sorted.sort();
    assert_eq!(all, sorted, "a fixed order");
    // Only writes that can make shoes fetch a rule list reach outside the hub.
    let fetching = [
        "add_entry",
        "replace_entry",
        "set_entry_enabled",
        "reload_shoes",
        "restore_revision",
    ];
    for t in v["result"]["tools"].as_array().unwrap() {
        let a = &t["annotations"];
        let name = t["name"].as_str().unwrap();
        assert_eq!(
            a["openWorldHint"],
            json!(fetching.contains(&name)),
            "{name}"
        );
        assert!(a["readOnlyHint"].is_boolean(), "{name}");
    }

    let v = call(
        &c,
        &read,
        "add_entry",
        json!({ "entry": listener("a", 1090, "x1234567"), "expected_revision": 0 }),
    )
    .await;
    assert!(
        is_error(&v) && tool_text(&v).contains("needs an admin token"),
        "{v}"
    );
    let v = call(&c, &read, "get_status", json!({})).await;
    assert!(!is_error(&v), "{v}");
}

#[tokio::test]
async fn writes_mask_secrets_keep_them_and_name_the_token() {
    let c = ctx(false).await;
    let s = login(&c).await;
    switch(&c, &s, true).await;
    let t = make_token(&c, &s, "agent", "admin").await;

    let v = call(
        &c,
        &t,
        "add_entry",
        json!({ "entry": listener("a", 1090, "••••••"), "expected_revision": 0 }),
    )
    .await;
    assert!(is_error(&v) && tool_text(&v).contains("real values"), "{v}");

    let v = call(
        &c,
        &t,
        "add_entry",
        json!({ "entry": listener("a", 1090, "hunter2-very-secret"), "expected_revision": 0 }),
    )
    .await;
    let out = &v["result"]["structuredContent"];
    assert_eq!(out["outcome"], "applied", "{v}");
    let rev = out["revision"].as_i64().unwrap();

    // A retry of the same call is stale, not a second row.
    let v = call(
        &c,
        &t,
        "add_entry",
        json!({ "entry": listener("b", 1091, "x1234567"), "expected_revision": 0 }),
    )
    .await;
    assert!(
        is_error(&v) && tool_text(&v).contains(&format!("expected_revision: {rev}")),
        "{v}"
    );

    let v = call(&c, &t, "list_entries", json!({ "source": "panel" })).await;
    let body = v.to_string();
    assert!(!body.contains("hunter2-very-secret"), "{body}");
    let out = &v["result"]["structuredContent"];
    assert_eq!(out["total"], 1);
    assert_eq!(out["truncated"], false);
    let row = &out["entries"][0];
    assert_eq!(row["entry"]["protocol"]["password"], "••••••");
    let id = row["id"].as_u64().unwrap();

    // Send the mask back: the stored password stays; the name changes.
    let mut entry = row["entry"].clone();
    entry["name"] = json!("renamed");
    let v = call(
        &c,
        &t,
        "replace_entry",
        json!({ "id": id, "entry": entry, "expected_revision": rev }),
    )
    .await;
    let out = &v["result"]["structuredContent"];
    assert_eq!(out["outcome"], "applied", "{v}");
    let rev2 = out["revision"].as_i64().unwrap();
    let r = common::get("/abc123/api/v1/entries")
        .cookie(&s)
        .send(&c.app)
        .await;
    let listed: Value = serde_json::from_str(&text(r).await).unwrap();
    let stored = &listed["rows"][0]["entry"];
    assert_eq!(stored["name"], "renamed");
    assert_eq!(stored["protocol"]["password"], "hunter2-very-secret");

    let v = call(&c, &t, "get_revision", json!({ "id": rev2 })).await;
    assert_eq!(
        v["result"]["structuredContent"]["revision"]["actor"],
        "token:agent"
    );
    assert!(!v.to_string().contains("hunter2-very-secret"));

    let v = call(
        &c,
        &t,
        "delete_entry",
        json!({ "id": id, "expected_revision": rev2 }),
    )
    .await;
    let out = &v["result"]["structuredContent"];
    assert_eq!(out["outcome"], "applied", "{v}");
    assert_eq!(out["removed"]["entry"]["protocol"]["password"], "••••••");

    // Restoring the revision before the delete brings the row back, password and all.
    let deleted_rev = out["revision"].as_i64().unwrap();
    let v = call(
        &c,
        &t,
        "restore_revision",
        json!({ "id": rev2, "expected_revision": deleted_rev }),
    )
    .await;
    assert_eq!(
        v["result"]["structuredContent"]["outcome"], "applied",
        "{v}"
    );
    let r = common::get("/abc123/api/v1/entries")
        .cookie(&s)
        .send(&c.app)
        .await;
    let listed: Value = serde_json::from_str(&text(r).await).unwrap();
    assert_eq!(
        listed["rows"][0]["entry"]["protocol"]["password"],
        "hunter2-very-secret"
    );

    let rows = audit(&c).await;
    for action in [
        "entry_added",
        "entry_updated",
        "entry_deleted",
        "config_restored",
    ] {
        assert!(
            rows.iter().any(|a| a.0 == "token:agent" && a.1 == action),
            "{action}: {rows:?}"
        );
    }
}

#[tokio::test]
async fn clients_are_listed_added_and_removed_without_their_keys() {
    let c = ctx(false).await;
    let s = login(&c).await;
    switch(&c, &s, true).await;
    let t = make_token(&c, &s, "agent", "admin").await;
    let read = make_token(&c, &s, "watcher", "read").await;
    let theirs = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    let entry = json!({
        "name": "awg",
        "address": "127.0.0.1:5000",
        "protocol": {
            "type": "wireguard",
            "private_key": "dwdtCnMYpX08FsFyUbJmRd9ML4frwJkqsXf7pR25LCo=",
            "addresses": ["10.77.0.1/24"],
            "peers": [{ "public_key": theirs, "allowed_ips": ["10.77.0.2/32"] }],
        },
        "rules": "allow-all-direct",
    });
    let rev_of = |v: &Value| v["result"]["structuredContent"]["revision"].as_i64();
    let args = json!({ "entry": entry, "expected_revision": 0 });
    let rev = rev_of(&call(&c, &t, "add_entry", args).await).unwrap();

    let args = |rev: i64| json!({ "id": 1, "name": "phone", "expected_revision": rev });
    let v = call(&c, &read, "add_client", args(rev)).await;
    assert!(is_error(&v) && tool_text(&v).contains("admin token"), "{v}");
    let v = call(&c, &t, "add_client", args(rev + 7)).await;
    assert!(is_error(&v), "stale: {v}");
    assert!(shoes_admin::clients::all(&c.db).await.unwrap().is_empty());
    let added = call(&c, &t, "add_client", args(rev)).await;
    let rev = rev_of(&added).unwrap();

    let known = shoes_admin::clients::all(&c.db).await.unwrap();
    let (key, client) = known.iter().next().unwrap();
    assert_eq!(client.name, "phone");
    let private = client.private_key.clone().unwrap();
    let listed = call(&c, &read, "list_clients", json!({})).await;
    let clients = &listed["result"]["structuredContent"]["listeners"][0]["clients"];
    assert_eq!(clients[1]["name"], "phone", "{listed}");
    assert_eq!(clients[1]["addresses"], json!(["10.77.0.3/32"]));
    let args = |key: &str, rev| json!({ "id": 1, "public_key": key, "expected_revision": rev });
    let v = call(&c, &t, "remove_client", args(theirs, rev)).await;
    let rev = rev_of(&v).unwrap();
    let last = call(&c, &t, "remove_client", args(key, rev)).await;
    assert!(tool_text(&last).contains("last client"), "{last}");
    let v = call(&c, &t, "remove_client", args(theirs, rev)).await;
    assert!(is_error(&v), "gone already: {v}");

    let entry = call(&c, &t, "get_entry", json!({ "id": 1 })).await;
    let revisions = call(&c, &t, "list_revisions", json!({})).await;
    let text = tool_text(&revisions);
    assert!(text.contains("Add client phone to listener awg"), "{text}");
    for v in [added, listed, entry, revisions, last] {
        assert!(!v.to_string().contains(&private));
    }
}

#[tokio::test]
async fn users_are_managed_without_their_keys() {
    let c = ctx(false).await;
    let s = login(&c).await;
    switch(&c, &s, true).await;
    let t = make_token(&c, &s, "agent", "admin").await;
    let read = make_token(&c, &s, "watcher", "read").await;
    let entry = json!({
        "address": "127.0.0.1:5000",
        "protocol": {
            "type": "wireguard",
            "private_key": "dwdtCnMYpX08FsFyUbJmRd9ML4frwJkqsXf7pR25LCo=",
            "addresses": ["10.77.0.1/24"],
            "peers": [],
        },
        "rules": "allow-all-direct",
    });
    let args = json!({ "entry": entry, "expected_revision": 0 });
    call(&c, &t, "add_entry", args).await;
    let r = common::post("/abc123/api/v1/entries/1/users", r#"{"shared":true}"#)
        .cookie(&s)
        .header("if-match", "\"1\"")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);

    // The users keep the listener running without a client of its own.
    let args = json!({ "id": 1, "name": "tv", "expected_revision": 2 });
    call(&c, &t, "add_client", args).await;
    let known = shoes_admin::clients::all(&c.db).await.unwrap();
    let tv = known.keys().next().unwrap();
    let args = json!({ "id": 1, "public_key": tv, "expected_revision": 3 });
    let v = call(&c, &t, "remove_client", args).await;
    assert!(!is_error(&v), "{v}");

    let of = |v: &Value| v["result"]["structuredContent"]["user"].clone();
    let v = call(&c, &read, "add_user", json!({ "name": "Anna" })).await;
    assert!(is_error(&v) && tool_text(&v).contains("admin token"), "{v}");
    let added = call(&c, &t, "add_user", json!({ "name": "Anna" })).await;
    let id = of(&added)["id"].as_str().unwrap().to_owned();
    let again = call(&c, &t, "add_user", json!({ "name": "Anna" })).await;
    assert!(is_error(&again) && tool_text(&again).contains("this name"));

    // What is left out stays.
    let later = shoes_admin::accounts::now_secs() + 3600;
    let args = json!({ "id": id, "note": "flat 4", "expires_at": later });
    let v = call(&c, &t, "update_user", args).await;
    assert_eq!(of(&v)["note"], "flat 4", "{v}");
    let v = call(&c, &t, "update_user", json!({ "id": id, "enabled": false })).await;
    assert_eq!(of(&v)["disabled"], "admin");
    assert_eq!(of(&v)["note"], "flat 4");
    assert_eq!(of(&v)["expires_at"], later);
    let args = json!({ "id": id, "enabled": true, "expires_at": 0 });
    let v = call(&c, &t, "update_user", args).await;
    assert_eq!(of(&v)["expires_at"], Value::Null);
    let v = call(&c, &t, "update_user", json!({ "id": id, "access": [] })).await;
    assert_eq!(of(&v)["access"], json!([]), "{v}");
    assert_eq!(of(&v)["listeners"], json!([]));
    let v = call(&c, &t, "update_user", json!({ "id": id, "note": "" })).await;
    assert_eq!(of(&v)["access"], json!([]), "{v}");
    let args = json!({ "id": id, "access": [1], "access_all": true });
    assert!(is_error(&call(&c, &t, "update_user", args).await));
    let args = json!({ "id": id, "access_all": true });
    let v = call(&c, &t, "update_user", args).await;
    assert_eq!(of(&v)["access"], Value::Null, "{v}");
    assert_eq!(of(&v)["listeners"][0]["id"], 1);

    let args = json!({ "id": id, "quota_reset": "daily" });
    assert!(is_error(&call(&c, &t, "update_user", args).await));
    let args = json!({ "id": id, "quota_bytes": 1 << 30, "quota_reset": "daily" });
    let v = call(&c, &t, "update_user", args).await;
    assert_eq!(of(&v)["quota"]["reset"], "daily", "{v}");
    let v = call(&c, &t, "update_user", json!({ "id": id, "note": "" })).await;
    assert_eq!(of(&v)["quota"]["bytes"], 1 << 30, "{v}");
    let args = json!({ "ids": [id], "add_quota_bytes": 1 << 30, "delete": false });
    let v = call(&c, &t, "change_users", args).await;
    assert_eq!(v["result"]["structuredContent"]["changed"], 1, "{v}");
    let args = json!({ "ids": [id], "add_days": 1, "restart_quota": true });
    assert!(is_error(&call(&c, &t, "change_users", args).await));
    let args = json!({ "id": id, "quota_reset": "never" });
    let q = of(&call(&c, &t, "update_user", args).await)["quota"].clone();
    assert_eq!(
        (&q["bytes"], &q["reset"]),
        (&json!(2u64 << 30), &json!(null))
    );
    let args = json!({ "id": id, "quota_bytes": 0 });
    let v = call(&c, &t, "update_user", args).await;
    assert_eq!(of(&v)["quota"], Value::Null);

    let before = shoes_admin::users::access(&c.db).await.unwrap().peers;
    let rotated = call(&c, &t, "rotate_user", json!({ "id": id })).await;
    let after = shoes_admin::users::access(&c.db).await.unwrap().peers;
    assert_ne!(before[0].public_key, after[0].public_key);
    let listed = call(&c, &read, "list_users", json!({})).await;
    let users = &listed["result"]["structuredContent"]["users"];
    assert_eq!(users[0]["name"], "Anna", "{listed}");
    let credit = shoes_admin::usage::Credit {
        user: id.clone(),
        template: before[0].template.clone(),
        bytes: shoes_admin::usage::Bytes {
            upload: 5,
            download: 7,
        },
    };
    let now = shoes_admin::accounts::now_secs();
    let hour_ago = now - 3600;
    for at in [now, hour_ago] {
        let credits = vec![credit.clone()];
        shoes_admin::usage::record(&c.db, at, credits)
            .await
            .unwrap();
    }
    let usage = call(&c, &read, "get_usage", json!({ "user": id })).await;
    let u = &usage["result"]["structuredContent"]["users"][0];
    let total = json!({ "upload": 10, "download": 14 });
    assert_eq!(u["name"], "Anna", "{usage}");
    assert_eq!(u["total"], total);
    assert_eq!(u["listeners"][0]["id"], 1);
    assert_eq!(u.get("points"), None);
    let v = call(&c, &read, "get_usage", json!({ "hours": 1 })).await;
    let u = &v["result"]["structuredContent"]["users"][0];
    assert_eq!(u["total"], json!({ "upload": 5, "download": 7 }), "{v}");
    let v = call(&c, &read, "get_usage", json!({ "user": "nobody" })).await;
    assert!(is_error(&v), "{v}");
    for v in [added, rotated, listed, usage] {
        for secret in before.iter().chain(&after).flat_map(|g| g.secrets()) {
            assert!(!v.to_string().contains(secret));
        }
    }
    let v = call(&c, &t, "delete_user", json!({ "id": id })).await;
    assert!(!is_error(&v), "{v}");
    let v = call(&c, &t, "delete_user", json!({ "id": id })).await;
    assert!(is_error(&v), "{v}");
}
