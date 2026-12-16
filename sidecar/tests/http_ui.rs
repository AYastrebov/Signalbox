use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, Response, StatusCode};
use shoes_admin::config::AdminConfig;
use shoes_admin::db::Db;
use shoes_admin::http::{AppState, Assets, LoginLimiter, router};
use shoes_admin::panel_config::pipeline::{Pipeline, PipelineDeps, PipelineTiming};
use shoes_admin::supervisor::Supervisor;
use tower::ServiceExt;

const INDEX: &str =
    r#"<!doctype html><html><head><base href="/"><title>t</title></head><body></body></html>"#;

async fn app(dir: &tempfile::TempDir) -> Router {
    std::fs::write(dir.path().join("index.html"), INDEX).unwrap();
    std::fs::create_dir_all(dir.path().join("assets")).unwrap();
    std::fs::write(dir.path().join("assets/app.js"), "console.log(1)").unwrap();
    std::fs::write(dir.path().join("favicon.svg"), "<svg/>").unwrap();
    std::fs::write(dir.path().join("robots.txt"), "User-agent: *").unwrap();
    let fake = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-shoes.sh");
    let config = AdminConfig {
        data_dir: dir.path().into(),
        config_dir: dir.path().into(),
        shoes_bin: fake.clone(),
        listen: "127.0.0.1:0".parse().unwrap(),
        insecure_http: false,
        tls_cert: None,
        tls_key: None,
        panel_path: "abc123".into(),
        controller_addr: "127.0.0.1:19090".parse().unwrap(),
        controller_secret: "s".into(),
        ui_dir: None,
        apply_batch_window_ms: 300,
    };
    let db = Db::open_in_memory().unwrap();
    let supervisor = Supervisor::start(
        fake.clone(),
        vec![OsString::from("ready")],
        std::env::temp_dir(),
        None,
    );
    let pipeline = Pipeline::start(
        PipelineDeps {
            db: db.clone(),
            supervisor: supervisor.clone(),
            shoes_bin: fake,
            config_dir: dir.path().to_path_buf(),
        },
        PipelineTiming::production(std::time::Duration::from_millis(300)),
    )
    .await
    .unwrap();
    let state = AppState {
        config: Arc::new(config),
        db,
        supervisor,
        pipeline,
        login_limiter: Arc::new(LoginLimiter::default()),
        token_limiter: Default::default(),
        uncounted: Default::default(),
        certificates: shoes_admin::certificates::Certificates::new(dir.path().to_path_buf()),
        http: shoes_admin::http::controller_client(),
        session_recheck: shoes_admin::http::SESSION_RECHECK,
        generate_timeout: shoes_admin::generate::GENERATE_TIMEOUT,
        acme: shoes_admin::acme_terms::AcmeFetch::new(),
        sandbox: shoes_admin::sandbox::Sandbox::new(env!("CARGO_BIN_EXE_shoes-admin").into()),
        instance_id: shoes_admin::http::new_instance_id(),
    };
    router(state, Assets::Dir(dir.path().to_path_buf()))
}

async fn get(app: &Router, uri: &str) -> Response<Body> {
    app.clone()
        .oneshot(Request::get(uri).body(Body::empty()).unwrap())
        .await
        .unwrap()
}

async fn text(r: Response<Body>) -> String {
    String::from_utf8(to_bytes(r.into_body(), 1 << 20).await.unwrap().to_vec()).unwrap()
}

#[tokio::test]
async fn index_has_rewritten_base() {
    let dir = tempfile::tempdir().unwrap();
    let r = get(&app(&dir).await, "/abc123/").await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-cache");
    assert_eq!(r.headers()["content-type"], "text/html; charset=utf-8");
    assert_eq!(r.headers()["x-content-type-options"], "nosniff");
    assert_eq!(r.headers()["referrer-policy"], "no-referrer");
    // The exact policy: a prefix check would let a third-party origin slip in.
    assert_eq!(
        r.headers()["content-security-policy"],
        "default-src 'self'; connect-src 'self'; img-src 'self' data:; \
         style-src 'self' 'unsafe-inline'; font-src 'self'"
    );
    let body = text(r).await;
    assert!(body.contains(r#"<base href="/abc123/">"#), "{body}");
    assert!(!body.contains(r#"<base href="/">"#));
}

#[tokio::test]
async fn deep_link_serves_index() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir).await;
    let r = get(&app, "/abc123/settings").await;
    assert_eq!(r.status(), StatusCode::OK);
    let deep = text(r).await;
    assert!(deep.contains(r#"<base href="/abc123/">"#));
    assert_eq!(deep, text(get(&app, "/abc123/").await).await);
    assert_eq!(get(&app, "/abc123/a/b/c").await.status(), StatusCode::OK);
}

#[tokio::test]
async fn missing_slash_redirects() {
    let dir = tempfile::tempdir().unwrap();
    let r = get(&app(&dir).await, "/abc123").await;
    assert_eq!(r.status(), StatusCode::PERMANENT_REDIRECT);
    assert_eq!(r.headers()["location"], "/abc123/");
    // The hub's security headers go on every response, redirects included.
    assert_eq!(r.headers()["x-content-type-options"], "nosniff");
    assert_eq!(r.headers()["referrer-policy"], "no-referrer");
    assert_eq!(
        r.headers()["content-security-policy"],
        "default-src 'self'; connect-src 'self'; img-src 'self' data:; \
         style-src 'self' 'unsafe-inline'; font-src 'self'"
    );
}

#[tokio::test]
async fn assets_are_served_with_immutable_cache() {
    let dir = tempfile::tempdir().unwrap();
    let r = get(&app(&dir).await, "/abc123/assets/app.js").await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(
        r.headers()["cache-control"],
        "public, max-age=31536000, immutable"
    );
    assert!(
        r.headers()["content-type"]
            .to_str()
            .unwrap()
            .contains("javascript")
    );
    assert_eq!(text(r).await, "console.log(1)");
}

#[tokio::test]
async fn missing_asset_is_404_not_index() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir).await;
    for uri in [
        "/abc123/assets/nope.js",
        "/abc123/assets/",
        "/abc123/foo.css",
    ] {
        let r = get(&app, uri).await;
        assert_eq!(r.status(), StatusCode::NOT_FOUND, "{uri}");
        assert!(!text(r).await.contains("<base"), "{uri}");
    }
}

#[tokio::test]
async fn vite_manifest_is_not_served() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir).await;
    std::fs::create_dir_all(dir.path().join(".vite")).unwrap();
    std::fs::write(dir.path().join(".vite/manifest.json"), "{}").unwrap();
    let r = get(&app, "/abc123/.vite/manifest.json").await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn asset_path_traversal_is_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir).await;
    let r = get(&app, "/abc123/assets/..%2f..%2fadmin.toml").await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    let r = get(&app, "/abc123/assets/../index.html").await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    assert!(text(r).await.is_empty());
}

