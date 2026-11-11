//! `GET /api/v1/status`: sidecar version and instance id, shoes supervisor
//! state, capabilities.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use super::{AppState, Reads};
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
    "share-links",
    "api-tokens",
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
    /// Changes on every `serve` start; with `admin_version` it lets an open
    /// tab tell a restart from an upgrade.
    instance_id: String,
    mode: &'static str,
    shoes: ShoesStatus,
    features: &'static [&'static str],
    config: ConfigStatus,
    dirs: Dirs,
}

pub async fn status(_a: Reads, State(state): State<AppState>) -> Response {
    let body = StatusBody {
        admin_version: env!("CARGO_PKG_VERSION"),
        instance_id: state.instance_id.to_string(),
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
