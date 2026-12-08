//! Revisions carry the form-managed entries next to the custom text.
mod common;

use axum::http::StatusCode;
use common::{Ctx, ctx, get, login, post, put, text};
use serde_json::{Value, json};
use shoes_admin::panel_config::managed::ManagedEntry;
use shoes_admin::panel_config::pipeline::{ApplyRequest, Urgency};
use shoes_admin::panel_config::render::{HEADER, MARKER};
use shoes_admin::panel_config::{ApplyOutcome, ApplyResult, ImpactKind, store};

const CONFIG: &str = "/abc123/api/v1/config";

fn socks(port: u16) -> String {
    format!("- address: 127.0.0.1:{port}\n  protocol:\n    type: socks\n")
}

fn row(id: u32, port: u16) -> ManagedEntry {
    row_with(id, port, true, "")
}

fn row_with(id: u32, port: u16, enabled: bool, note: &str) -> ManagedEntry {
    ManagedEntry {
        user_ports: None,
        users: None,
        id,
        enabled,
        note: note.to_string(),
        entry: json!({ "address": format!("127.0.0.1:{port}"), "protocol": { "type": "socks" } }),
    }
}

async fn json_of(r: axum::http::Response<axum::body::Body>) -> Value {
    serde_json::from_str(&text(r).await).unwrap()
}

/// `Req` takes a `&'static str` URI (the shared helpers are built around
/// constants); leaking a per-test path is fine in a test process.
fn leak(s: String) -> &'static str {
    Box::leak(s.into_boxed_str())
}

async fn apply(
    c: &Ctx,
    custom: &str,
    managed: Option<Vec<ManagedEntry>>,
    expected_live: Option<i64>,
) -> ApplyResult {
    c.pipeline
        .apply(ApplyRequest {
            custom_yaml: custom.to_string(),
            message: "test".to_string(),
            actor: "admin".to_string(),
            expected_live,
            urgency: Urgency::Now,
            restored_from: None,
            managed,
        })
        .await
        .unwrap_or_else(|e| panic!("apply failed: {e}"))
}

fn rev_id(r: &ApplyResult) -> i64 {
    r.revision.as_ref().expect("a revision").id
}

fn disk(c: &Ctx) -> String {
    std::fs::read_to_string(c._dir.path().join("panel.shoes.yaml")).unwrap()
}

async fn revision(c: &Ctx, t: &str, id: i64) -> Value {
    let r = get(leak(format!("{CONFIG}/revisions/{id}")))
        .cookie(t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    json_of(r).await
}

async fn revision_count(c: &Ctx) -> usize {
    store::list_revisions(&c.db, None, 100).await.unwrap().len()
}

#[tokio::test]
async fn editor_put_keeps_managed_rows() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let first = apply(&c, &socks(1080), Some(vec![row(1, 1090)]), None).await;
    assert_eq!(first.outcome, ApplyOutcome::Applied, "{first:?}");
    let id = rev_id(&first);

    let body = json!({ "custom_yaml": socks(1081), "message": "m" }).to_string();
    let r = put(CONFIG, &body)
        .cookie(&t)
        .header("if-match", &format!("\"{id}\""))
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    let v = json_of(r).await;
    let next = v["revision"]["id"].as_i64().unwrap();
    assert!(next > id);

    let rev = revision(&c, &t, next).await;
    assert_eq!(rev["managed"], json!([row(1, 1090)]));
    assert_eq!(rev["custom_yaml"], socks(1081));
    let file = disk(&c);
    assert!(file.contains("# managed: 1\n"), "{file}");
    assert!(file.contains("127.0.0.1:1090"), "{file}");
    assert!(file.contains("127.0.0.1:1081"), "{file}");

    let view = json_of(get(CONFIG).cookie(&t).send(&c.app).await).await;
    assert_eq!(view["managed"], json!([row(1, 1090)]));
}

#[tokio::test]
async fn restore_brings_back_managed() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let a = apply(&c, &socks(1080), Some(vec![row(1, 1090)]), None).await;
    let a = rev_id(&a);
    let b = apply(&c, &socks(1081), Some(vec![]), Some(a)).await;
    assert_eq!(b.outcome, ApplyOutcome::Applied, "{b:?}");
    let b = rev_id(&b);
    assert_eq!(revision(&c, &t, b).await["managed"], json!([]));

    let r = post(leak(format!("{CONFIG}/revisions/{a}/restore")), "")
        .cookie(&t)
        .header("if-match", &format!("\"{b}\""))
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    let restored = json_of(r).await["revision"]["id"].as_i64().unwrap();
    let rev = revision(&c, &t, restored).await;
    assert_eq!(rev["managed"], json!([row(1, 1090)]));
    assert_eq!(rev["custom_yaml"], socks(1080));
    assert_eq!(rev["restored_from"], a);
    assert!(disk(&c).contains("# managed: 1\n"));
}

