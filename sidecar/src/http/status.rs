//! `GET /api/v1/status`: sidecar version, shoes supervisor state, capabilities.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use super::{AppState, Session};
use crate::supervisor::ShoesStatus;

/// Capabilities the panel gates on. M1 ships only the controller proxy.
const FEATURES: &[&str] = &["controller-proxy"];

#[derive(Serialize)]
struct StatusBody {
    admin_version: &'static str,
    mode: &'static str,
    shoes: ShoesStatus,
    features: &'static [&'static str],
}

pub async fn status(_session: Session, State(state): State<AppState>) -> Response {
    let body = StatusBody {
        admin_version: env!("CARGO_PKG_VERSION"),
        mode: "hub",
        shoes: state.supervisor.status(),
        features: FEATURES,
    };
    let mut res = Json(body).into_response();
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}
