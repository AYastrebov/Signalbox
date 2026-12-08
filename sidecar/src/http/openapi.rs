//! The hub's API as an OpenAPI document (spec 30), generated from the
//! handlers: every `/api/v1` route is registered through utoipa-axum's
//! `routes!`, so a route can't be served without being described. The
//! controller proxy is the one exception: it forwards shoes' own API.
//!
//! `GET /api/v1/openapi.json` serves it with the server set to this hub's
//! panel path. `schema/hub-openapi.json` holds it with a `{panel_path}`
//! variable instead; a test fails while that file is stale
//! (`UPDATE_HUB_OPENAPI=1 cargo test --lib openapi`), and the panel's
//! `src/types/hub.generated.ts` is generated from it.

use axum::Json;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use utoipa::ToSchema;
use utoipa::openapi::security::{ApiKey, ApiKeyValue, HttpAuthScheme, HttpBuilder, SecurityScheme};
use utoipa::openapi::server::{ServerBuilder, ServerVariableBuilder};
use utoipa::openapi::{InfoBuilder, OpenApi, Tag};

use super::AppState;
use super::Reads;
use super::apply_response::no_store;
use crate::panel_config::Problem;

/// `{message}`: every refusal.
#[derive(Serialize, ToSchema)]
pub struct ErrorBody {
    pub message: String,
}

/// 412: the edit was based on a revision that isn't live any more.
#[derive(Serialize, ToSchema)]
pub struct StaleBody {
    pub message: String,
    /// The live revision now; `null` without one.
    #[schema(required = true)]
    pub live: Option<i64>,
}

/// 422: the desired state doesn't parse or check.
#[derive(Serialize, ToSchema)]
pub struct InvalidBody {
    pub message: String,
    pub problems: Vec<Problem>,
}

const TAGS: &[(&str, &str)] = &[
    ("auth", "Sign-in for the panel (cookie). Not for tokens."),
    ("status", "The hub and shoes."),
    ("config", "The YAML editor's text, revisions, reloads."),
    (
        "entries",
        "Form-managed entries: listeners, exits, routing, certificates, global settings.",
    ),
    (
        "users",
        "The people who use the proxy, and the listeners shared with them.",
    ),
    (
        "generate",
        "Keys, IDs and passwords from shoes' generators.",
    ),
    ("tokens", "API tokens. A signed-in session only."),
];

/// The document's frame around the routes' paths: info, servers, tags and
/// the two ways to call (the panel's cookie, or an API token).
pub(super) fn finish_doc(mut doc: OpenApi, panel_path: Option<&str>) -> OpenApi {
    doc.info = InfoBuilder::new()
        .title("shoes-admin")
        .version(env!("CARGO_PKG_VERSION"))
        .description(Some(
            "The hub's API. Every route needs the panel's session cookie or an API token \
             (`Authorization: Bearer shp_…`). A read token reads, with secrets masked; an \
             admin token does what a session does, except managing tokens and the password. \
             Writes take `If-Match: \"<live revision>\"` (`\"0\"` for none).",
        ))
        .build();
    let server = match panel_path {
        Some(p) => ServerBuilder::new().url(format!("/{p}")).build(),
        None => ServerBuilder::new()
            .url("/{panel_path}")
            .parameter(
                "panel_path",
                ServerVariableBuilder::new()
                    .default_value("panel")
                    .description(Some("The hub's random panel path")),
            )
            .build(),
    };
    doc.servers = Some(vec![server]);
    doc.tags = Some(
        TAGS.iter()
            .map(|(name, about)| {
                let mut t = Tag::new(*name);
                t.description = Some((*about).into());
                t
            })
            .collect(),
    );
    let components = doc.components.get_or_insert_with(Default::default);
    components.add_security_scheme(
        "token",
        SecurityScheme::Http(
            HttpBuilder::new()
                .scheme(HttpAuthScheme::Bearer)
                .bearer_format("shp_ token")
                .description(Some("An API token from Settings: scope read or admin"))
                .build(),
        ),
    );
    components.add_security_scheme(
        "session",
        SecurityScheme::ApiKey(ApiKey::Cookie(ApiKeyValue::new("shoes_admin_session"))),
    );
    doc
}

