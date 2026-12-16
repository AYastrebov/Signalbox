mod common;

use axum::http::StatusCode;
use common::{Ctx, ctx, get, login, post, put, text};
use serde_json::{Value, json};

const CONFIG: &str = "/abc123/api/v1/config";

fn socks(port: u16) -> String {
    format!("- address: 127.0.0.1:{port}\n  protocol:\n    type: socks\n")
}

fn put_body(custom: &str) -> String {
    json!({ "custom_yaml": custom, "message": "m" }).to_string()
}

async fn json_of(r: axum::http::Response<axum::body::Body>) -> Value {
    serde_json::from_str(&text(r).await).unwrap()
}

/// PUT `custom` with the given If-Match; returns (status, body).
async fn put_cfg(c: &Ctx, t: &str, custom: &str, if_match: &str) -> (StatusCode, Value) {
    let r = put(CONFIG, &put_body(custom))
        .cookie(t)
        .header("if-match", if_match)
        .send(&c.app)
        .await;
    (r.status(), json_of(r).await)
}

async fn etag(c: &Ctx, t: &str) -> String {
    let r = get(CONFIG).cookie(t).send(&c.app).await;
    r.headers()["etag"].to_str().unwrap().to_string()
}

#[tokio::test]
async fn config_requires_session() {
    let c = ctx(false).await;
    let r = get(CONFIG).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn get_config_redacts_secret() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = get(CONFIG).cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["etag"], "\"0\"");
    assert_eq!(r.headers()["cache-control"], "no-store");
    let body = text(r).await;
    assert!(!body.contains(common::SECRET));
    assert!(body.contains("••••••"));
}

#[tokio::test]
async fn put_without_if_match_is_428() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = put(CONFIG, &put_body(&socks(1080)))
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::PRECONDITION_REQUIRED);
    assert_eq!(text(r).await, r#"{"message":"If-Match required"}"#);
}

#[tokio::test]
async fn put_malformed_if_match_is_400() {
    let c = ctx(false).await;
    let t = login(&c).await;
    for bad in ["abc", "\"x\"", "\"-1\"", "5"] {
        let (s, _) = put_cfg(&c, &t, &socks(1080), bad).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}");
    }
}

#[tokio::test]
async fn put_applies_and_sets_etag() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (s, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["outcome"], "applied");
    let id = v["revision"]["id"].as_i64().unwrap();
    assert_eq!(etag(&c, &t).await, format!("\"{id}\""));
}

#[tokio::test]
async fn put_stale_is_412_with_live() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let id = v["revision"]["id"].as_i64().unwrap();
    let (s, v) = put_cfg(&c, &t, &socks(1081), "\"0\"").await;
    assert_eq!(s, StatusCode::PRECONDITION_FAILED);
    assert_eq!(v["live"], id);
    assert_eq!(
        v["message"],
        format!("Someone applied revision {id} while you were editing")
    );
}

#[tokio::test]
async fn put_invalid_is_422_with_problem_line() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (s, v) = put_cfg(&c, &t, "a: [unclosed\n", "\"0\"").await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(v["message"].is_string());
    assert!(v["problems"][0]["line"].is_u64(), "{v}");
}

#[tokio::test]
async fn check_invalid_is_422_and_valid_is_200() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let uri = "/abc123/api/v1/config/check";
    let r = post(uri, &json!({ "custom_yaml": "a: [x\n" }).to_string())
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(json_of(r).await["problems"].is_array());
    let r = post(uri, &json!({ "custom_yaml": socks(1080) }).to_string())
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(json_of(r).await["ok"], true);
    // A shoes check failure is still a 200 with ok: false.
    let bad = format!("{}# fake: check-fail nope\n", socks(1080));
    let r = post(uri, &json!({ "custom_yaml": bad }).to_string())
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(json_of(r).await["ok"], false);
}

#[tokio::test]
async fn put_check_failed_is_409_with_message() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let custom = format!("{}# fake: check-fail nope\n", socks(1080));
    let (s, v) = put_cfg(&c, &t, &custom, "\"0\"").await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(v["outcome"], "check_failed");
    assert!(
        v["problems"][0]["message"]
            .as_str()
            .unwrap()
            .contains("nope")
    );
}

