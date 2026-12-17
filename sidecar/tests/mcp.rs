//! The MCP server (specs 30 and 34), driven as an MCP client would, over HTTP:
//! its methods are called as an agent does, by code it sends to `execute` or `read`.
mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::{Ctx, ctx, login, peer, post, text};
use serde_json::{Value, json};
use signalbox::panel_config::Outcome;
use signalbox::panel_config::render::{render, rendered_hash};
use signalbox::panel_config::store::{self, NewRevision};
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

/// Runs `code` with `tool`; the answer's JSON: `result` or `error`, `logs`
/// and `changes`.
async fn run(c: &Ctx, t: &str, tool: &str, code: &str) -> Value {
    let params = json!({ "name": tool, "arguments": { "code": code } });
    let (st, v) = rpc(c, Some(t), &[], "tools/call", params).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let text = v["result"]["content"][0]["text"].as_str().unwrap();
    let out: Value = serde_json::from_str(text).unwrap_or_else(|_| json!({ "error": text }));
    assert_eq!(
        v["result"]["isError"] == json!(true),
        !out["error"].is_null()
    );
    out
}

/// One method, by code that an admin token runs.
async fn call(c: &Ctx, t: &str, name: &str, args: Value) -> Value {
    run(c, t, "execute", &format!("async () => hub.{name}({args})")).await
}

/// One method, by code that may only read.
async fn look(c: &Ctx, t: &str, name: &str, args: Value) -> Value {
    run(c, t, "read", &format!("async () => hub.{name}({args})")).await
}

fn is_error(v: &Value) -> bool {
    !v["error"].is_null()
}

