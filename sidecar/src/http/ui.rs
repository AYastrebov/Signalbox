//! Static SPA hosting: embedded build output, or a directory for `ui_dir`/tests.

use std::path::{Component, Path, PathBuf};

use axum::Extension;
use axum::extract::{Path as UrlPath, State};
use axum::http::{HeaderValue, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Redirect, Response};

use super::AppState;
use crate::error::ApiError;

#[derive(rust_embed::RustEmbed)]
#[folder = "../frontend/dist"]
// Relative to Cargo.toml. Do not write `$CARGO_MANIFEST_DIR/...`: without
// rust-embed's `interpolate-folder-path` feature that is taken literally,
// `allow_missing` swallows the miss, and the binary embeds nothing.
// Debug builds read from disk at runtime; `cargo build` must work before the
// frontend has been built.
#[allow_missing = true]
// Vite's build manifest (dist/.vite/manifest.json, for the panel's bundle
// check) is build metadata, not part of the UI.
#[exclude = ".vite/*"]
struct Embedded;

/// Where the SPA files come from.
#[derive(Clone, Debug)]
pub enum Assets {
    Embedded,
    Dir(PathBuf),
}

const BASE_TAG: &str = r#"<base href="/">"#;

impl Assets {
    /// Whether the UI root has an `index.html` (false for a build that embedded nothing).
    pub fn has_index(&self) -> bool {
        self.read("index.html").is_some()
    }

    /// `rel` is a slash-separated path relative to the UI root. Anything that
    /// is not a plain descending path (`..`, absolute, backslashes) is refused.
    fn read(&self, rel: &str) -> Option<Vec<u8>> {
        if rel.is_empty() || rel.contains(['\\', '\0']) {
            return None;
        }
        if !Path::new(rel)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
        {
            return None;
        }
        match self {
            Assets::Embedded => Embedded::get(rel).map(|f| f.data.into_owned()),
            Assets::Dir(dir) => std::fs::read(dir.join(rel)).ok(),
        }
    }
}

pub fn redirect_to_slash(panel_path: &str) -> Redirect {
    Redirect::permanent(&format!("/{panel_path}/"))
}

pub async fn config_json() -> Response {
    (
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        r#"{"mode":"hub"}"#,
    )
        .into_response()
}

pub async fn asset(
    Extension(assets): Extension<Assets>,
    UrlPath(rel): UrlPath<String>,
) -> Result<Response, ApiError> {
    let rel = format!("assets/{rel}");
    let body = assets.read(&rel).ok_or(ApiError::NotFound)?;
    let mime = mime_guess::from_path(&rel).first_or_octet_stream();
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_str(mime.as_ref()).expect("mime is ascii"),
            ),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("public, max-age=31536000, immutable"),
            ),
        ],
        body,
    )
        .into_response())
}

/// Fallback inside the panel path. Unknown `api/` paths get a JSON 404 for
/// any method. Otherwise GET/HEAD only: index.html for app routes
/// (no extension), root-level UI files, 404 for anything else file-like and
/// for `assets/`.
pub async fn spa(
    State(state): State<AppState>,
    Extension(assets): Extension<Assets>,
    method: Method,
    uri: Uri,
) -> Result<Response, ApiError> {
    let rest = uri.path().trim_start_matches('/');
    let rest = rest
        .strip_prefix(state.config.panel_path.as_str())
        .unwrap_or(rest)
        .trim_start_matches('/');
    // Unknown API routes (any method) get shoes-style JSON, never the app.
    if rest == "api" || rest.starts_with("api/") {
        return Err(ApiError::ApiNotFound);
    }
    if method != Method::GET && method != Method::HEAD {
        return Err(ApiError::NotFound);
    }
    let last = rest.rsplit('/').next().unwrap_or("");
    if rest == "assets" || rest.starts_with("assets/") {
        return Err(ApiError::NotFound);
    }
    if last.contains('.') {
        // Only root-level files (favicon.svg, robots.txt) come from the UI root.
        if rest.contains('/') {
            return Err(ApiError::NotFound);
        }
        let body = assets.read(rest).ok_or(ApiError::NotFound)?;
        let mime = mime_guess::from_path(rest).first_or_octet_stream();
        return Ok((
            [
                (
                    header::CONTENT_TYPE,
                    HeaderValue::from_str(mime.as_ref()).expect("mime is ascii"),
                ),
                (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
            ],
            body,
        )
            .into_response());
    }
    let raw = assets.read("index.html").ok_or(ApiError::NotFound)?;
    let html = String::from_utf8_lossy(&raw).replacen(
        BASE_TAG,
        &format!(r#"<base href="/{}/">"#, state.config.panel_path),
        1,
    );
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        html,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn has_index_reflects_dir_contents() {
        let dir = tempfile::tempdir().unwrap();
        let assets = Assets::Dir(dir.path().to_path_buf());
        assert!(!assets.has_index());
        std::fs::write(dir.path().join("index.html"), "<!doctype html>").unwrap();
        assert!(assets.has_index());
    }

    #[test]
    fn embedded_ui_leaves_out_the_vite_manifest() {
        assert!(Embedded::get(".vite/manifest.json").is_none());
        assert!(Embedded::iter().all(|f| !f.starts_with(".vite/")));
    }
}
