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
use shoes_admin::supervisor::Supervisor;
use tower::ServiceExt;

const PW: &str = "correct-horse-battery";

struct Ctx {
    app: Router,
    db: Db,
    _dir: tempfile::TempDir,
}

async fn ctx(tls: bool) -> Ctx {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "<html></html>").unwrap();
    let config = AdminConfig {
        data_dir: dir.path().into(),
        config_dir: dir.path().into(),
        shoes_bin: "/nonexistent".into(),
        listen: if tls { "0.0.0.0:8443" } else { "127.0.0.1:0" }
            .parse()
            .unwrap(),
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
    let state = AppState {
        config: Arc::new(config),
        db: db.clone(),
        supervisor: Supervisor::start(fake, vec![OsString::from("ready")]),
        login_limiter: Arc::new(LoginLimiter::default()),
    };
    Ctx {
        app: router(state, Assets::Dir(dir.path().to_path_buf())),
        db,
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
    origin: Option<&'static str>,
    ip: &'static str,
}

fn post(uri: &'static str, body: &str) -> Req {
    Req {
        method: "POST",
        uri,
        body: Some(body.to_string()),
        cookie: None,
        origin: None,
        ip: "10.0.0.1",
    }
}

impl Req {
    fn cookie(mut self, token: &str) -> Self {
        self.cookie = Some(format!("shoes_admin_session={token}"));
        self
    }
    fn ip(mut self, ip: &'static str) -> Self {
        self.ip = ip;
        self
    }
    fn origin(mut self, o: &'static str) -> Self {
        self.origin = Some(o);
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
        if let Some(o) = self.origin {
            b = b.header("origin", o);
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
        origin: None,
        ip: "10.0.0.1",
    }
}

async fn text(r: Response<Body>) -> String {
    String::from_utf8(to_bytes(r.into_body(), 1 << 20).await.unwrap().to_vec()).unwrap()
}

const LOGIN: &str = "/abc123/api/v1/auth/login";
const ME: &str = "/abc123/api/v1/auth/me";
const LOGOUT: &str = "/abc123/api/v1/auth/logout";
const PASSWORD: &str = "/abc123/api/v1/auth/password";

fn good_login() -> String {
    format!(r#"{{"username":"admin","password":"{PW}"}}"#)
}

fn token_of(r: &Response<Body>) -> String {
    let c = r.headers()["set-cookie"].to_str().unwrap();
    c.strip_prefix("shoes_admin_session=")
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string()
}

async fn login(c: &Ctx) -> String {
    let r = post(LOGIN, &good_login()).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    token_of(&r)
}

#[tokio::test]
async fn login_sets_cookie_with_flags() {
    let c = ctx(true).await;
    let r = post(LOGIN, &good_login()).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    let cookie = r.headers()["set-cookie"].to_str().unwrap().to_string();
    for part in [
        "HttpOnly",
        "SameSite=Strict",
        "Path=/abc123/",
        "Max-Age=604800",
        "Secure",
    ] {
        assert!(cookie.contains(part), "{part} missing in {cookie}");
    }
    let c = ctx(false).await;
    let r = post(LOGIN, &good_login()).send(&c.app).await;
    let cookie = r.headers()["set-cookie"].to_str().unwrap();
    assert!(!cookie.contains("Secure"), "{cookie}");
    assert!(cookie.contains("HttpOnly"));
}

#[tokio::test]
async fn me_requires_session() {
    let c = ctx(false).await;
    let r = get(ME).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(text(r).await, r#"{"message":"Not signed in"}"#);
    let r = get(ME).cookie("bogus").send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    let t = login(&c).await;
    let r = get(ME).cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(text(r).await, r#"{"username":"admin"}"#);
}

#[tokio::test]
async fn wrong_password_401_then_429_after_five() {
    let c = ctx(false).await;
    let bad = r#"{"username":"admin","password":"nope"}"#;
    for _ in 0..5 {
        let r = post(LOGIN, bad).send(&c.app).await;
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(text(r).await, r#"{"message":"Wrong username or password"}"#);
    }
    let r = post(LOGIN, bad).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        text(r).await,
        r#"{"message":"Too many attempts, try again later"}"#
    );
    // The right password is refused too while limited, but other IPs are fine.
    let r = post(LOGIN, &good_login()).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    let r = post(LOGIN, &good_login()).ip("10.0.0.2").send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    // Only real wrong-password attempts are audited.
    let n: i64 =
        c.db.call(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM audit_log WHERE action = 'login_failed'",
                [],
                |r| r.get(0),
            )
        })
        .await
        .unwrap();
    assert_eq!(n, 5);
}

#[tokio::test]
async fn logout_invalidates_cookie() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = post(LOGOUT, "{}").cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    let cookie = r.headers()["set-cookie"].to_str().unwrap();
    assert!(cookie.starts_with("shoes_admin_session=;"), "{cookie}");
    assert!(cookie.contains("Max-Age=0"));
    assert!(cookie.contains("Path=/abc123/"));
    let r = get(ME).cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn password_change_ends_other_sessions() {
    let c = ctx(false).await;
    let a = login(&c).await;
    let b = login(&c).await;
    let body = format!(r#"{{"current":"{PW}","new":"a-brand-new-password"}}"#);
    let r = post(PASSWORD, &body).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        get(ME).cookie(&b).send(&c.app).await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        get(ME).cookie(&a).send(&c.app).await.status(),
        StatusCode::OK
    );
    // New password works, old does not.
    let new = r#"{"username":"admin","password":"a-brand-new-password"}"#;
    assert_eq!(
        post(LOGIN, new).send(&c.app).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        post(LOGIN, &good_login()).send(&c.app).await.status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn password_change_wrong_current_is_401() {
    let c = ctx(false).await;
    let a = login(&c).await;
    let body = r#"{"current":"wrong","new":"a-brand-new-password"}"#;
    let r = post(PASSWORD, body).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    let r = post(PASSWORD, body).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(text(r).await, r#"{"message":"Not signed in"}"#);
}

#[tokio::test]
async fn short_new_password_rejected() {
    let c = ctx(false).await;
    let a = login(&c).await;
    let body = format!(r#"{{"current":"{PW}","new":"short"}}"#);
    let r = post(PASSWORD, &body).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        text(r).await,
        r#"{"message":"New password must be at least 12 characters"}"#
    );
    // 11 multi-byte chars is still too short; 12 is enough.
    let body = format!(r#"{{"current":"{PW}","new":"ééééééééééé"}}"#);
    let r = post(PASSWORD, &body).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    let body = format!(r#"{{"current":"{PW}","new":"éééééééééééé"}}"#);
    let r = post(PASSWORD, &body).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn cross_origin_post_refused() {
    let c = ctx(false).await;
    let r = post(LOGIN, &good_login())
        .origin("https://evil.example")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        text(r).await,
        r#"{"message":"Cross-origin request refused"}"#
    );
    // Same host:port passes, whatever the scheme or case.
    let r = post(LOGIN, &good_login())
        .origin("https://PANEL.example:8443")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    let r = post(LOGIN, &good_login())
        .origin("https://panel.example")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    let r = post(LOGIN, &good_login()).origin("null").send(&c.app).await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn body_requires_json_content_type() {
    let c = ctx(false).await;
    for ct in ["text/plain", "application/x-www-form-urlencoded"] {
        let body = good_login();
        let mut req = Request::post(LOGIN)
            .header("host", "panel.example:8443")
            .header("content-type", ct)
            .header("content-length", body.len())
            .body(Body::from(body))
            .unwrap();
        req.extensions_mut().insert(peer("10.0.0.1"));
        let r = c.app.clone().oneshot(req).await.unwrap();
        assert_eq!(r.status(), StatusCode::FORBIDDEN, "{ct}");
    }
    let body = good_login();
    let mut req = Request::post(LOGIN)
        .header("host", "panel.example:8443")
        .header("content-type", "application/json; charset=utf-8")
        .header("content-length", body.len())
        .body(Body::from(body))
        .unwrap();
    req.extensions_mut().insert(peer("10.0.0.1"));
    let r = c.app.clone().oneshot(req).await.unwrap();
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    // No body, no content type needed.
    let mut req = Request::post(LOGOUT)
        .header("host", "panel.example:8443")
        .body(Body::empty())
        .unwrap();
    req.extensions_mut().insert(peer("10.0.0.1"));
    let r = c.app.clone().oneshot(req).await.unwrap();
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
}

async fn h2_style(c: &Ctx, origin: &str) -> StatusCode {
    let body = good_login();
    let mut req = Request::post("https://panel.example:8443/abc123/api/v1/auth/login")
        .header("origin", origin)
        .header("content-type", "application/json")
        .header("content-length", body.len())
        .body(Body::from(body))
        .unwrap();
    assert!(req.headers().get("host").is_none());
    req.extensions_mut().insert(peer("10.0.0.1"));
    c.app.clone().oneshot(req).await.unwrap().status()
}

#[tokio::test]
async fn authority_without_host_header_is_used() {
    let c = ctx(true).await;
    assert_eq!(
        h2_style(&c, "https://panel.example:8443").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        h2_style(&c, "https://evil.example").await,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_bad_logins_respect_the_limit() {
    let c = ctx(false).await;
    let bad = r#"{"username":"admin","password":"nope"}"#;
    let mut set = tokio::task::JoinSet::new();
    for _ in 0..10 {
        let app = c.app.clone();
        set.spawn(async move { post(LOGIN, bad).send(&app).await.status() });
    }
    let (mut n401, mut n429) = (0, 0);
    while let Some(s) = set.join_next().await {
        match s.unwrap() {
            StatusCode::UNAUTHORIZED => n401 += 1,
            StatusCode::TOO_MANY_REQUESTS => n429 += 1,
            other => panic!("unexpected {other}"),
        }
    }
    assert_eq!((n401, n429), (5, 5));
}