fn error(v: &Value) -> &str {
    v["error"]["message"].as_str().unwrap_or_default()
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
    let cookie = format!("signalbox_session={s}");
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

/// The tools a token lists, by name.
async fn tools(c: &Ctx, t: &str) -> Vec<(String, Value)> {
    let (_, v) = rpc(c, Some(t), &[], "tools/list", json!({})).await;
    let list = v["result"]["tools"].as_array().unwrap();
    list.iter()
        .map(|t| (t["name"].as_str().unwrap().to_owned(), t.clone()))
        .collect()
}

#[tokio::test]
async fn a_read_token_reads_and_nothing_more() {
    let c = ctx(false).await;
    let s = login(&c).await;
    switch(&c, &s, true).await;
    let read = make_token(&c, &s, "watcher", "read").await;
    let admin = make_token(&c, &s, "agent", "admin").await;

    let names = |l: &[(String, Value)]| l.iter().map(|t| t.0.clone()).collect::<Vec<_>>();
    let theirs = tools(&c, &read).await;
    assert_eq!(names(&theirs), ["read"]);
    let all = tools(&c, &admin).await;
    assert_eq!(names(&all), ["read", "execute"]);
    let hints = |t: &Value| {
        let a = &t["annotations"];
        ["readOnlyHint", "destructiveHint", "openWorldHint"].map(|h| a[h] == json!(true))
    };
    assert_eq!(hints(&all[0].1), [true, false, false]);
    assert_eq!(hints(&all[1].1), [false, true, true]);
    // The 24 tools they replace took 27,583 bytes.
    let size: usize = all.iter().map(|t| t.1.to_string().len()).sum();
    assert!(size < 8000, "{size}");

    // Each method is under the tool it needs, and a read token hears only of
    // those it can call.
    let code = "async () => spec.methods.map(m => [m.name, m.tool])";
    let v = run(&c, &admin, "read", code).await;
    let by_tool = |v: &Value, tool: &str| -> Vec<String> {
        let all = v["result"].as_array().unwrap().iter();
        all.filter(|m| m[1] == tool)
            .map(|m| m[0].as_str().unwrap().to_owned())
            .collect()
    };
    let reads = [
        "check_entry",
        "get_entry",
        "get_logs",
        "get_revision",
        "get_status",
        "get_usage",
        "list_clients",
        "list_connections",
        "list_entries",
        "list_revisions",
        "list_users",
    ];
    assert_eq!(by_tool(&v, "read"), reads);
    let changing = by_tool(&v, "execute");
    assert_eq!(changing.len(), 13, "{changing:?}");
    for (tool, methods) in [
        (&all[0].1, &reads.map(String::from)[..]),
        (&all[1].1, &changing),
    ] {
        let d = tool["description"].as_str().unwrap();
        for m in methods {
            assert!(d.contains(&format!("\nhub.{m}(")), "{m}: {d}");
        }
    }
    // Nor of those that answer with shoes' own text, which can quote a value
    // the hub doesn't know to be a secret.
    let v = run(&c, &read, "read", code).await;
    let admin_only = ["check_entry", "get_logs"];
    let theirs_to_read: Vec<&str> = reads
        .into_iter()
        .filter(|m| !admin_only.contains(m))
        .collect();
    assert_eq!(by_tool(&v, "read"), theirs_to_read);
    assert!(by_tool(&v, "execute").is_empty());
    let d = theirs[0].1["description"].as_str().unwrap();
    for hidden in ["check_entry", "get_logs", "hub.add_"] {
        assert!(!d.contains(hidden), "{hidden}: {d}");
    }
    let v = look(&c, &read, "get_logs", json!({})).await;
    assert!(error(&v).contains("needs an admin token"), "{v}");

    let args = json!({ "entry": listener("a", 1090, "x1234567"), "expected_revision": 0 });
    let v = look(&c, &read, "add_entry", args.clone()).await;
    assert!(error(&v).contains("needs an admin token"), "{v}");
    let v = look(&c, &read, "check_entry", json!({ "entry": {} })).await;
    assert!(error(&v).contains("needs an admin token"), "{v}");
    let v = run(&c, &read, "execute", "async () => 1").await;
    assert!(
        v["error"]
            .as_str()
            .unwrap()
            .contains("needs an admin token"),
        "{v}"
    );
    let v = look(&c, &read, "get_status", json!({})).await;
    assert_eq!(v["result"]["live_revision"], 0, "{v}");

    // `read` keeps its word with an admin token too.
    let v = look(&c, &admin, "add_entry", args).await;
    assert!(error(&v).contains("with the execute tool"), "{v}");
    let v = look(&c, &admin, "list_revisions", json!({})).await;
    assert_eq!(v["result"]["revisions"], json!([]));
}

/// `get_status` says why shoes stopped and how its certificates are, as
/// `GET status` does, and like it gives a read token none of shoes' words.
#[tokio::test]
async fn status_tells_why_shoes_stopped_and_only_an_admin_its_words() {
    use signalbox::http::{Assets, router};
    use signalbox::supervisor::{Supervisor, SupervisorTiming};

    let mut c = ctx(false).await;
    let s = login(&c).await;
    switch(&c, &s, true).await;
    let read = make_token(&c, &s, "watcher", "read").await;
    let admin = make_token(&c, &s, "agent", "admin").await;
    // A shoes that panics, quoting the controller secret.
    let fake = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake-shoes.sh");
    let secret = c.state.config.controller_secret.clone();
    let crashing = Supervisor::start_with_timing(
        fake.into(),
        vec!["panic".into(), secret.clone().into()],
        c._dir.path().to_path_buf(),
        SupervisorTiming::scaled(std::time::Duration::from_millis(50)),
    );
    let mut state = c.state.clone();
    state.supervisor = crashing.clone();
    c.app = router(state, Assets::Dir(c._dir.path().to_path_buf()));
    while crashing.status().last_exit.is_none() {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    for (token, sees) in [(&read, false), (&admin, true)] {
        let v = look(&c, token, "get_status", json!({})).await;
        assert!(!v.to_string().contains(&secret), "{v}");
        let status = &v["result"];
        let exit = &status["shoes_last_exit"];
        assert_eq!(exit["code"], 101, "{v}");
        assert!(exit["last_day"].as_u64() >= Some(1), "{v}");
        assert_eq!(exit["message"].is_string(), sees, "{v}");
        // It may be running again, which clears `shoes_last_error`.
        assert!(sees || status["shoes_last_error"].is_null(), "{v}");
        assert!(
            status["summary"]
                .as_str()
                .unwrap()
                .contains("stopped by itself"),
            "{v}"
        );
        let features = status["features"].as_array().unwrap();
        assert!(features.contains(&json!("mcp")), "{v}");
        assert!(status.get("certificates").is_some(), "{v}");
    }
    let v = look(&c, &admin, "get_logs", json!({})).await;
    assert!(!is_error(&v), "{v}");
    assert!(!v.to_string().contains(&secret), "{v}");
    crashing.shutdown().await;
    c.shutdown().await;
}

#[tokio::test]
async fn code_chains_calls_and_the_answer_lists_its_changes() {
    let c = ctx(false).await;
    let s = login(&c).await;
    switch(&c, &s, true).await;
    let t = make_token(&c, &s, "agent", "admin").await;

    let code = r#"async () => {
      let revision = (await hub.get_status()).live_revision;
      for (const [name, port] of [["a", 1090], ["b", 1091]]) {
        const entry = { name, address: `127.0.0.1:${port}`,
          protocol: { type: "socks", username: "u", password: "hunter2-very-secret" } };
        ({ revision } = await hub.add_entry({ entry, expected_revision: revision }));
      }
      const { entries } = await hub.list_entries({ source: "panel" });
      console.log("added", entries.length);
      return entries.map(e => [e.entry.name, e.entry.protocol.password]);
    }"#;
    let v = run(&c, &t, "execute", code).await;
    assert_eq!(
        v["result"],
        json!([["a", "••••••"], ["b", "••••••"]]),
        "{v}"
    );
    assert_eq!(v["logs"], json!(["added 2"]));
    let added = |rev| json!({ "method": "add_entry", "outcome": "applied", "revision": rev });
    assert_eq!(v["changes"], json!([added(1), added(2)]));

    // What applied before the code failed stays, and the answer says so.
    let code = r#"async () => {
      await hub.set_entry_enabled({ id: 1, enabled: false, expected_revision: 2 });
      await hub.set_entry_enabled({ id: 2, enabled: false, expected_revision: 2 });
      return "not reached";
    }"#;
    let v = run(&c, &t, "execute", code).await;
    assert!(error(&v).contains("expected_revision: 3"), "{v}");
    assert_eq!(v.get("result"), None);
    assert_eq!(v["changes"][0]["outcome"], "applied");
    assert_eq!(v["changes"][1]["outcome"], "refused");
}