#[tokio::test]
async fn same_desired_state_is_unchanged() {
    let c = ctx(false).await;
    let first = apply(&c, &socks(1080), Some(vec![row(1, 1090)]), None).await;
    let id = rev_id(&first);
    let again = apply(&c, &socks(1080), Some(vec![row(1, 1090)]), Some(id)).await;
    assert_eq!(again.outcome, ApplyOutcome::Unchanged, "{again:?}");
    assert_eq!(rev_id(&again), id);
    // `None` keeps the live rows, so the same text is unchanged too.
    let again = apply(&c, &socks(1080), None, Some(id)).await;
    assert_eq!(again.outcome, ApplyOutcome::Unchanged, "{again:?}");
    assert_eq!(revision_count(&c).await, 1);
    // Dropping the rows is a change.
    let dropped = apply(&c, &socks(1080), Some(vec![]), Some(id)).await;
    assert_eq!(dropped.outcome, ApplyOutcome::Applied, "{dropped:?}");
    assert!(!disk(&c).contains("# managed:"));
}

#[tokio::test]
async fn import_moves_everything_to_custom() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let first = apply(&c, &socks(1080), Some(vec![row(1, 1090)]), None).await;
    assert_eq!(first.outcome, ApplyOutcome::Applied, "{first:?}");
    let path = c._dir.path().join("panel.shoes.yaml");
    let mut file = disk(&c);
    file.push_str("# hand edit\n");
    std::fs::write(&path, file).unwrap();

    let r = post("/abc123/api/v1/config/drift/import", "")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    let v = json_of(r).await;
    assert_eq!(v["outcome"], "applied", "{v}");
    let rev = revision(&c, &t, v["revision"]["id"].as_i64().unwrap()).await;
    assert_eq!(rev["managed"], json!([]));
    let custom = rev["custom_yaml"].as_str().unwrap();
    assert!(custom.contains("127.0.0.1:1090"), "{custom}");
    assert!(custom.contains("127.0.0.1:1080"), "{custom}");
    assert!(custom.contains("# hand edit"), "{custom}");
    assert!(!custom.contains("# managed:"), "{custom}");
    assert!(!disk(&c).contains("# managed:"));
    let view = json_of(get(CONFIG).cookie(&t).send(&c.app).await).await;
    assert_eq!(view["managed"], json!([]));
    assert_eq!(view["drift"], false);
}

/// A hand-written file with the header and marker but no managed items
/// imports as its custom text: only the panel's lines are dropped.
#[tokio::test]
async fn import_of_a_marker_only_file_drops_just_the_marker() {
    let c = ctx(false).await;
    let t = login(&c).await;
    apply(&c, &socks(1080), None, None).await;
    let custom = format!("# mine\n{}", socks(1082));
    let path = c._dir.path().join("panel.shoes.yaml");
    std::fs::write(&path, format!("{HEADER}\n{MARKER}\n{custom}")).unwrap();

    let r = post("/abc123/api/v1/config/drift/import", "")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
    let v = json_of(r).await;
    assert_eq!(v["outcome"], "applied", "{v}");
    let rev = revision(&c, &t, v["revision"]["id"].as_i64().unwrap()).await;
    assert_eq!(rev["custom_yaml"], custom);
    assert_eq!(rev["managed"], json!([]));
}

#[tokio::test]
async fn check_renders_the_live_rows_unless_given() {
    let c = ctx(false).await;
    apply(&c, &socks(1080), Some(vec![row(1, 1090)]), None).await;
    let same = c.pipeline.check(&socks(1080), None).await.unwrap();
    assert!(same.ok, "{same:?}");
    assert_eq!(same.impact.unwrap().kind, ImpactKind::None);
    let without = c.pipeline.check(&socks(1080), Some(vec![])).await.unwrap();
    assert!(without.ok, "{without:?}");
    assert_ne!(without.impact.unwrap().kind, ImpactKind::None);
}