#[tokio::test]
async fn put_silent_is_202() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let id = v["revision"]["id"].as_i64().unwrap();
    let custom = format!("{}# fake: hup-silent\n", socks(1081));
    let (s, v) = put_cfg(&c, &t, &custom, &format!("\"{id}\"")).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    assert_eq!(v["outcome"], "unconfirmed");
}

#[tokio::test]
async fn drift_is_423() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let id = v["revision"]["id"].as_i64().unwrap();
    let path = c._dir.path().join("panel.shoes.yaml");
    let mut disk = std::fs::read_to_string(&path).unwrap();
    disk.push_str("# hand edit\n");
    std::fs::write(&path, disk).unwrap();
    let (s, v) = put_cfg(&c, &t, &socks(1081), &format!("\"{id}\"")).await;
    assert_eq!(s, StatusCode::LOCKED);
    assert_eq!(
        v["message"],
        "panel.shoes.yaml was changed outside the panel"
    );
    // Resolving it: overwrite re-applies the live revision.
    let r = post("/abc123/api/v1/config/drift/overwrite", "")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    // Nothing is left to resolve.
    let r = post("/abc123/api/v1/config/drift/import", "")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::CONFLICT);
    assert_eq!(text(r).await, r#"{"message":"No drift"}"#);
}

/// What the hand edit changed, to look at before choosing.
#[tokio::test]
async fn drift_shows_both_files() {
    const DRIFT: &str = "/abc123/api/v1/config/drift";
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = get(DRIFT).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let r = get(DRIFT).cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::CONFLICT);
    assert_eq!(text(r).await, r#"{"message":"No drift"}"#);

    let path = c._dir.path().join("panel.shoes.yaml");
    let written = std::fs::read_to_string(&path).unwrap();
    // The controller's secret, copied from main.yaml, doesn't reach the browser.
    let edit = format!("# {}\n{}", common::SECRET, socks(1081));
    std::fs::write(&path, edit).unwrap();
    let r = get(DRIFT).cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-store");
    let v = json_of(r).await;
    assert_eq!(v["written"], written);
    assert_eq!(v["on_disk"], format!("# ••••••\n{}", socks(1081)));
}

/// R27: Import checks and applies the hand edit, so an invalid one is 422
/// and leaves the drift for Overwrite.
#[tokio::test]
async fn drift_import_applies_or_is_422() {
    let c = ctx(false).await;
    let t = login(&c).await;
    put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let path = c._dir.path().join("panel.shoes.yaml");
    std::fs::write(&path, "address: 127.0.0.1:1080\n").unwrap();
    let r = post("/abc123/api/v1/config/drift/import", "")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let v = json_of(get(CONFIG).cookie(&t).send(&c.app).await).await;
    assert_eq!(v["drift"], true);
    std::fs::write(&path, socks(1081)).unwrap();
    let r = post("/abc123/api/v1/config/drift/import", "")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    let v = json_of(r).await;
    assert_eq!(v["outcome"], "applied", "{v}");
    let v = json_of(get(CONFIG).cookie(&t).send(&c.app).await).await;
    assert_eq!(v["drift"], false);
    assert_eq!(v["custom_yaml"], socks(1081));
    // A resolution that didn't take is audited by its outcome.
    std::fs::write(&path, format!("{}# fake: check-fail no\n", socks(1082))).unwrap();
    let r = post("/abc123/api/v1/config/drift/import", "")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::CONFLICT);
    let r = post("/abc123/api/v1/config/drift/overwrite", "")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    let rows: Vec<String> =
        c.db.call(|conn| {
            let mut st = conn
                .prepare("SELECT action FROM audit_log WHERE action LIKE 'config_%' ORDER BY id")?;
            st.query_map([], |r| r.get(0))?.collect()
        })
        .await
        .unwrap();
    assert_eq!(
        rows,
        [
            "config_applied",
            "config_drift_import",
            "config_check_failed",
            "config_drift_overwrite",
        ]
    );
}

#[tokio::test]
async fn cross_origin_put_refused() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = put(CONFIG, &put_body(&socks(1080)))
        .cookie(&t)
        .header("if-match", "\"0\"")
        .origin("https://evil.example")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn body_over_1mib_is_413() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let big = format!("# {}\n", "x".repeat(1 << 20));
    let r = put(CONFIG, &put_body(&big))
        .cookie(&t)
        .header("if-match", "\"0\"")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(text(r).await, r#"{"message":"Request body too large"}"#);
}