#[tokio::test]
async fn a_change_shoes_refuses_throws_what_it_said() {
    let c = ctx(false).await;
    let s = login(&c).await;
    switch(&c, &s, true).await;
    let t = make_token(&c, &s, "agent", "admin").await;
    // The marker the fake shoes' check fails on, stored directly: an apply
    // through the pipeline would refuse it.
    let custom = "- address: 127.0.0.1:1080\n  protocol:\n    type: socks\n# fake: check-fail no such thing\n".to_owned();
    let rendered = render("", &custom);
    let seed = NewRevision {
        actor: "admin".into(),
        message: "seed".into(),
        custom_yaml: custom,
        rendered_hash: rendered_hash(&rendered),
        rendered_yaml: rendered,
        outcome: Outcome::Applied,
        shoes_message: None,
        restored_from: None,
        managed: vec![],
    };
    let rev = store::insert_revision(&c.db, seed).await.unwrap();

    let args = json!({ "entry": listener("a", 1090, "x1234567"), "expected_revision": rev });
    let code =
        format!("async () => {{ await hub.add_entry({args}); await hub.reload_shoes({{}}) }}");
    let v = run(&c, &t, "execute", &code).await;
    assert_eq!(error(&v), "shoes check refused it; nothing changed.", "{v}");
    let problems = &v["error"]["details"]["problems"];
    assert!(problems.to_string().contains("no such thing"), "{v}");
    let changes = v["changes"].as_array().unwrap();
    assert_eq!(changes.len(), 1, "the code went no further: {v}");
    assert_eq!(changes[0]["outcome"], "check_failed");
}

#[tokio::test]
async fn code_finds_the_shape_of_a_method_and_an_entry() {
    let c = ctx(false).await;
    let s = login(&c).await;
    switch(&c, &s, true).await;
    let t = make_token(&c, &s, "watcher", "read").await;
    // As the tool's description says it.
    let code = r#"async () => spec.methods.find(m => m.name === "list_users").types"#;
    let v = run(&c, &t, "read", code).await;
    let types = v["result"].as_str().unwrap();
    assert!(types.contains("hub.list_users(): Promise<{"), "{types}");
    let code = r#"async () => spec.config.$defs.serverProtocol.allOf.find(p => p.if.properties.type.enum.includes("vless")).then"#;
    let v = run(&c, &t, "read", code).await;
    assert!(v["result"]["properties"]["user_id"].is_object(), "{v}");
    let d = tools(&c, &t).await[0].1["description"].to_string();
    for example in ["list_users", "vless"] {
        assert!(d.contains(example));
    }
}

