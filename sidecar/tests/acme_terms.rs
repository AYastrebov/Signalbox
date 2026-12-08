//! `POST /api/v1/generate/acme-terms` against a local HTTPS server whose
//! self-signed root the test hands to the hub.

mod common;

use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use common::*;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use rustls::{RootCertStore, ServerConfig};
use serde_json::{Value, json};
use shoes_admin::acme_terms::AcmeFetch;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;

const TERMS: &str = "/abc123/api/v1/generate/acme-terms";

/// What the local directory answers, as raw HTTP after the request.
#[derive(Clone)]
enum Answer {
    Raw(String),
    /// Accepts and never answers.
    Hang,
}

fn ok(body: &str) -> Answer {
    Answer::Raw(format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    ))
}

/// Serves `answer` over TLS for `localhost` on a free port. Returns the
/// port and a hub fetcher that trusts the server's certificate.
async fn directory(answer: Answer, timeout: Duration) -> (u16, AcmeFetch) {
    let rcgen::CertifiedKey { cert, signing_key } =
        rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let cert_der: CertificateDer<'static> = cert.der().clone();
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(signing_key.serialize_der()));
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut server = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![cert_der.clone()], key)
        .unwrap();
    server.alpn_protocols = vec![b"http/1.1".to_vec()];
    let acceptor = TlsAcceptor::from(Arc::new(server));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((tcp, _)) = listener.accept().await else {
                return;
            };
            let acceptor = acceptor.clone();
            let answer = answer.clone();
            tokio::spawn(async move {
                let Ok(mut tls) = acceptor.accept(tcp).await else {
                    return;
                };
                let mut buf = vec![0u8; 4096];
                let mut got = Vec::new();
                while !got.windows(4).any(|w| w == b"\r\n\r\n") {
                    match tls.read(&mut buf).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => got.extend_from_slice(&buf[..n]),
                    }
                }
                match answer {
                    Answer::Raw(text) => {
                        let _ = tls.write_all(text.as_bytes()).await;
                        let _ = tls.shutdown().await;
                    }
                    Answer::Hang => tokio::time::sleep(Duration::from_secs(30)).await,
                }
            });
        }
    });
    let mut roots = RootCertStore::empty();
    roots.add(cert_der).unwrap();
    (port, AcmeFetch::with_roots(roots, timeout))
}

async fn ask(c: &Ctx, t: &str, url: &str) -> (StatusCode, Value) {
    let r = post(TERMS, &json!({ "directory_url": url }).to_string())
        .cookie(t)
        .send(&c.app)
        .await;
    let status = r.status();
    assert_eq!(r.headers()["cache-control"], "no-store");
    (status, serde_json::from_str(&text(r).await).unwrap())
}

async fn hub(answer: Answer, timeout: Duration) -> (Ctx, String, String) {
    let (port, fetch) = directory(answer, timeout).await;
    let c = ctx_acme(fetch).await;
    let t = login(&c).await;
    (c, t, format!("https://localhost:{port}/directory"))
}

#[tokio::test]
async fn acme_terms_reads_meta() {
    let body = r#"{"newOrder":"https://localhost/new","meta":{"termsOfService":"https://ca.example/tos-2026.pdf"}}"#;
    let (c, t, url) = hub(ok(body), Duration::from_secs(5)).await;
    let (s, v) = ask(&c, &t, &url).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        v,
        json!({ "terms_of_service": "https://ca.example/tos-2026.pdf" })
    );
}