/// The body limit wins over the missing If-Match: an oversized body is 413.
#[tokio::test]
async fn oversized_body_without_if_match_is_413() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let big = format!("# {}\n", "x".repeat(1 << 20));
    let r = put(CONFIG, &put_body(&big)).cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn restore_creates_new_revision_with_restored_from() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let first = v["revision"]["id"].as_i64().unwrap();
    let (_, v) = put_cfg(&c, &t, &socks(1081), &format!("\"{first}\"")).await;
    let second = v["revision"]["id"].as_i64().unwrap();
    let uri: &'static str =
        Box::leak(format!("{CONFIG}/revisions/{first}/restore").into_boxed_str());
    let r = post(uri, "")
        .cookie(&t)
        .header("if-match", &format!("\"{second}\""))
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    let v = json_of(r).await;
    assert_eq!(v["outcome"], "applied");
    assert_eq!(v["revision"]["restored_from"], first);
    assert_eq!(
        v["revision"]["message"],
        format!("Restored revision {first}")
    );
    assert!(v["revision"]["id"].as_i64().unwrap() > second);

    // Unknown ids, without and with If-Match.
    let r = post("/abc123/api/v1/config/revisions/999/restore", "")
        .cookie(&t)
        .header("if-match", "\"0\"")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    assert_eq!(text(r).await, r#"{"message":"Not found"}"#);
    let r = get("/abc123/api/v1/config/revisions/999")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn revisions_list_and_get() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let id = v["revision"]["id"].as_i64().unwrap();
    let r = get("/abc123/api/v1/config/revisions")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(json_of(r).await[0]["id"], id);
    let uri: &'static str = Box::leak(format!("{CONFIG}/revisions/{id}").into_boxed_str());
    let v = json_of(get(uri).cookie(&t).send(&c.app).await).await;
    assert_eq!(v["custom_yaml"], socks(1080));
    let r = get("/abc123/api/v1/config/schema")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-cache");
}

#[tokio::test]
async fn schema_is_the_embedded_shoes_schema() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = get("/abc123/api/v1/config/schema")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["content-type"], "application/json");
    let v = json_of(r).await;
    assert_eq!(v["x-shoes-version"], "panel-0.3.8-5");
    assert_eq!(
        v["x-shoes-version"],
        shoes_admin::panel_config::SCHEMA_VERSION
    );
    assert_eq!(v["$schema"], "https://json-schema.org/draft/2020-12/schema");
    assert_eq!(v["items"]["$ref"], "#/$defs/entry");
}

#[tokio::test]
async fn status_has_config_and_feature() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let id = v["revision"]["id"].as_i64().unwrap();
    let s = json_of(get("/abc123/api/v1/status").cookie(&t).send(&c.app).await).await;
    assert!(
        s["features"]
            .as_array()
            .unwrap()
            .contains(&json!("config-apply"))
    );
    assert_eq!(s["config"]["live_revision"], id);
    assert_eq!(s["config"]["outcome"], "applied");
    assert_eq!(s["config"]["drift"], false);
}

#[tokio::test]
async fn audit_row_written_on_apply() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let id = v["revision"]["id"].as_i64().unwrap();
    // Unchanged and stale writes leave no row.
    put_cfg(&c, &t, &socks(1080), &format!("\"{id}\"")).await;
    put_cfg(&c, &t, &socks(1081), "\"0\"").await;
    let rows: Vec<(String, String, String)> =
        c.db.call(|conn| {
            let mut st = conn.prepare(
                "SELECT actor, action, detail FROM audit_log WHERE action LIKE 'config_%'",
            )?;
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect()
        })
        .await
        .unwrap();
    assert_eq!(
        rows,
        vec![("admin".into(), "config_applied".into(), format!("rev={id}"))]
    );
}

