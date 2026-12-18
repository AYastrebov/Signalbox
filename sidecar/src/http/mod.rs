//! HTTP server: everything lives under `/<panel_path>/`, all else is 404.

mod actor;
mod apply_response;
mod auth;
mod certificates;
mod clients;
mod config;
mod entries;
mod forwarded;
mod generate;
mod logs;
mod mcp;
mod openapi;
mod proxy;
mod settings;
mod status;
mod tokens;
mod ui;
mod users;

use std::net::SocketAddr;
use std::os::unix::fs::{FileTypeExt, PermissionsExt};
use std::os::unix::net::UnixListener;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use axum::Extension;
use axum::Router;
use axum::extract::Request;
use axum::http::{HeaderName, HeaderValue, header};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{any, get};

use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use crate::config::AdminConfig;
use crate::db::Db;
use crate::error::ApiError;
use crate::listen::Listen;
use crate::panel_config::pipeline::Pipeline;
use crate::supervisor::Supervisor;
use crate::usage::Uncounted;

pub use actor::{Actor, Need, Reads, ReadsSecrets, TokenLimiter, Writes};
pub use auth::{LoginLimiter, Session};
pub use proxy::{Controller, HttpClient, controller_client, controller_client_with};
pub use ui::Assets;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<AdminConfig>,
    pub db: Db,
    pub supervisor: Supervisor,
    pub pipeline: Pipeline,
    pub login_limiter: Arc<LoginLimiter>,
    /// Failed API tokens per IP (spec 30), apart from sign-ins.
    pub token_limiter: Arc<TokenLimiter>,
    pub http: HttpClient,
    pub uncounted: Uncounted,
    /// What shoes' certificates looked like last (spec 36).
    pub certificates: crate::certificates::Certificates,
    /// How often an open stream (WebSocket relay, streamed REST body)
    /// re-checks its session; it ends once the session is gone.
    pub session_recheck: Duration,
    /// The cap on one run of a shoes generator.
    pub generate_timeout: Duration,
    /// Fetches ACME directories for `generate/acme-terms`.
    pub acme: crate::acme_terms::AcmeFetch,
    /// Runs the code agents send to the MCP server.
    pub sandbox: crate::sandbox::Sandbox,
    /// A random id for this `serve` process, reported by `/status` so an open
    /// tab can tell a restart from an upgrade (with `admin_version`). Not secret.
    pub instance_id: Arc<str>,
}

impl AppState {
    /// The controller, as the hub itself talks to it.
    pub fn controller(&self) -> Controller {
        Controller {
            http: self.http.clone(),
            addr: self.config.controller_addr,
            secret: self.config.controller_secret.clone(),
        }
    }

    /// What the service layer needs, borrowed for one call.
    pub fn hub(&self) -> crate::service::Hub<'_> {
        crate::service::Hub {
            db: &self.db,
            pipeline: &self.pipeline,
            controller_secret: &self.config.controller_secret,
        }
    }
}

/// A fresh [`AppState::instance_id`]: 16 hex characters from the OS RNG.
pub fn new_instance_id() -> Arc<str> {
    hex::encode(crate::accounts::random_bytes(8)).into()
}

/// Default for [`AppState::session_recheck`].
pub const SESSION_RECHECK: Duration = Duration::from_secs(15);

/// Everything is same-origin: the panel bundles its fonts, so no third party
/// (Google Fonts included) is allowed to load anything.
const CSP: &str = "default-src 'self'; connect-src 'self'; img-src 'self' data:; \
style-src 'self' 'unsafe-inline'; font-src 'self'";

async fn security_headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(CSP),
    );
    res
}

async fn not_found() -> ApiError {
    ApiError::NotFound
}

/// The hub's own API, every route described (`openapi.rs`), under `/api/v1`.
fn api_router() -> OpenApiRouter<AppState> {
    let api = auth::routes()
        .routes(routes!(status::status))
        .routes(routes!(openapi::serve))
        .merge(config::routes())
        .merge(entries::routes())
        .merge(clients::routes())
        .merge(certificates::routes())
        .merge(logs::routes())
        .merge(users::routes())
        .merge(generate::routes())
        .merge(tokens::routes())
        .merge(settings::routes());
    OpenApiRouter::new().nest("/api/v1", api)
}

/// The API's document, as the routes describe it.
pub(crate) fn api_doc() -> utoipa::openapi::OpenApi {
    api_router().into_openapi()
}