#[tokio::test]
async fn index_html_gets_the_rewritten_base() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir).await;
    let r = get(&app, "/abc123/index.html").await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["content-type"], "text/html; charset=utf-8");
    assert_eq!(r.headers()["cache-control"], "no-cache");
    assert_eq!(text(r).await, text(get(&app, "/abc123/").await).await);
}

#[tokio::test]
async fn hidden_files_are_not_served() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir).await;
    std::fs::write(dir.path().join(".env"), "SECRET=1").unwrap();
    std::fs::write(dir.path().join("assets/.hidden.js"), "x").unwrap();
    for uri in ["/abc123/.env", "/abc123/assets/.hidden.js"] {
        let r = get(&app, uri).await;
        assert_eq!(r.status(), StatusCode::NOT_FOUND, "{uri}");
        assert!(text(r).await.is_empty(), "{uri}");
    }
}

/// A first segment that merely starts with the panel path is an app route,
/// not a path with the panel path stripped twice.
#[tokio::test]
async fn panel_path_is_stripped_once_at_a_segment_boundary() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir).await;
    // "abc123favicon.svg" is not favicon.svg.
    assert_eq!(
        get(&app, "/abc123/abc123favicon.svg").await.status(),
        StatusCode::NOT_FOUND
    );
    // "abc123api/x" is an app route, not the API namespace.
    let r = get(&app, "/abc123/abc123api/x").await;
    assert_eq!(r.status(), StatusCode::OK);
    assert!(text(r).await.contains(r#"<base href="/abc123/">"#));
    let r = get(&app, "/abc123/abc123foo").await;
    assert_eq!(r.status(), StatusCode::OK);
}

#[tokio::test]
async fn outside_panel_path_is_404() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir).await;
    for uri in ["/", "/other/", "/abc1234/", "/api/v1/status"] {
        let r = get(&app, uri).await;
        assert_eq!(r.status(), StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(r.headers()["x-content-type-options"], "nosniff", "{uri}");
        assert!(text(r).await.is_empty(), "{uri}");
    }
}

#[tokio::test]
async fn config_json_reports_hub() {
    let dir = tempfile::tempdir().unwrap();
    let r = get(&app(&dir).await, "/abc123/config.json").await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-store");
    assert_eq!(r.headers()["content-type"], "application/json");
    assert_eq!(text(r).await, r#"{"mode":"hub"}"#);
}

#[tokio::test]
async fn root_level_files_are_served_from_ui_root() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir).await;
    let r = get(&app, "/abc123/favicon.svg").await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-cache");
    assert_eq!(r.headers()["content-type"], "image/svg+xml");
    assert_eq!(text(r).await, "<svg/>");
    let r = get(&app, "/abc123/robots.txt").await;
    assert_eq!(r.status(), StatusCode::OK);
    assert!(
        r.headers()["content-type"]
            .to_str()
            .unwrap()
            .starts_with("text/plain")
    );
    // A missing one is 404, never index.html.
    let r = get(&app, "/abc123/missing.ico").await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    assert!(text(r).await.is_empty());
    // Nested file-like paths are not served from the root.
    assert_eq!(
        get(&app, "/abc123/sub/favicon.svg").await.status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn spa_fallback_is_get_head_only() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(&dir).await;
    for method in ["POST", "PUT", "DELETE", "PATCH"] {
        for uri in ["/abc123/", "/abc123/settings", "/abc123/nope/x"] {
            let r = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(uri)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r.status(), StatusCode::NOT_FOUND, "{method} {uri}");
            assert!(text(r).await.is_empty(), "{method} {uri}");
        }
    }
    let r = app
        .clone()
        .oneshot(
            Request::builder()
                .method("HEAD")
                .uri("/abc123/settings")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
}