#[tokio::test]
async fn shoes_messages_never_carry_the_controller_secret() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let custom = format!(
        "{}# fake: check-fail bad near {}\n",
        socks(1080),
        common::SECRET
    );
    let (s, v) = put_cfg(&c, &t, &custom, "\"0\"").await;
    assert_eq!(s, StatusCode::CONFLICT);
    let shoes = format!("{} {}", v["shoes_message"], v["problems"]);
    assert!(!shoes.contains(common::SECRET), "{shoes}");
    assert!(shoes.contains("••••••"), "{shoes}");
    let id = v["revision"]["id"].as_i64().unwrap();
    let uri: &'static str = Box::leak(format!("{CONFIG}/revisions/{id}").into_boxed_str());
    for uri in [uri, "/abc123/api/v1/config/revisions"] {
        // The user's own custom text may hold anything; only shoes' output is scrubbed.
        let v = json_of(get(uri).cookie(&t).send(&c.app).await).await;
        let msg = v.get("shoes_message").unwrap_or(&v[0]["shoes_message"]);
        assert!(msg.as_str().unwrap().contains("••••••"), "{v}");
        assert!(!msg.as_str().unwrap().contains(common::SECRET), "{v}");
    }
    let r = post(
        "/abc123/api/v1/config/check",
        &json!({ "custom_yaml": custom }).to_string(),
    )
    .cookie(&t)
    .send(&c.app)
    .await;
    let body = text(r).await;
    assert!(!body.contains(common::SECRET), "{body}");
    assert!(body.contains("••••••"), "{body}");
    // R28: the live revision's message in GET /config, too.
    let (s, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let live = v["revision"]["id"].as_i64().unwrap();
    let note = format!("shoes said {} once", common::SECRET);
    shoes_admin::panel_config::store::set_outcome(
        &c.db,
        live,
        shoes_admin::panel_config::Outcome::Unconfirmed,
        Some(note),
    )
    .await
    .unwrap();
    let v = json_of(get(CONFIG).cookie(&t).send(&c.app).await).await;
    let msg = v["live"]["shoes_message"].as_str().unwrap();
    assert_eq!(msg, "shoes said •••••• once", "{v}");
}

#[tokio::test]
async fn bad_path_and_query_are_json_400() {
    let c = ctx(false).await;
    let t = login(&c).await;
    for uri in [
        "/abc123/api/v1/config/revisions/abc",
        "/abc123/api/v1/config/revisions?limit=x",
    ] {
        let r = get(uri).cookie(&t).send(&c.app).await;
        assert_eq!(r.status(), StatusCode::BAD_REQUEST, "{uri}");
        assert!(json_of(r).await["message"].is_string());
    }
    let r = post("/abc123/api/v1/config/revisions/abc/restore", "")
        .cookie(&t)
        .header("if-match", "\"0\"")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    assert!(json_of(r).await["message"].is_string());
}

/// A restore is audited by its outcome: `config_restored` only when it took.
#[tokio::test]
async fn restore_audit_names_the_outcome() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (s, _) = put_cfg(
        &c,
        &t,
        &format!("{}# fake: check-fail no\n", socks(1080)),
        "\"0\"",
    )
    .await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (_, v) = put_cfg(&c, &t, &socks(1081), "\"0\"").await;
    let live = v["revision"]["id"].as_i64().unwrap();
    let (_, v) = put_cfg(&c, &t, &socks(1082), &format!("\"{live}\"")).await;
    let live2 = v["revision"]["id"].as_i64().unwrap();
    let restore = |id: i64, if_match: i64| {
        let uri: &'static str =
            Box::leak(format!("{CONFIG}/revisions/{id}/restore").into_boxed_str());
        post(uri, "")
            .cookie(&t)
            .header("if-match", &format!("\"{if_match}\""))
    };
    let r = restore(1, live2).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::CONFLICT);
    let r = restore(live, live2).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    let rows: Vec<String> =
        c.db.call(|conn| {
            let mut st = conn
                .prepare("SELECT action FROM audit_log WHERE action LIKE 'config_%' ORDER BY id")?;
            st.query_map([], |r| r.get(0))?.collect()
        })
        .await
        .unwrap();
    assert_eq!(
        rows,
        [
            "config_check_failed",
            "config_applied",
            "config_applied",
            "config_check_failed",
            "config_restored",
        ]
    );
}

#[tokio::test]
async fn failed_audit_write_does_not_fail_the_apply() {
    let c = ctx(false).await;
    let t = login(&c).await;
    c.db.call(|conn| conn.execute("DROP TABLE audit_log", []))
        .await
        .unwrap();
    let (s, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["outcome"], "applied");
}