/// The document, for this hub.
#[utoipa::path(
    get,
    path = "/openapi.json",
    tag = "status",
    responses((status = 200, description = "This document", content_type = "application/json")),
    security(("session" = []), ("token" = ["read"]))
)]
pub(super) async fn serve(_a: Reads, State(state): State<AppState>) -> Response {
    let doc = finish_doc(super::api_doc(), Some(&state.config.panel_path));
    no_store(Json(doc).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `schema/hub-openapi.json` is the document as the routes describe it.
    #[test]
    fn the_committed_document_is_current() {
        let doc = finish_doc(super::super::api_doc(), None);
        let text = format!("{}\n", serde_json::to_string_pretty(&doc).unwrap());
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../schema/hub-openapi.json");
        let current = std::fs::read_to_string(path).unwrap_or_default();
        if current != text {
            if std::env::var_os("UPDATE_HUB_OPENAPI").is_some() {
                std::fs::write(path, &text).unwrap();
            } else {
                panic!(
                    "schema/hub-openapi.json is stale: run \
                     `UPDATE_HUB_OPENAPI=1 cargo test --lib openapi` in sidecar/"
                );
            }
        }
    }

    /// utoipa names a schema after its type and keeps one per name, so two
    /// types with one name would document one route with the other's body.
    #[test]
    fn schema_names_are_unique() {
        fn rust_files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    rust_files(&p, out);
                } else if p.extension().is_some_and(|x| x == "rs") {
                    out.push(p);
                }
            }
        }
        let mut files = Vec::new();
        rust_files(
            std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/src")),
            &mut files,
        );
        let mut seen = std::collections::HashMap::new();
        for f in files {
            let text = std::fs::read_to_string(&f).unwrap();
            let mut pending = false;
            let mut alias: Option<String> = None;
            for line in text.lines().map(str::trim) {
                if line.starts_with("#[derive(") && line.contains("ToSchema") {
                    pending = true;
                    alias = None;
                } else if pending && line.starts_with("#[schema(as = ") {
                    alias = line
                        .trim_start_matches("#[schema(as = ")
                        .split(')')
                        .next()
                        .map(str::to_owned);
                } else if pending {
                    let decl = line
                        .trim_start_matches("pub(super) ")
                        .trim_start_matches("pub ");
                    let name = decl
                        .strip_prefix("struct ")
                        .or_else(|| decl.strip_prefix("enum "))
                        .map(|r| {
                            r.split(|c: char| !c.is_alphanumeric() && c != '_')
                                .next()
                                .unwrap()
                                .to_owned()
                        });
                    if let Some(name) = name {
                        let name = alias.take().unwrap_or(name);
                        if let Some(other) = seen.insert(name.clone(), f.clone()) {
                            panic!("schema {name} in {} and {}", other.display(), f.display());
                        }
                        pending = false;
                    }
                }
            }
        }
        assert!(seen.len() > 40, "{}", seen.len());
    }

    /// Every operation names who may call it, and a tag.
    #[test]
    fn every_operation_has_security_and_a_tag() {
        let doc = super::super::api_doc();
        let json = serde_json::to_value(&doc).unwrap();
        let paths = json["paths"].as_object().unwrap();
        assert!(paths.len() > 20, "{}", paths.len());
        for (path, item) in paths {
            for (method, op) in item.as_object().unwrap() {
                let public = path == "/api/v1/auth/login"
                    || path == "/api/v1/auth/logout"
                    || path == "/api/v1/auth/session";
                assert!(
                    public || op["security"].as_array().is_some_and(|s| !s.is_empty()),
                    "{method} {path} names no security"
                );
                assert!(
                    op["tags"].as_array().is_some_and(|t| !t.is_empty()),
                    "{method} {path}"
                );
            }
        }
    }
}
