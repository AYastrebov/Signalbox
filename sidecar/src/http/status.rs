//! `GET /api/v1/status`: sidecar version, shoes supervisor state, capabilities.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use super::{AppState, Session};
use crate::panel_config::ConfigStatus;
use crate::supervisor::ShoesStatus;

/// Capabilities the panel gates on.
const FEATURES: &[&str] = &[
    "controller-proxy",
    "config-apply",
    "forms-listeners",
    "forms-adopt",
    "forms-server-all",
    "forms-exits",
    "forms-routing",
    "forms-certificates",
    "forms-global",
];

/// The hub's directories, for the forms' defaults (an ACME `state_dir`,
/// the selection cache) and for showing where a relative path resolves.
#[derive(Serialize)]
struct Dirs {
    config: String,
    data: String,
}

#[derive(Serialize)]
struct StatusBody {
    admin_version: &'static str,
    mode: &'static str,
    shoes: ShoesStatus,
    features: &'static [&'static str],
    config: ConfigStatus,
    dirs: Dirs,
}

pub async fn status(_session: Session, State(state): State<AppState>) -> Response {
    let body = StatusBody {
        admin_version: env!("CARGO_PKG_VERSION"),
        mode: "hub",
        shoes: state.supervisor.status(),
        features: FEATURES,
        config: state.pipeline.status(),
        dirs: Dirs {
            config: state.config.config_dir.display().to_string(),
            data: state.config.data_dir.display().to_string(),
        },
    };
    let mut res = Json(body).into_response();
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}
