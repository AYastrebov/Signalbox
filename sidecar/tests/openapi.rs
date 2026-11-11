//! The served API document (spec 30).
mod common;

use axum::http::StatusCode;
use common::{ctx, get, login, text};
use serde_json::Value;

const DOC: &str = "/abc123/api/v1/openapi.json";

#[tokio::test]
async fn the_document_names_this_hubs_panel_path() {
    let c = ctx(false).await;
    assert_eq!(
        get(DOC).send(&c.app).await.status(),
        StatusCode::UNAUTHORIZED
    );
    let s = login(&c).await;
    let r = get(DOC).cookie(&s).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-store");
    let doc: Value = serde_json::from_str(&text(r).await).unwrap();
    assert_eq!(doc["servers"][0]["url"], "/abc123");
    assert!(doc["paths"]["/api/v1/entries"]["get"].is_object());
    assert!(
        doc["paths"]
            .get("/api/v1/hosts/local/controller/")
            .is_none()
    );
    assert_eq!(
        doc["components"]["securitySchemes"]["token"]["scheme"],
        "bearer"
    );
    // The committed copy differs only in its server.
    let committed: Value =
        serde_json::from_str(include_str!("../../schema/hub-openapi.json")).unwrap();
    assert_eq!(doc["paths"], committed["paths"]);
    assert_eq!(doc["components"], committed["components"]);
}
