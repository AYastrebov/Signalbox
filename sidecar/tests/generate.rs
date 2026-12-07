//! `POST /api/v1/generate/{kind}`.

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use common::*;
use serde_json::Value;

const G: &str = "/abc123/api/v1/generate";

async fn json(r: axum::http::Response<axum::body::Body>) -> Value {
    serde_json::from_str(&text(r).await).unwrap()
}

#[tokio::test]
async fn generate_needs_session() {
    let c = ctx(false).await;
    let r = post("/abc123/api/v1/generate/uuid", "{}")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn generate_is_behind_the_same_origin_guard() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = post("/abc123/api/v1/generate/uuid", "{}")
        .cookie(&t)
        .origin("https://evil.example")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn every_kind_answers_with_its_fields_and_no_store() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let cases: [(&str, &str, &[&str]); 7] = [
        ("reality-keypair", "{}", &["private_key", "public_key"]),
        (
            "reality-mldsa65-keypair",
            "{}",
            &["private_key", "public_key"],
        ),
        (
            "ss2022-password",
            r#"{"cipher":"2022-blake3-aes-256-gcm"}"#,
            &["password"],
        ),
        ("uuid", "", &["uuid"]),
        (
            "vless-encryption",
            r#"{"auth":["mlkem768"],"mode":"native","rtt":"0rtt","lifetime":"600s"}"#,
            &["decryption", "encryption"],
        ),
        ("wireguard-keypair", "{}", &["private_key", "public_key"]),
        ("short-id", "{}", &["short_id"]),
    ];
    for (kind, body, fields) in cases {
        let uri: &'static str = Box::leak(format!("{G}/{kind}").into_boxed_str());
        let r = post(uri, body).cookie(&t).send(&c.app).await;
        assert_eq!(r.status(), StatusCode::OK, "{kind}");
        assert_eq!(r.headers()["cache-control"], "no-store", "{kind}");
        let v = json(r).await;
        for f in fields {
            assert!(v[f].is_string(), "{kind}: {v}");
        }
    }
}