const RELOAD: &str = "/abc123/api/v1/config/reload";

async fn reload(c: &Ctx, t: &str, if_match: &str) -> (StatusCode, Value) {
    let r = post(RELOAD, "")
        .cookie(t)
        .header("if-match", if_match)
        .send(&c.app)
        .await;
    (r.status(), json_of(r).await)
}

async fn audit_actions(c: &Ctx) -> Vec<String> {
    c.db.call(|c| {
        let mut st = c.prepare("SELECT action FROM audit_log ORDER BY id")?;
        st.query_map([], |r| r.get(0))?.collect()
    })
    .await
    .unwrap()
}

async fn revision_total(c: &Ctx, t: &str) -> usize {
    let r = get("/abc123/api/v1/config/revisions")
        .cookie(t)
        .send(&c.app)
        .await;
    json_of(r).await.as_array().unwrap().len()
}

fn hups(c: &Ctx) -> u32 {
    let path = c._dir.path().join("panel.shoes.yaml.hups");
    std::fs::read_to_string(path)
        .unwrap()
        .trim()
        .parse()
        .unwrap()
}

#[tokio::test]
async fn reload_confirms_and_records_no_revision() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let id = v["revision"]["id"].as_i64().unwrap();
    let (before, hups_before) = (revision_total(&c, &t).await, hups(&c));
    let (s, v) = reload(&c, &t, &format!("\"{id}\"")).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["outcome"], "applied");
    assert_eq!(v["revision"]["id"], id);
    assert_eq!(revision_total(&c, &t).await, before);
    assert_eq!(hups(&c), hups_before + 1);
    assert_eq!(audit_actions(&c).await.last().unwrap(), "config_reloaded");
}

#[tokio::test]
async fn reload_with_stale_if_match_is_412() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let id = v["revision"]["id"].as_i64().unwrap();
    let (s, v) = reload(&c, &t, &format!("\"{}\"", id + 1)).await;
    assert_eq!(s, StatusCode::PRECONDITION_FAILED, "{v}");
    assert_eq!(v["live"], id);
}

#[tokio::test]
async fn reload_without_if_match_is_428() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = post(RELOAD, "").cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::PRECONDITION_REQUIRED);
}

#[tokio::test]
async fn reload_over_drift_is_423() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, v) = put_cfg(&c, &t, &socks(1080), "\"0\"").await;
    let id = v["revision"]["id"].as_i64().unwrap();
    let path = c._dir.path().join("panel.shoes.yaml");
    let mut disk = std::fs::read_to_string(&path).unwrap();
    disk.push_str("# hand edit\n");
    std::fs::write(&path, disk).unwrap();
    let hups_before = hups(&c);
    let (s, _) = reload(&c, &t, &format!("\"{id}\"")).await;
    assert_eq!(s, StatusCode::LOCKED);
    assert_eq!(hups(&c), hups_before);
}

/// A reload shoes refuses keeps the servers it has: nothing to roll back,
/// and the live revision stays as it was.
#[tokio::test]
async fn reload_rejected_keeps_servers() {
    let c = ctx(false).await;
    let t = login(&c).await;
    // A TUN route change makes this apply a restart, so the marker only
    // answers the reload below.
    let custom = format!(
        "{}# fake: hup-retained\n- device_name: tun0\n  route_address: [10.0.0.0/8]\n",
        socks(1080)
    );
    let (s, v) = put_cfg(&c, &t, &custom, "\"0\"").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let id = v["revision"]["id"].as_i64().unwrap();
    let disk = std::fs::read_to_string(c._dir.path().join("panel.shoes.yaml")).unwrap();
    let (s, v) = reload(&c, &t, &format!("\"{id}\"")).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["outcome"], "rejected");
    assert!(v["shoes_message"].as_str().unwrap().contains("fake"), "{v}");
    assert_eq!(v["revision"]["id"], id);
    assert_eq!(
        std::fs::read_to_string(c._dir.path().join("panel.shoes.yaml")).unwrap(),
        disk
    );
    assert_eq!(
        audit_actions(&c).await.last().unwrap(),
        "config_reload_rejected"
    );
}
