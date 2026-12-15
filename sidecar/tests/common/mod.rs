//! HTTP test helpers shared by the integration tests (`mod common;`).
#![allow(dead_code)]

use std::ffi::OsString;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::ConnectInfo;
use axum::http::{Request, Response, StatusCode};
use shoes_admin::accounts;
use shoes_admin::config::AdminConfig;
use shoes_admin::db::Db;
use shoes_admin::http::{AppState, Assets, HttpClient, LoginLimiter, router};
use shoes_admin::panel_config::pipeline::{Pipeline, PipelineDeps, PipelineTiming};
use shoes_admin::sandbox::Sandbox;
use shoes_admin::supervisor::{Supervisor, SupervisorTiming};
use tower::ServiceExt;

pub const PW: &str = "correct-horse-battery";
pub const SECRET: &str = "s3cret-controller";
pub const LOGIN: &str = "/abc123/api/v1/auth/login";
pub const LOGOUT: &str = "/abc123/api/v1/auth/logout";

pub struct Ctx {
    pub app: Router,
    pub db: Db,
    pub supervisor: Supervisor,
    pub pipeline: Pipeline,
    /// The state behind `app`, for tests that serve it themselves.
    pub state: AppState,
    pub _dir: tempfile::TempDir,
}

impl Ctx {
    /// Stops the fake shoes and waits for it to exit, instead of leaving it
    /// to `kill_on_drop` when the test's runtime goes away.
    pub async fn shutdown(self) {
        self.supervisor.shutdown().await;
    }
}

pub async fn ctx(tls: bool) -> Ctx {
    ctx_with(tls, "127.0.0.1:19090".parse().unwrap()).await
}

/// Like `ctx`, with the controller at `controller_addr`.
pub async fn ctx_with(tls: bool, controller_addr: SocketAddr) -> Ctx {
    ctx_opts(tls, controller_addr, shoes_admin::http::SESSION_RECHECK).await
}

/// Like `ctx_with`, re-checking the session of open streams every `recheck`.
pub async fn ctx_opts(tls: bool, controller_addr: SocketAddr, recheck: Duration) -> Ctx {
    ctx_gen(tls, controller_addr, recheck, None, Duration::from_secs(5)).await
}

/// Like `ctx_opts`, with the generators run from `generate_bin` (default: the
/// fake) under `generate_timeout`. The supervisor and pipeline keep the fake.
pub async fn ctx_gen(
    tls: bool,
    controller_addr: SocketAddr,
    recheck: Duration,
    generate_bin: Option<PathBuf>,
    generate_timeout: Duration,
) -> Ctx {
    ctx_full(
        tls,
        controller_addr,
        recheck,
        generate_bin,
        generate_timeout,
        shoes_admin::acme_terms::AcmeFetch::new(),
        shoes_admin::http::controller_client(),
        None,
    )
    .await
}

/// Like `ctx_with`, running the real shoes at `bin`.
pub async fn ctx_shoes(bin: PathBuf, controller_addr: SocketAddr) -> Ctx {
    ctx_full(
        false,
        controller_addr,
        shoes_admin::http::SESSION_RECHECK,
        Some(bin.clone()),
        Duration::from_secs(15),
        shoes_admin::acme_terms::AcmeFetch::new(),
        shoes_admin::http::controller_client(),
        Some(bin),
    )
    .await
}

/// Like `ctx`, with ACME directories fetched by `acme` (a test's roots).
pub async fn ctx_acme(acme: shoes_admin::acme_terms::AcmeFetch) -> Ctx {
    ctx_full(
        false,
        "127.0.0.1:19090".parse().unwrap(),
        shoes_admin::http::SESSION_RECHECK,
        None,
        Duration::from_secs(5),
        acme,
        shoes_admin::http::controller_client(),
        None,
    )
    .await
}