/// A rows-only change that renders the same file (here a note) is stored
/// and applied, without touching the file or shoes.
#[tokio::test]
async fn note_only_edit_is_stored() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let first = apply(&c, &socks(1080), Some(vec![row(1, 1090)]), None).await;
    let id = rev_id(&first);
    let before = disk(&c);
    let noted = vec![row_with(1, 1090, true, "edge")];
    let res = apply(&c, &socks(1080), Some(noted.clone()), Some(id)).await;
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    let next = rev_id(&res);
    assert!(next > id);
    assert_eq!(revision(&c, &t, next).await["managed"], json!(noted));
    assert_eq!(disk(&c), before);
    let view = json_of(get(CONFIG).cookie(&t).send(&c.app).await).await;
    assert_eq!(view["live"]["id"], next);
    assert_eq!(view["drift"], false);
    // The same rows again are unchanged.
    let again = apply(&c, &socks(1080), Some(noted), Some(next)).await;
    assert_eq!(again.outcome, ApplyOutcome::Unchanged, "{again:?}");
}

/// Adding, then editing, a disabled row renders the same file: each is
/// still a new revision.
#[tokio::test]
async fn disabled_row_changes_are_stored() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let first = apply(&c, &socks(1080), Some(vec![row(1, 1090)]), None).await;
    let id = rev_id(&first);
    let before = disk(&c);
    let added = vec![row(1, 1090), row_with(2, 1091, false, "")];
    let res = apply(&c, &socks(1080), Some(added.clone()), Some(id)).await;
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    let second = rev_id(&res);
    assert_eq!(revision(&c, &t, second).await["managed"], json!(added));
    let edited = vec![row(1, 1090), row_with(2, 1092, false, "")];
    let res = apply(&c, &socks(1080), Some(edited.clone()), Some(second)).await;
    assert_eq!(res.outcome, ApplyOutcome::Applied, "{res:?}");
    let third = rev_id(&res);
    assert!(third > second);
    assert_eq!(revision(&c, &t, third).await["managed"], json!(edited));
    assert_eq!(disk(&c), before);
    assert_eq!(revision_count(&c).await, 3);
}

/// shoes numbers items across the whole file. With one enabled managed row,
/// its `config[0]` is that row, not the first custom item, so the problem
/// has no custom line.
#[tokio::test]
async fn check_error_indexes_count_the_managed_items() {
    let c = ctx(false).await;
    let custom = format!("{}# fake: check-fail bad\n", socks(1080));
    let res = c.pipeline.check(&custom, Some(vec![])).await.unwrap();
    assert_eq!(res.problems[0].entry, Some(0));
    assert_eq!(res.problems[0].line, Some(1));
    let res = c
        .pipeline
        .check(&custom, Some(vec![row(1, 1090)]))
        .await
        .unwrap();
    assert!(!res.ok);
    assert_eq!(res.problems[0].entry, Some(0));
    assert_eq!(res.problems[0].line, None, "{res:?}");
}

#[tokio::test]
async fn apply_refuses_duplicate_name() {
    let c = ctx(false).await;
    let named = |id: u32, port: u16| ManagedEntry {
        user_ports: None,
        users: None,
        id,
        enabled: true,
        note: String::new(),
        entry: json!({ "name": "edge", "address": format!("127.0.0.1:{port}"), "protocol": { "type": "socks" } }),
    };
    let before = revision_count(&c).await;
    let err = c
        .pipeline
        .apply(ApplyRequest {
            custom_yaml: "- name: edge\n  address: 127.0.0.1:2\n  protocol:\n    type: socks\n"
                .to_string(),
            message: "test".to_string(),
            actor: "admin".to_string(),
            expected_live: None,
            urgency: Urgency::Now,
            restored_from: None,
            managed: Some(vec![named(1, 1)]),
        })
        .await
        .expect_err("a duplicate name is refused");
    match err {
        shoes_admin::panel_config::pipeline::ApplyError::Invalid(p) => {
            assert!(
                p[0].message
                    .contains("name `edge` is already defined by the panel's listener `edge`")
            );
            assert_eq!(p[0].line, Some(1));
        }
        other => panic!("expected Invalid, got {other}"),
    }
    assert_eq!(revision_count(&c).await, before);
}

/// shoes 0.3.7 allows one `global_settings`, counting `global_limits`, its
/// old name, as one: a custom `global_limits` beside a disabled panel row
/// is refused.
#[tokio::test]
async fn apply_refuses_a_second_global_settings() {
    let c = ctx(false).await;
    let before = revision_count(&c).await;
    let err = c
        .pipeline
        .apply(ApplyRequest {
            custom_yaml: "- global_limits:\n    max_connections: 10\n".to_string(),
            message: "test".to_string(),
            actor: "admin".to_string(),
            expected_live: None,
            urgency: Urgency::Now,
            restored_from: None,
            managed: Some(vec![ManagedEntry {
                user_ports: None,
                users: None,
                id: 1,
                enabled: false,
                note: String::new(),
                entry: json!({ "global_settings": { "max_streams": 4 } }),
            }]),
        })
        .await
        .expect_err("a second global_settings is refused");
    match err {
        shoes_admin::panel_config::pipeline::ApplyError::Invalid(p) => {
            assert_eq!(
                p[0].message,
                "global_settings is already defined by the panel's global settings; shoes allows one"
            );
            assert_eq!(p[0].line, Some(1));
        }
        other => panic!("expected Invalid, got {other}"),
    }
    assert_eq!(revision_count(&c).await, before);
}

