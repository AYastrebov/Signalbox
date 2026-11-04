use std::ffi::OsString;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::ConnectInfo;
use axum::http::{Request, Response, StatusCode};
use shoes_admin::accounts;
use shoes_admin::config::AdminConfig;
use shoes_admin::db::Db;
use shoes_admin::http::{AppState, Assets, LoginLimiter, router};
use shoes_admin::supervisor::{ShoesState, Supervisor};
use tower::ServiceExt;

const PW: &str = "correct-horse-battery";

struct Ctx {
    app: Router,
    supervisor: Supervisor,
    _dir: tempfile::TempDir,
}

async fn ctx() -> Ctx {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "<html></html>").unwrap();
    let config = AdminConfig {
        data_dir: dir.path().into(),
        config_dir: dir.path().into(),
        shoes_bin: "/nonexistent".into(),
        listen: "127.0.0.1:0".parse().unwrap(),
        insecure_http: false,
        tls_cert: None,
        tls_key: None,
        panel_path: "abc123".into(),
        controller_addr: "127.0.0.1:19090".parse().unwrap(),
        controller_secret: "s".into(),
        ui_dir: None,
    };
    let fake = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-shoes.sh");
    let db = Db::open_in_memory().unwrap();
    accounts::create_account(&db, "admin", PW).await.unwrap();
    let supervisor = Supervisor::start(fake, vec![OsString::from("ready")]);
    let state = AppState {
        config: Arc::new(config),
        db,
        supervisor: supervisor.clone(),
        login_limiter: Arc::new(LoginLimiter::default()),
    };
    Ctx {
        app: router(state, Assets::Dir(dir.path().to_path_buf())),
        supervisor,
        _dir: dir,
    }
}

fn peer(ip: &str) -> ConnectInfo<SocketAddr> {
    ConnectInfo(format!("{ip}:5555").parse().unwrap())
}

struct Req {
    method: &'static str,
    uri: &'static str,
    body: Option<String>,
    cookie: Option<String>,
    ip: &'static str,
}

fn post(uri: &'static str, body: &str) -> Req {
    Req {
        method: "POST",
        uri,
        body: Some(body.to_string()),
        cookie: None,
        ip: "10.0.0.1",
    }
}

impl Req {
    fn cookie(mut self, token: &str) -> Self {
        self.cookie = Some(format!("shoes_admin_session={token}"));
        self
    }
    async fn send(self, app: &Router) -> Response<Body> {
        let mut b = Request::builder()
            .method(self.method)
            .uri(self.uri)
            .header("host", "panel.example:8443");
        if let Some(c) = &self.cookie {
            b = b.header("cookie", c);
        }
        let body = match self.body {
            Some(s) => {
                b = b
                    .header("content-type", "application/json")
                    .header("content-length", s.len());
                Body::from(s)
            }
            None => Body::empty(),
        };
        let mut req = b.body(body).unwrap();
        req.extensions_mut().insert(peer(self.ip));
        app.clone().oneshot(req).await.unwrap()
    }
}

fn get(uri: &'static str) -> Req {
    Req {
        method: "GET",
        uri,
        body: None,
        cookie: None,
        ip: "10.0.0.1",
    }
}

async fn text(r: Response<Body>) -> String {
    String::from_utf8(to_bytes(r.into_body(), 1 << 20).await.unwrap().to_vec()).unwrap()
}

const LOGIN: &str = "/abc123/api/v1/auth/login";
const STATUS: &str = "/abc123/api/v1/status";

async fn login(c: &Ctx) -> String {
    let body = format!(r#"{{"username":"admin","password":"{PW}"}}"#);
    let r = post(LOGIN, &body).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    let cookie = r.headers()["set-cookie"].to_str().unwrap();
    cookie
        .strip_prefix("shoes_admin_session=")
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn status_requires_session() {
    let c = ctx().await;
    let r = get(STATUS).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(text(r).await, r#"{"message":"Not signed in"}"#);
}

#[tokio::test]
async fn status_reports_supervisor_state() {
    let c = ctx().await;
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
    assert_eq!(v["mode"], "hub");
    assert_eq!(v["shoes"]["state"], "ready");
    assert_eq!(v["shoes"]["version"], "shoes 0.3.6");
    assert_eq!(v["shoes"]["restarts"], 0);
    assert!(v["shoes"]["pid"].is_u64());
    assert!(v["shoes"]["last_error"].is_null());
    assert_eq!(v["features"], serde_json::json!(["controller-proxy"]));
}
