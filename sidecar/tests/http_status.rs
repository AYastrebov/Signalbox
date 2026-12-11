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
            "mcp"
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