#[tokio::test]
async fn acme_terms_null_without_meta() {
    let (c, t, url) = hub(ok(r#"{"newOrder":"x"}"#), Duration::from_secs(5)).await;
    let (s, v) = ask(&c, &t, &url).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v, json!({ "terms_of_service": null }));
}

#[tokio::test]
async fn acme_terms_refuses_terms_that_arent_https() {
    for terms in [
        "javascript:alert(1)",
        "http://ca.example/tos.pdf",
        "/tos.pdf",
    ] {
        let body = json!({ "meta": { "termsOfService": terms } }).to_string();
        let (c, t, url) = hub(ok(&body), Duration::from_secs(5)).await;
        let (s, v) = ask(&c, &t, &url).await;
        assert_eq!(s, StatusCode::BAD_GATEWAY, "{terms}: {v}");
        assert!(
            v["message"]
                .as_str()
                .unwrap()
                .contains("isn't an https URL"),
            "{terms}: {v}"
        );
    }
}

#[tokio::test]
async fn acme_terms_refuses_http_url() {
    let (c, t, _) = hub(ok("{}"), Duration::from_secs(5)).await;
    for url in ["http://localhost/directory", "", "https://u:p@localhost/d"] {
        let (s, v) = ask(&c, &t, url).await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{url}: {v}");
    }
}

#[tokio::test]
async fn acme_terms_does_not_follow_redirects() {
    let redirect = Answer::Raw(
        "HTTP/1.1 301 Moved Permanently\r\nLocation: https://127.0.0.1:1/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            .to_string(),
    );
    let (c, t, url) = hub(redirect, Duration::from_secs(5)).await;
    let (s, v) = ask(&c, &t, &url).await;
    assert_eq!(s, StatusCode::BAD_GATEWAY, "{v}");
    assert!(v["message"].as_str().unwrap().contains("redirect"), "{v}");
}

#[tokio::test]
async fn acme_terms_caps_body() {
    let big = format!(r#"{{"pad":"{}"}}"#, "x".repeat(70 * 1024));
    let (c, t, url) = hub(ok(&big), Duration::from_secs(5)).await;
    let (s, v) = ask(&c, &t, &url).await;
    assert_eq!(s, StatusCode::BAD_GATEWAY, "{v}");
    assert!(v["message"].as_str().unwrap().contains("64 KiB"), "{v}");
}

#[tokio::test]
async fn acme_terms_times_out() {
    let (c, t, url) = hub(Answer::Hang, Duration::from_millis(300)).await;
    let (s, v) = ask(&c, &t, &url).await;
    assert_eq!(s, StatusCode::BAD_GATEWAY, "{v}");
    assert!(
        v["message"].as_str().unwrap().contains("did not answer"),
        "{v}"
    );
}

#[tokio::test]
async fn acme_terms_refuses_an_untrusted_certificate() {
    // The hub's fetcher trusts another server's root, not this one's.
    let (port, _) = directory(ok("{}"), Duration::from_secs(5)).await;
    let (_, other) = directory(ok("{}"), Duration::from_secs(5)).await;
    let c = ctx_acme(other).await;
    let t = login(&c).await;
    let (s, v) = ask(&c, &t, &format!("https://localhost:{port}/directory")).await;
    assert_eq!(s, StatusCode::BAD_GATEWAY, "{v}");
    assert!(v["message"].as_str().unwrap().contains("TLS"), "{v}");
}

#[tokio::test]
async fn acme_terms_needs_a_session() {
    let (c, _, url) = hub(ok("{}"), Duration::from_secs(5)).await;
    let r = post(TERMS, &json!({ "directory_url": url }).to_string())
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn acme_terms_is_behind_the_same_origin_guard() {
    let (c, t, url) = hub(ok("{}"), Duration::from_secs(5)).await;
    let r = post(TERMS, &json!({ "directory_url": url }).to_string())
        .cookie(&t)
        .origin("https://evil.example")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
}

/// Against the real Let's Encrypt staging directory, with Mozilla's roots:
/// `cargo test --test acme_terms -- --ignored`. Needs the network.
#[tokio::test]
#[ignore]
async fn acme_terms_lets_encrypt_staging() {
    let c = ctx_acme(AcmeFetch::new()).await;
    let t = login(&c).await;
    let (s, v) = ask(
        &c,
        &t,
        "https://acme-staging-v02.api.letsencrypt.org/directory",
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(
        v["terms_of_service"]
            .as_str()
            .unwrap()
            .starts_with("https://"),
        "{v}"
    );
}
