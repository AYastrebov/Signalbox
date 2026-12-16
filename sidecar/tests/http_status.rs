mod common;

use axum::http::StatusCode;
use common::{ctx, get, login, text};
use shoes_admin::supervisor::ShoesState;

const STATUS: &str = "/abc123/api/v1/status";

#[tokio::test]
async fn status_requires_session() {
    let c = ctx(false).await;
    let r = get(STATUS).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(text(r).await, r#"{"message":"Not signed in"}"#);
    c.shutdown().await;
}

#[tokio::test]
async fn status_reports_supervisor_state() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while c.supervisor.status().state != ShoesState::Ready {
        assert!(
            std::time::Instant::now() < deadline,
            "supervisor never ready"
        );
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    let r = get(STATUS).cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-store");
    let v: serde_json::Value = serde_json::from_str(&text(r).await).unwrap();
    assert_eq!(v["admin_version"], env!("CARGO_PKG_VERSION"));
    let id = v["instance_id"].as_str().unwrap();
    assert_eq!(id.len(), 16, "{id}");
    assert!(id.bytes().all(|b| b.is_ascii_hexdigit()), "{id}");
    assert_eq!(v["mode"], "hub");
    assert_eq!(v["shoes"]["state"], "ready");
    assert_eq!(v["shoes"]["version"], "shoes 0.3.8");
    assert_eq!(v["shoes"]["restarts"], 0);
    assert!(v["shoes"]["pid"].is_u64());
    assert!(v["shoes"]["last_error"].is_null());
    assert_eq!(
        v["features"],
        serde_json::json!([
            "controller-proxy",
            "config-apply",
            "forms-listeners",
            "forms-adopt",
            "forms-server-all",
            "forms-exits",
            "forms-routing",
            "forms-certificates",
            "forms-global",
            "share-links",
            "wireguard-clients",
            "users",
            "user-usage",
            "user-limits",
            "user-paths",
            "api-tokens",
            "mcp",
            "certificate-status",
            "log-level",
            "recent-logs",
        ])
    );
    for dir in ["config", "data"] {
        let path = v["dirs"][dir].as_str().unwrap();
        assert!(std::path::Path::new(path).is_absolute(), "{dir}: {path}");
    }
    c.shutdown().await;
}

async fn instance_id(c: &common::Ctx, token: &str) -> String {
    let r = get(STATUS).cookie(token).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    let v: serde_json::Value = serde_json::from_str(&text(r).await).unwrap();
    v["instance_id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn instance_id_is_stable_per_process_and_new_per_start() {
    let a = ctx(false).await;
    let ta = login(&a).await;
    let first = instance_id(&a, &ta).await;
    assert_eq!(instance_id(&a, &ta).await, first, "same process, same id");
    let b = ctx(false).await;
    let tb = login(&b).await;
    assert_ne!(
        instance_id(&b, &tb).await,
        first,
        "a new start gets a new id"
    );
    a.shutdown().await;
    b.shutdown().await;
}

/// shoes quotes values in its messages, so only who may see secrets gets them.
#[tokio::test]
async fn a_read_token_gets_no_text_of_shoes() {
    use common::post;
    use shoes_admin::http::{Assets, router};
    use shoes_admin::supervisor::{Supervisor, SupervisorTiming};

    let mut c = ctx(false).await;
    let t = login(&c).await;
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
    for (scope, sees) in [("read", false), ("admin", true)] {
        let body = format!(r#"{{"name":"{scope}","scope":"{scope}"}}"#);
        let r = post("/abc123/api/v1/tokens", &body).cookie(&t);
        let v: serde_json::Value = serde_json::from_str(&text(r.send(&c.app).await).await).unwrap();
        let bearer = format!("Bearer {}", v["token"].as_str().unwrap());
        let r = get(STATUS).header("authorization", &bearer);
        let body = text(r.send(&c.app).await).await;
        assert!(!body.contains(&secret), "{scope}: {body}");
        let v: serde_json::Value = serde_json::from_str(&body).unwrap();
        // It may be running again, which clears `last_error`.
        assert!(sees || v["shoes"]["last_error"].is_null(), "{scope}: {v}");
        let exit = &v["shoes"]["last_exit"];
        assert_eq!(exit["code"], 101, "{scope}: {v}");
        assert_eq!(exit["message"].is_string(), sees, "{scope}: {v}");

        let r = get("/abc123/api/v1/logs/recent").header("authorization", &bearer);
        let r = r.send(&c.app).await;
        assert_eq!(r.status(), if sees { 200 } else { 403 });
        let body = text(r).await;
        assert_eq!(body.contains("fake panic"), sees, "{scope}: {body}");
        assert!(!body.contains(&secret), "{scope}: {body}");
    }
    crashing.shutdown().await;
    c.shutdown().await;
}
