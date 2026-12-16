//! API tokens over HTTP (spec 30): managing them from a session, what each
//! scope reaches, audit names, revoking, the failed-token throttle.
mod common;

use axum::http::StatusCode;
use common::{Ctx, ctx, get, login, post, text};
use serde_json::{Value, json};

const TOKENS: &str = "/abc123/api/v1/tokens";
const ENTRIES: &str = "/abc123/api/v1/entries";
const STATUS: &str = "/abc123/api/v1/status";

async fn json_of(r: axum::http::Response<axum::body::Body>) -> Value {
    serde_json::from_str(&text(r).await).unwrap()
}

fn bearer(t: &str) -> String {
    format!("Bearer {t}")
}

fn leak(s: String) -> &'static str {
    Box::leak(s.into_boxed_str())
}

/// Makes a token from a session; the plaintext and its row.
async fn make(c: &Ctx, session: &str, name: &str, scope: &str) -> (String, Value) {
    let body = json!({ "name": name, "scope": scope }).to_string();
    let r = post(TOKENS, &body).cookie(session).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::CREATED);
    assert_eq!(r.headers()["cache-control"], "no-store");
    let v = json_of(r).await;
    (v["token"].as_str().unwrap().to_owned(), v["row"].clone())
}

async fn audit(c: &Ctx) -> Vec<(String, String, String)> {
    c.db.call(|c| {
        let mut st = c.prepare("SELECT actor, action, detail FROM audit_log ORDER BY id")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.collect()
    })
    .await
    .unwrap()
}

fn server(name: &str, port: u16) -> Value {
    json!({ "name": name, "address": format!("127.0.0.1:{port}"), "protocol": { "type": "socks" } })
}

#[tokio::test]
async fn a_token_is_shown_once_and_listed_without_it() {
    let c = ctx(false).await;
    let s = login(&c).await;
    let (token, row) = make(&c, &s, "ci", "read").await;
    assert!(token.starts_with("shp_"));
    assert_eq!(row["scope"], "read");

    let r = get(STATUS)
        .header("authorization", &bearer(&token))
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);

    let listed = text(get(TOKENS).cookie(&s).send(&c.app).await).await;
    assert!(!listed.contains(&token[4..]), "{listed}");
    let v: Value = serde_json::from_str(&listed).unwrap();
    assert_eq!(v["tokens"][0]["name"], "ci");
    assert!(v["tokens"][0]["last_used_at"].is_i64(), "{v}");

    let rows = audit(&c).await;
    let made = rows.iter().find(|r| r.1 == "token_created").unwrap();
    assert_eq!(made.0, "admin");
    assert!(made.2.contains("ci") && !made.2.contains(&token[4..]));
}