#[tokio::test]
async fn amnezia_params_are_a_block_of_the_asked_version() {
    let c = ctx(false).await;
    let t = login(&c).await;
    for (body, v3) in [
        ("", false),
        (r#"{"version":"2.0"}"#, false),
        (r#"{"version":"3.1"}"#, true),
    ] {
        let r = post("/abc123/api/v1/generate/amnezia-params", body)
            .cookie(&t)
            .send(&c.app)
            .await;
        assert_eq!(r.status(), StatusCode::OK, "{body}");
        assert_eq!(r.headers()["cache-control"], "no-store");
        let v = json(r).await;
        assert!(v["amnezia"]["jc"].is_u64(), "{v}");
        assert_eq!(v["amnezia"]["header_protection_key"].is_string(), v3, "{v}");
    }
}

#[tokio::test]
async fn bad_arguments_are_422_and_unknown_kinds_404() {
    let c = ctx(false).await;
    let t = login(&c).await;
    for (kind, body) in [
        ("ss2022-password", r#"{"cipher":"rc4"}"#),
        ("ss2022-password", "{}"),
        ("vless-encryption", r#"{"mode":"nope"}"#),
        ("amnezia-params", r#"{"version":"1.5"}"#),
    ] {
        let uri: &'static str = Box::leak(format!("{G}/{kind}").into_boxed_str());
        let r = post(uri, body).cookie(&t).send(&c.app).await;
        assert_eq!(
            r.status(),
            StatusCode::UNPROCESSABLE_ENTITY,
            "{kind} {body}"
        );
        assert!(json(r).await["message"].is_string());
    }
    let r = post("/abc123/api/v1/generate/nope", "{}")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    let r = post("/abc123/api/v1/generate/ss2022-password", "{not json")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
}

/// A symlink to the fake named `shoes-<mode>`, which the fake reads as its
/// mode. Nothing is written, so no open write descriptor can leak into a
/// concurrent fork and make the exec fail with ETXTBSY.
fn script(dir: &std::path::Path, mode: &str) -> std::path::PathBuf {
    let fake =
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-shoes.sh");
    let p = dir.join(format!("shoes-{mode}"));
    std::os::unix::fs::symlink(fake, &p).unwrap();
    p
}

#[tokio::test]
async fn unparsable_output_is_502_without_key_like_text() {
    let dir = tempfile::tempdir().unwrap();
    let bin = script(dir.path(), "generate-garbage");
    let c = ctx_gen(
        false,
        "127.0.0.1:19090".parse().unwrap(),
        Duration::from_secs(15),
        Some(bin),
        Duration::from_secs(5),
    )
    .await;
    let t = login(&c).await;
    let r = post("/abc123/api/v1/generate/uuid", "{}")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::BAD_GATEWAY);
    let body = text(r).await;
    assert!(body.contains("oops"), "{body}");
    assert!(!body.contains("LEAKEDPRIVATEKEY"), "{body}");
}

#[tokio::test]
async fn a_hung_generator_is_502() {
    let dir = tempfile::tempdir().unwrap();
    let bin = script(dir.path(), "generate-hang");
    let c = ctx_gen(
        false,
        "127.0.0.1:19090".parse().unwrap(),
        Duration::from_secs(15),
        Some(bin),
        Duration::from_millis(300),
    )
    .await;
    let t = login(&c).await;
    let r = post("/abc123/api/v1/generate/reality-keypair", "{}")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::BAD_GATEWAY);
    assert!(text(r).await.contains("did not answer"));
}

#[tokio::test]
async fn keys_never_logged() {
    // The hub logs through the audit table and stderr (`eprintln!`, which a
    // test can't capture); generating must leave nothing in the audit log, and
    // the audit log must be live (a sign-in is in it).
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = post("/abc123/api/v1/generate/reality-keypair", "{}")
        .cookie(&t)
        .send(&c.app)
        .await;
    let v = json(r).await;
    let private = v["private_key"].as_str().unwrap().to_string();
    let rows: Vec<String> =
        c.db.call(|conn| {
            let mut s = conn.prepare("SELECT action || ' ' || detail FROM audit_log")?;
            let rows = s.query_map([], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()
        })
        .await
        .unwrap();
    assert!(rows.iter().any(|r| r.starts_with("login")), "{rows:?}");
    assert!(rows.iter().all(|r| !r.contains(&private)), "{rows:?}");
    assert!(rows.iter().all(|r| !r.contains("generate")), "{rows:?}");
}

#[tokio::test]
async fn errors_are_no_store_too() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = post(
        "/abc123/api/v1/generate/ss2022-password",
        r#"{"cipher":"rc4"}"#,
    )
    .cookie(&t)
    .send(&c.app)
    .await;
    assert_eq!(r.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(r.headers()["cache-control"], "no-store");
    let r = post("/abc123/api/v1/generate/uuid", "{}")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(r.headers()["cache-control"], "no-store");
    let r = post("/abc123/api/v1/generate/nope", "{}")
        .cookie(&t)
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    assert_eq!(r.headers()["cache-control"], "no-store");
}

#[tokio::test]
async fn reality_public_key_route() {
    let c = ctx(false).await;
    let r = post(
        "/abc123/api/v1/generate/reality-public-key",
        r#"{"private_key":"x"}"#,
    )
    .send(&c.app)
    .await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    let t = login(&c).await;
    // RFC 7748 §6.1, Alice.
    let r = post(
        "/abc123/api/v1/generate/reality-public-key",
        r#"{"private_key":"dwdtCnMYpX08FsFyUbJmRd9ML4frwJkqsXf7pR25LCo"}"#,
    )
    .cookie(&t)
    .send(&c.app)
    .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-store");
    let v = json(r).await;
    assert_eq!(
        v["public_key"],
        "hSDwCYkwp1R0i33ctD73Wg2_Og0mOBr066SpjqqbTmo"
    );
    assert!(v.get("private_key").is_none());
}

#[tokio::test]
async fn reality_public_key_422s_never_echo_the_key() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let secret = "SUBMITTEDSECRETSUBMITTEDSECRET!!";
    for body in [
        format!(r#"{{"private_key":"{secret}"}}"#),
        r#"{"private_key":"AAAA"}"#.to_string(),
        "{}".to_string(),
    ] {
        let r = post("/abc123/api/v1/generate/reality-public-key", &body)
            .cookie(&t)
            .send(&c.app)
            .await;
        assert_eq!(r.status(), StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(r.headers()["cache-control"], "no-store");
        let b = text(r).await;
        assert!(!b.contains("SUBMITTEDSECRET"), "{b}");
    }
}

#[tokio::test]
async fn wireguard_public_key_route() {
    let c = ctx(false).await;
    let t = login(&c).await;
    // RFC 7748 §6.1, Alice, in the standard base64 `wg` uses.
    let r = post(
        "/abc123/api/v1/generate/wireguard-public-key",
        r#"{"private_key":"dwdtCnMYpX08FsFyUbJmRd9ML4frwJkqsXf7pR25LCo="}"#,
    )
    .cookie(&t)
    .send(&c.app)
    .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["cache-control"], "no-store");
    let v = json(r).await;
    assert_eq!(
        v["public_key"],
        "hSDwCYkwp1R0i33ctD73Wg2/Og0mOBr066SpjqqbTmo="
    );
    assert!(v.get("private_key").is_none());
    let secret = "SUBMITTEDSECRETSUBMITTEDSECRET!!";
    for body in [format!(r#"{{"private_key":"{secret}"}}"#), "{}".to_string()] {
        let r = post("/abc123/api/v1/generate/wireguard-public-key", &body)
            .cookie(&t)
            .send(&c.app)
            .await;
        assert_eq!(r.status(), StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert!(!text(r).await.contains("SUBMITTEDSECRET"));
    }
}