/// Like `ctx_with`, talking to the controller through `http` (a client with
/// short proxy timeouts).
pub async fn ctx_http(controller_addr: SocketAddr, http: HttpClient) -> Ctx {
    ctx_full(
        false,
        controller_addr,
        shoes_admin::http::SESSION_RECHECK,
        None,
        Duration::from_secs(5),
        shoes_admin::acme_terms::AcmeFetch::new(),
        http,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn ctx_full(
    tls: bool,
    controller_addr: SocketAddr,
    recheck: Duration,
    generate_bin: Option<PathBuf>,
    generate_timeout: Duration,
    acme: shoes_admin::acme_terms::AcmeFetch,
    http: HttpClient,
    shoes: Option<PathBuf>,
) -> Ctx {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "<html></html>").unwrap();
    let fake = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-shoes.sh");
    let main_yaml = dir.path().join("main.yaml");
    let panel_yaml = dir.path().join("panel.shoes.yaml");
    std::fs::write(
        &main_yaml,
        format!("- clash_api_address: \"{controller_addr}\"\n  secret: \"{SECRET}\"\n"),
    )
    .unwrap();
    std::fs::write(&panel_yaml, "[]\n").unwrap();
    let config = AdminConfig {
        data_dir: dir.path().into(),
        config_dir: dir.path().into(),
        shoes_bin: generate_bin.unwrap_or_else(|| fake.clone()),
        listen: if tls { "0.0.0.0:8443" } else { "127.0.0.1:0" }
            .parse()
            .unwrap(),
        insecure_http: false,
        tls_cert: None,
        tls_key: None,
        panel_path: "abc123".into(),
        controller_addr,
        controller_secret: SECRET.into(),
        ui_dir: None,
        apply_batch_window_ms: 300,
    };
    let db = Db::open_in_memory().unwrap();
    accounts::create_account(&db, "admin", PW).await.unwrap();
    let real = shoes.is_some();
    let shoes = shoes.unwrap_or(fake);
    let (mode, supervising, timeout) = match real {
        true => (
            "--no-reload",
            SupervisorTiming::production(),
            Duration::from_secs(30),
        ),
        false => (
            "reloadable",
            SupervisorTiming::scaled(Duration::from_millis(50)),
            Duration::from_secs(2),
        ),
    };
    let supervisor = Supervisor::start_with_timing(
        shoes.clone(),
        vec![
            OsString::from(mode),
            main_yaml.into_os_string(),
            panel_yaml.into_os_string(),
        ],
        dir.path().to_path_buf(),
        supervising,
    );
    let pipeline = Pipeline::start(
        PipelineDeps {
            db: db.clone(),
            supervisor: supervisor.clone(),
            shoes_bin: shoes,
            config_dir: dir.path().to_path_buf(),
        },
        PipelineTiming {
            check_timeout: timeout,
            confirm_timeout: timeout,
            batch_window: Duration::from_millis(300),
            ..PipelineTiming::production(Duration::ZERO)
        },
    )
    .await
    .unwrap();
    let state = AppState {
        config: Arc::new(config),
        db: db.clone(),
        supervisor: supervisor.clone(),
        pipeline: pipeline.clone(),
        login_limiter: Arc::new(LoginLimiter::default()),
        token_limiter: Default::default(),
        uncounted: Default::default(),
        certificates: shoes_admin::certificates::Certificates::new(dir.path().to_path_buf()),
        http,
        session_recheck: recheck,
        generate_timeout,
        acme,
        sandbox: Sandbox::new(env!("CARGO_BIN_EXE_shoes-admin").into()),
        instance_id: shoes_admin::http::new_instance_id(),
    };
    Ctx {
        app: router(state.clone(), Assets::Dir(dir.path().to_path_buf())),
        state,
        db,
        supervisor,
        pipeline,
        _dir: dir,
    }
}

pub fn peer(ip: &str) -> ConnectInfo<SocketAddr> {
    ConnectInfo(format!("{ip}:5555").parse().unwrap())
}

pub struct Req {
    pub method: &'static str,
    pub uri: &'static str,
    pub body: Option<String>,
    pub cookie: Option<String>,
    pub origin: Option<&'static str>,
    pub ip: &'static str,
    pub headers: Vec<(&'static str, String)>,
}

pub fn post(uri: &'static str, body: &str) -> Req {
    Req {
        method: "POST",
        uri,
        body: Some(body.to_string()),
        cookie: None,
        origin: None,
        ip: "10.0.0.1",
        headers: Vec::new(),
    }
}

pub fn put(uri: &'static str, body: &str) -> Req {
    Req {
        method: "PUT",
        ..post(uri, body)
    }
}

pub fn get(uri: &'static str) -> Req {
    Req {
        method: "GET",
        uri,
        body: None,
        cookie: None,
        origin: None,
        ip: "10.0.0.1",
        headers: Vec::new(),
    }
}

impl Req {
    pub fn cookie(mut self, token: &str) -> Self {
        self.cookie = Some(format!("shoes_admin_session={token}"));
        self
    }
    pub fn header(mut self, name: &'static str, value: &str) -> Self {
        self.headers.push((name, value.to_string()));
        self
    }
    pub fn ip(mut self, ip: &'static str) -> Self {
        self.ip = ip;
        self
    }
    pub fn origin(mut self, o: &'static str) -> Self {
        self.origin = Some(o);
        self
    }
    pub async fn send(self, app: &Router) -> Response<Body> {
        let mut b = Request::builder()
            .method(self.method)
            .uri(self.uri)
            .header("host", "panel.example:8443");
        if let Some(c) = &self.cookie {
            b = b.header("cookie", c);
        }
        for (n, v) in &self.headers {
            b = b.header(*n, v);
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

pub async fn text(r: Response<Body>) -> String {
    String::from_utf8(to_bytes(r.into_body(), 1 << 20).await.unwrap().to_vec()).unwrap()
}

pub fn good_login() -> String {
    format!(r#"{{"username":"admin","password":"{PW}"}}"#)
}

pub fn token_of(r: &Response<Body>) -> String {
    let c = r.headers()["set-cookie"].to_str().unwrap();
    c.strip_prefix("shoes_admin_session=")
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string()
}

/// Sign in as admin and return the session token.
pub async fn login(c: &Ctx) -> String {
    let r = post(LOGIN, &good_login()).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    token_of(&r)
}