#[tokio::test]
async fn mistakes_are_explained() {
    let c = ctx(false).await;
    let s = login(&c).await;
    switch(&c, &s, true).await;
    let t = make_token(&c, &s, "agent", "admin").await;
    for (code, says) in [
        (
            "async () => hub.get_state()",
            "There is no hub.get_state. There are add_client,",
        ),
        (
            "async () => hub.get_logs({ limt: 5 })",
            "no argument limt: get_logs(args?: { limit?: number,",
        ),
        ("async () => hub.get_logs(5)", "takes one object: get_logs("),
        (
            "async () => hub.get_entry({ id: 'one' })",
            "hub.get_entry: ",
        ),
        (
            "async () => fetch('https://example.com')",
            "ReferenceError: fetch is not defined",
        ),
        (
            "async () => { for (let i = 0; i < 51; i++) await hub.get_status() }",
            "at most 50 calls",
        ),
    ] {
        let v = run(&c, &t, "execute", code).await;
        assert!(error(&v).contains(says), "{code}: {v}");
        assert_eq!(v.get("changes"), None);
    }
    let v = run(&c, &t, "read", "async () => { await hub.get_status() }").await;
    assert!(v["note"].as_str().unwrap().contains("returned nothing"));
    let v = run(&c, &t, "read", "async () => 'x'.repeat(30000)").await;
    assert_eq!(v["result_cut"].as_str().unwrap().len(), 24_000);
    assert!(
        v["note"].as_str().unwrap().contains("30002 characters"),
        "{v}"
    );
    let params = json!({ "name": "get_status", "arguments": {} });
    let (_, v) = rpc(&c, Some(&t), &[], "tools/call", params).await;
    assert!(
        v["error"]["message"].as_str().unwrap().contains("No tool"),
        "{v}"
    );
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
    assert!(is_error(&v) && error(&v).contains("real values"), "{v}");

    let v = call(
        &c,
        &t,
        "add_entry",
        json!({ "entry": listener("a", 1090, "hunter2-very-secret"), "expected_revision": 0 }),
    )
    .await;
    let out = &v["result"];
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
        is_error(&v) && error(&v).contains(&format!("expected_revision: {rev}")),
        "{v}"
    );

    let v = call(&c, &t, "list_entries", json!({ "source": "panel" })).await;
    let body = v.to_string();
    assert!(!body.contains("hunter2-very-secret"), "{body}");
    let out = &v["result"];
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
    let out = &v["result"];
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
    assert_eq!(v["result"]["revision"]["actor"], "token:agent");
    assert!(!v.to_string().contains("hunter2-very-secret"));

    let v = call(
        &c,
        &t,
        "delete_entry",
        json!({ "id": id, "expected_revision": rev2 }),
    )
    .await;
    let out = &v["result"];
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
    assert_eq!(v["result"]["outcome"], "applied", "{v}");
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
    let rev_of = |v: &Value| v["result"]["revision"].as_i64();
    let args = json!({ "entry": entry, "expected_revision": 0 });
    let rev = rev_of(&call(&c, &t, "add_entry", args).await).unwrap();

    let args = |rev: i64| json!({ "id": 1, "name": "phone", "expected_revision": rev });
    let v = look(&c, &read, "add_client", args(rev)).await;
    assert!(is_error(&v) && error(&v).contains("admin token"), "{v}");
    let v = call(&c, &t, "add_client", args(rev + 7)).await;
    assert!(is_error(&v), "stale: {v}");
    assert!(signalbox::clients::all(&c.db).await.unwrap().is_empty());
    let added = call(&c, &t, "add_client", args(rev)).await;
    let rev = rev_of(&added).unwrap();
    // The same run sent again, which reads the new revision.
    let again = call(&c, &t, "add_client", args(rev)).await;
    assert!(error(&again).contains("a client called phone"), "{again}");

    let known = signalbox::clients::all(&c.db).await.unwrap();
    assert_eq!(known.len(), 1);
    let (key, client) = known.iter().next().unwrap();
    assert_eq!(client.name, "phone");
    let private = client.private_key.clone().unwrap();
    let listed = look(&c, &read, "list_clients", json!({})).await;
    let clients = &listed["result"]["listeners"][0]["clients"];
    assert_eq!(clients[1]["name"], "phone", "{listed}");
    assert_eq!(clients[1]["addresses"], json!(["10.77.0.3/32"]));
    let args = |key: &str, rev| json!({ "id": 1, "public_key": key, "expected_revision": rev });
    let v = call(&c, &t, "remove_client", args(theirs, rev)).await;
    let rev = rev_of(&v).unwrap();
    let last = call(&c, &t, "remove_client", args(key, rev)).await;
    assert!(error(&last).contains("last client"), "{last}");
    let v = call(&c, &t, "remove_client", args(theirs, rev)).await;
    assert!(is_error(&v), "gone already: {v}");

    let entry = call(&c, &t, "get_entry", json!({ "id": 1 })).await;
    let revisions = call(&c, &t, "list_revisions", json!({})).await;
    let text = revisions.to_string();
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
    let known = signalbox::clients::all(&c.db).await.unwrap();
    let tv = known.keys().next().unwrap();
    let args = json!({ "id": 1, "public_key": tv, "expected_revision": 3 });
    let v = call(&c, &t, "remove_client", args).await;
    assert!(!is_error(&v), "{v}");

    let of = |v: &Value| v["result"]["user"].clone();
    let v = look(&c, &read, "add_user", json!({ "name": "Anna" })).await;
    assert!(is_error(&v) && error(&v).contains("admin token"), "{v}");
    let added = call(&c, &t, "add_user", json!({ "name": "Anna" })).await;
    let id = of(&added)["id"].as_str().unwrap().to_owned();
    let again = call(&c, &t, "add_user", json!({ "name": "Anna" })).await;
    assert!(is_error(&again) && error(&again).contains("this name"));

    // What is left out stays.
    let later = signalbox::accounts::now_secs() + 3600;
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
    assert_eq!(v["result"]["changed"], 1, "{v}");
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

    // Someone expired stays off through other changes, and a later expiry
    // lets them in again, as the panel does.
    let soon = signalbox::accounts::now_secs() + 1;
    let v = call(
        &c,
        &t,
        "update_user",
        json!({ "id": id, "expires_at": soon }),
    )
    .await;
    assert_eq!(of(&v)["enabled"], true, "{v}");
    while signalbox::accounts::now_secs() <= soon {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    signalbox::users::limit(&c.db, signalbox::accounts::now_secs())
        .await
        .unwrap();
    let v = call(&c, &t, "update_user", json!({ "id": id, "note": "away" })).await;
    assert_eq!(of(&v)["disabled"], "expired", "{v}");
    let v = call(
        &c,
        &t,
        "update_user",
        json!({ "id": id, "expires_at": later }),
    )
    .await;
    assert_eq!(of(&v)["disabled"], Value::Null, "{v}");
    assert_eq!(of(&v)["enabled"], true, "{v}");
    assert_eq!(of(&v)["expires_at"], later);
    let v = call(&c, &t, "update_user", json!({ "id": id, "expires_at": 0 })).await;
    assert_eq!(of(&v)["expires_at"], Value::Null, "{v}");

    let before = signalbox::users::access(&c.db).await.unwrap().peers;
    let rotated = call(&c, &t, "rotate_user", json!({ "id": id })).await;
    let after = signalbox::users::access(&c.db).await.unwrap().peers;
    assert_ne!(before[0].public_key, after[0].public_key);
    let listed = look(&c, &read, "list_users", json!({})).await;
    let users = &listed["result"]["users"];
    assert_eq!(users[0]["name"], "Anna", "{listed}");
    let credit = signalbox::usage::Credit {
        user: id.clone(),
        template: before[0].template.clone(),
        bytes: signalbox::usage::Bytes {
            upload: 5,
            download: 7,
        },
    };
    let now = signalbox::accounts::now_secs();
    let hour_ago = now - 3600;
    for at in [now, hour_ago] {
        let credits = vec![credit.clone()];
        signalbox::usage::record(&c.db, at, credits).await.unwrap();
    }
    let usage = look(&c, &read, "get_usage", json!({ "user": id })).await;
    let u = &usage["result"]["users"][0];
    let total = json!({ "upload": 10, "download": 14 });
    assert_eq!(u["name"], "Anna", "{usage}");
    assert_eq!(u["total"], total);
    assert_eq!(u["listeners"][0]["id"], 1);
    assert_eq!(u.get("points"), None);
    let v = look(&c, &read, "get_usage", json!({ "hours": 1 })).await;
    let u = &v["result"]["users"][0];
    assert_eq!(u["total"], json!({ "upload": 5, "download": 7 }), "{v}");
    let v = look(&c, &read, "get_usage", json!({ "user": "nobody" })).await;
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