/// A rule-set group and a rule group share one set of names in shoes 0.3.7
/// ("duplicate or empty rule group name").
#[tokio::test]
async fn apply_refuses_a_rule_group_named_as_a_rule_set_group() {
    let c = ctx(false).await;
    let before = revision_count(&c).await;
    let err = c
        .pipeline
        .apply(ApplyRequest {
            custom_yaml:
                "- rule_group: lists\n  rules:\n    - masks: a.example\n      action: block\n"
                    .to_string(),
            message: "test".to_string(),
            actor: "admin".to_string(),
            expected_live: None,
            urgency: Urgency::Now,
            restored_from: None,
            managed: Some(vec![ManagedEntry {
                user_ports: None,
                users: None,
                id: 1,
                enabled: true,
                note: String::new(),
                entry: json!({ "rule_source_group": "lists", "rules": ["ads.srs"] }),
            }]),
        })
        .await
        .expect_err("a shared name is refused");
    match err {
        shoes_admin::panel_config::pipeline::ApplyError::Invalid(p) => {
            assert_eq!(
                p[0].message,
                "rule group `lists` is already defined by the panel's rule-set group `lists`"
            );
            assert_eq!(p[0].line, Some(1));
        }
        other => panic!("expected Invalid, got {other}"),
    }
    assert_eq!(revision_count(&c).await, before);
}

#[tokio::test]
async fn check_reports_a_name_clash_without_running_shoes_check() {
    let c = ctx(false).await;
    // The marker makes the fake shoes check fail, so a Shoes problem would
    // show that it ran.
    let custom = "- name: edge\n  address: 127.0.0.1:2\n  protocol:\n    type: socks\n# fake: check-fail bad\n";
    let managed = ManagedEntry {
        user_ports: None,
        users: None,
        id: 1,
        enabled: true,
        note: String::new(),
        entry: json!({ "name": "edge", "address": "127.0.0.1:1", "protocol": { "type": "socks" } }),
    };
    let res = c.pipeline.check(custom, Some(vec![managed])).await.unwrap();
    assert!(!res.ok);
    assert_eq!(res.problems.len(), 1, "{res:?}");
    assert_eq!(
        res.problems[0].source,
        shoes_admin::panel_config::ProblemSource::Rules
    );
    assert!(
        res.problems[0]
            .message
            .contains("name `edge` is already defined by the panel's listener `edge`")
    );
}

#[tokio::test]
async fn check_reports_a_nested_client_name_clash() {
    let c = ctx(false).await;
    let managed = ManagedEntry {
        user_ports: None,
        users: None,
        id: 1,
        enabled: true,
        note: String::new(),
        entry: json!({ "client_group": "g", "client_proxies": [
            { "name": "nl", "address": "127.0.0.1:1", "protocol": { "type": "socks" } }
        ] }),
    };
    let custom = "- address: 127.0.0.1:2\n  protocol:\n    type: socks\n  rules:\n    - masks: 0.0.0.0/0\n      client_chain:\n        - name: nl\n          address: 127.0.0.1:3\n          protocol:\n            type: socks\n";
    let res = c.pipeline.check(custom, Some(vec![managed])).await.unwrap();
    assert!(!res.ok);
    assert!(
        res.problems
            .iter()
            .any(|p| p.message == "name `nl` is already defined by the panel's exit `g`"),
        "{res:?}"
    );
}

#[tokio::test]
async fn check_reports_an_inline_name_repeating_its_servers() {
    let c = ctx(false).await;
    let managed = ManagedEntry {
        user_ports: None,
        users: None,
        id: 1,
        enabled: true,
        note: String::new(),
        entry: json!({ "client_group": "g", "client_proxies": [
            { "name": "g", "address": "127.0.0.1:1", "protocol": { "type": "socks" } }
        ] }),
    };
    let res = c.pipeline.check("", Some(vec![managed])).await.unwrap();
    assert!(!res.ok);
    assert!(
        res.problems
            .iter()
            .any(|p| p.message == "name `g` is defined more than once in the panel's exit `g`"),
        "{res:?}"
    );
}