#[tokio::test]
async fn tokens_are_managed_from_a_session_only() {
    let c = ctx(false).await;
    let s = login(&c).await;
    let (token, _) = make(&c, &s, "root", "admin").await;
    let auth = bearer(&token);
    let r = get(TOKENS)
        .header("authorization", &auth)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    let body = json!({ "name": "more", "scope": "admin" }).to_string();
    let r = post(TOKENS, &body)
        .header("authorization", &auth)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    let pw = json!({ "current": "x", "new": "y".repeat(12) }).to_string();
    let r = post("/abc123/api/v1/auth/password", &pw)
        .header("authorization", &auth)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn bad_names_and_repeats_are_refused() {
    let c = ctx(false).await;
    let s = login(&c).await;
    make(&c, &s, "ci", "read").await;
    let dup = json!({ "name": "ci", "scope": "admin" }).to_string();
    assert_eq!(
        post(TOKENS, &dup).cookie(&s).send(&c.app).await.status(),
        StatusCode::CONFLICT
    );
    let empty = json!({ "name": " ", "scope": "read" }).to_string();
    assert_eq!(
        post(TOKENS, &empty).cookie(&s).send(&c.app).await.status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let scope = json!({ "name": "x", "scope": "root" }).to_string();
    assert_eq!(
        post(TOKENS, &scope).cookie(&s).send(&c.app).await.status(),
        StatusCode::BAD_REQUEST
    );
}

/// A read token reads entries, config and revisions with every secret
/// masked; a session and an admin token see them as written. It can't
/// check, share, generate or write.
#[tokio::test]
async fn a_read_token_reads_with_secrets_masked() {
    let c = ctx(false).await;
    let s = login(&c).await;
    let entry = json!({
        "name": "t",
        "address": "127.0.0.1:1090",
        "protocol": { "type": "socks", "username": "u", "password": "hunter2-very-secret" },
    });
    let body = json!({ "entry": entry }).to_string();
    let r = post(ENTRIES, &body)
        .cookie(&s)
        .header("if-match", "\"0\"")
        .send(&c.app)
        .await;
    let rev = json_of(r).await["revision"]["id"].as_i64().unwrap();
    let (read, _) = make(&c, &s, "ci", "read").await;
    let (admin, _) = make(&c, &s, "root", "admin").await;
    let rev_uri = leak(format!("/abc123/api/v1/config/revisions/{rev}"));
    // A hand edit, for `config/drift`.
    let panel = c._dir.path().join("panel.shoes.yaml");
    let on_disk = std::fs::read_to_string(&panel).unwrap();
    std::fs::write(&panel, format!("{on_disk}# edited\n")).unwrap();
    for uri in [
        ENTRIES,
        "/abc123/api/v1/config",
        "/abc123/api/v1/config/drift",
        "/abc123/api/v1/config/revisions",
        rev_uri,
    ] {
        let r = get(uri)
            .header("authorization", &bearer(&read))
            .send(&c.app)
            .await;
        assert_eq!(r.status(), StatusCode::OK, "{uri}");
        let body = text(r).await;
        assert!(!body.contains("hunter2-very-secret"), "{uri}: {body}");
        if uri != "/abc123/api/v1/config/revisions" {
            assert!(body.contains("••••••"), "{uri}: {body}");
            assert!(body.contains("127.0.0.1:1090"), "{uri}: {body}");
        }
        for auth in [None, Some(&admin)] {
            let mut req = get(uri);
            req = match auth {
                Some(t) => req.header("authorization", &bearer(t)),
                None => req.cookie(&s),
            };
            let body = text(req.send(&c.app).await).await;
            if uri != "/abc123/api/v1/config/revisions" {
                assert!(body.contains("hunter2-very-secret"), "{uri} {auth:?}");
            }
        }
    }
}

#[tokio::test]
async fn a_read_token_reads_and_nothing_more() {
    let c = ctx(false).await;
    let s = login(&c).await;
    let (token, _) = make(&c, &s, "ci", "read").await;
    let auth = bearer(&token);
    for (uri, want) in [
        (STATUS, StatusCode::OK),
        ("/abc123/api/v1/config/schema", StatusCode::OK),
        (ENTRIES, StatusCode::OK),
        ("/abc123/api/v1/config", StatusCode::OK),
        ("/abc123/api/v1/config/revisions", StatusCode::OK),
    ] {
        let r = get(uri).header("authorization", &auth).send(&c.app).await;
        assert_eq!(r.status(), want, "{uri}");
    }
    let add = json!({ "entry": server("a", 1080) }).to_string();
    for (uri, body) in [
        (ENTRIES, add.as_str()),
        ("/abc123/api/v1/entries/check", add.as_str()),
        ("/abc123/api/v1/entries/1/share", r#"{"host":"a.example"}"#),
        ("/abc123/api/v1/generate/uuid", "{}"),
        ("/abc123/api/v1/config/reload", "{}"),
        ("/abc123/api/v1/config/check", r#"{"custom_yaml":""}"#),
    ] {
        let r = post(uri, body)
            .header("authorization", &auth)
            .header("if-match", "\"0\"")
            .send(&c.app)
            .await;
        assert_eq!(r.status(), StatusCode::FORBIDDEN, "{uri}");
        assert!(text(r).await.contains("read-only"));
    }
}

#[tokio::test]
async fn an_admin_token_writes_and_is_named_in_the_audit_and_revision() {
    let c = ctx(false).await;
    let s = login(&c).await;
    let (token, _) = make(&c, &s, "deploy bot", "admin").await;
    let body = json!({ "entry": server("a", 1080) }).to_string();
    let r = post(ENTRIES, &body)
        .header("authorization", &bearer(&token))
        .header("if-match", "\"0\"")
        .send(&c.app)
        .await;
    let status = r.status();
    let v = json_of(r).await;
    assert_eq!(status, StatusCode::OK, "{v}");
    assert_eq!(v["revision"]["actor"], "token:deploy bot");
    let rows = audit(&c).await;
    assert!(
        rows.iter()
            .any(|r| r.0 == "token:deploy bot" && r.1 == "entry_added"),
        "{rows:?}"
    );
}

#[tokio::test]
async fn a_revoked_token_is_refused_next_time() {
    let c = ctx(false).await;
    let s = login(&c).await;
    let (token, row) = make(&c, &s, "ci", "read").await;
    let uri = leak(format!("{TOKENS}/{}", row["id"]));
    let mut del = get(uri).cookie(&s);
    del.method = "DELETE";
    assert_eq!(del.send(&c.app).await.status(), StatusCode::NO_CONTENT);
    let r = get(STATUS)
        .header("authorization", &bearer(&token))
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(r.headers()["www-authenticate"], "Bearer");
    assert!(audit(&c).await.iter().any(|r| r.1 == "token_revoked"));
    let mut again = get(uri).cookie(&s);
    again.method = "DELETE";
    assert_eq!(again.send(&c.app).await.status(), StatusCode::NOT_FOUND);
}

/// A token request never falls back to the cookie.
#[tokio::test]
async fn a_bad_token_with_a_good_cookie_is_refused() {
    let c = ctx(false).await;
    let s = login(&c).await;
    for value in ["Bearer shp_nope", "Basic YTpi", "Bearer"] {
        let r = get(STATUS)
            .cookie(&s)
            .header("authorization", value)
            .send(&c.app)
            .await;
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED, "{value}");
    }
}

#[tokio::test]
async fn failed_tokens_are_throttled_except_from_loopback() {
    let c = ctx(false).await;
    for _ in 0..20 {
        let r = get(STATUS)
            .ip("203.0.113.5")
            .header("authorization", "Bearer shp_nope")
            .send(&c.app)
            .await;
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    }
    let r = get(STATUS)
        .ip("203.0.113.5")
        .header("authorization", "Bearer shp_nope")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(r.headers().contains_key("retry-after"));
    for _ in 0..25 {
        let r = get(STATUS)
            .ip("127.0.0.1")
            .header("authorization", "Bearer shp_nope")
            .send(&c.app)
            .await;
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    }
}

#[tokio::test]
async fn a_scope_this_build_does_not_know_is_refused() {
    let c = ctx(false).await;
    let s = login(&c).await;
    let (token, row) = make(&c, &s, "future", "admin").await;
    let id = row["id"].as_i64().unwrap();
    c.db.call(move |c| {
        c.execute(
            "UPDATE api_tokens SET scope_version = 9 WHERE id = ?1",
            [id],
        )
    })
    .await
    .unwrap();
    let r = get(STATUS)
        .header("authorization", &bearer(&token))
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert!(text(r).await.contains("newer"));
}