/// Routes under `/<panel_path>`.
fn panel_router() -> Router<AppState> {
    let (api, _doc) = api_router().split_for_parts();
    api
        // The controller's root (`GET /`, its hello) and everything under it:
        // shoes' own API, forwarded, so not in the hub's document.
        .route("/api/v1/hosts/local/controller/", any(proxy::controller))
        .route(
            "/api/v1/hosts/local/controller/{*path}",
            any(proxy::controller),
        )
        .route("/config.json", get(ui::config_json))
        .route("/assets/{*path}", get(ui::asset))
        .fallback(ui::spa)
}

pub fn router(state: AppState, assets: Assets) -> Router {
    let p = state.config.panel_path.clone();
    let redirect_to = p.clone();
    Router::new()
        .route(
            &format!("/{p}"),
            get(move || async move { ui::redirect_to_slash(&redirect_to) }),
        )
        // axum's nest does not match the bare trailing-slash root.
        .route(&format!("/{p}/"), any(ui::spa))
        .nest(&format!("/{p}"), panel_router().merge(mcp::routes(&state)))
        .fallback(not_found)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth::same_origin_guard,
        ))
        .layer(Extension(assets))
        .layer(middleware::from_fn(security_headers))
        .with_state(state)
}

/// Take over SIGTERM and SIGINT now and return a future that resolves on
/// the first of them. Call it before starting shoes: a signal that arrives
/// while the hub is still starting is then kept for [`serve`] instead of
/// killing the hub with shoes left running.
pub fn shutdown_signals() -> anyhow::Result<impl Future<Output = ()> + Send + 'static> {
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate()).context("installing the SIGTERM handler")?;
    let mut int = signal(SignalKind::interrupt()).context("installing the SIGINT handler")?;
    Ok(async move {
        tokio::select! {
            _ = term.recv() => {}
            _ = int.recv() => {}
        }
    })
}

/// How long open connections get once the hub is told to stop.
const DRAIN: Duration = Duration::from_secs(10);

/// A handle that stops its server once `shutdown` resolves.
fn stopped_by<A: axum_server::Address>(
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> axum_server::Handle<A>
where
    axum_server::Handle<A>: Clone + Send + 'static,
{
    let handle = axum_server::Handle::new();
    let h = handle.clone();
    tokio::spawn(async move {
        shutdown.await;
        h.graceful_shutdown(Some(DRAIN));
    });
    handle
}

/// Takes the socket at `path`, in place of one a killed hub left there. Any
/// local program may open it, so its folder decides who can.
fn bind_socket(path: &Path) -> anyhow::Result<UnixListener> {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_socket() => std::fs::remove_file(path)?,
        Ok(_) => anyhow::bail!("a file that isn't a socket is in the way"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let listener = UnixListener::bind(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o666))?;
    Ok(listener)
}

/// Serve until `shutdown` resolves (see [`shutdown_signals`]), then stop
/// accepting and drain.
pub async fn serve(
    state: AppState,
    assets: Assets,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> anyhow::Result<()> {
    let config = state.config.clone();
    let app = router(state, assets);
    tokio::task::spawn_blocking(crate::accounts::warm_dummy_hash);
    let serving = || format!("serving on {}", config.listen);

    let addr = match &config.listen {
        Listen::Tcp(addr) => *addr,
        Listen::Unix(path) => {
            let app = app.layer(middleware::from_fn(forwarded::believe_the_proxy));
            let listener = bind_socket(path).with_context(serving)?;
            let result = axum_server::from_unix(listener)
                .with_context(serving)?
                .handle(stopped_by(shutdown))
                .serve(app.into_make_service())
                .await;
            let _ = std::fs::remove_file(path);
            return result.with_context(serving);
        }
    };
    let app = app.into_make_service_with_connect_info::<SocketAddr>();
    let handle = stopped_by(shutdown);
    if config.uses_tls() {
        let missing = |what| format!("{what} is not set, and {} needs HTTPS", config.listen);
        let cert = config
            .tls_cert
            .clone()
            .with_context(|| missing("tls_cert"))?;
        let key = config.tls_key.clone().with_context(|| missing("tls_key"))?;
        let tls = axum_server::tls_rustls::RustlsConfig::from_pem_file(&cert, &key)
            .await
            .with_context(|| {
                format!(
                    "loading TLS cert {} and key {}",
                    cert.display(),
                    key.display()
                )
            })?;
        axum_server::bind_rustls(addr, tls)
            .handle(handle)
            .serve(app)
            .await
    } else {
        axum_server::bind(addr).handle(handle).serve(app).await
    }
    .with_context(serving)
}
