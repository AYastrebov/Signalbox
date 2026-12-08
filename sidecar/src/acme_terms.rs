//! The terms of service an ACME directory asks its clients to accept.
//!
//! shoes compares a certificate source's `terms_of_service` with the
//! directory's `meta.termsOfService` when it orders, and refuses to issue on a
//! mismatch (src/certificates/acme.rs:136-153 at v0.3.7); `shoes check` never
//! asks the CA. So the Certificates form fetches the URL through the hub and
//! shows the operator exactly what they accept.
//!
//! This is the hub's one outbound HTTPS request, and it takes its URL from a
//! signed-in admin, so it stays narrow: `https` only, one HTTP/1.1 `GET`, no
//! redirects, a 64 KiB body cap, one deadline over connect, handshake and
//! body, and rustls with `ring` and Mozilla's roots. Nothing it reads is
//! logged.

use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::http::{Request, StatusCode, Uri, header};
use http_body_util::{BodyExt, Empty, Limited};
use hyper_util::rt::TokioIo;
use rustls::pki_types::ServerName;
use rustls::{ClientConfig, RootCertStore};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

/// The cap on the whole fetch: connect, handshake, request and body.
pub const ACME_TERMS_TIMEOUT: Duration = Duration::from_secs(5);
/// The largest directory body read. Real directories are well under 2 KiB.
const BODY_CAP: usize = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum AcmeTermsError {
    /// The URL isn't one the hub fetches (422).
    Invalid(String),
    /// The directory couldn't be read (502).
    Upstream(String),
}

/// What fetches ACME directories: the TLS roots and the deadline.
#[derive(Clone)]
pub struct AcmeFetch {
    tls: Arc<ClientConfig>,
    timeout: Duration,
}

impl AcmeFetch {
    /// Mozilla's roots (`webpki-roots`) and [`ACME_TERMS_TIMEOUT`].
    pub fn new() -> AcmeFetch {
        let roots = RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        AcmeFetch::with_roots(roots, ACME_TERMS_TIMEOUT)
    }

    /// Other roots and deadline, for tests against a local server.
    pub fn with_roots(roots: RootCertStore, timeout: Duration) -> AcmeFetch {
        // Deprecated for having no post-quantum algorithms. The hub has no
        // other provider (AGENTS.md).
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut tls = ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .expect("ring supports the default protocol versions")
            .with_root_certificates(roots)
            .with_no_client_auth();
        tls.alpn_protocols = vec![b"http/1.1".to_vec()];
        AcmeFetch {
            tls: Arc::new(tls),
            timeout,
        }
    }

    /// The directory's `meta.termsOfService`, or `None` when it has none.
    pub async fn terms(&self, directory_url: &str) -> Result<Option<String>, AcmeTermsError> {
        let target = Target::parse(directory_url)?;
        match tokio::time::timeout(self.timeout, self.fetch(&target)).await {
            Ok(result) => result,
            Err(_) => Err(AcmeTermsError::Upstream(format!(
                "the ACME directory did not answer within {} s",
                self.timeout.as_secs_f32()
            ))),
        }
    }

    async fn fetch(&self, target: &Target) -> Result<Option<String>, AcmeTermsError> {
        let upstream = |what: &str, e: &dyn std::fmt::Display| {
            AcmeTermsError::Upstream(format!("{what} {}: {e}", target.authority))
        };
        let tcp = TcpStream::connect((target.host.as_str(), target.port))
            .await
            .map_err(|e| upstream("couldn't connect to", &e))?;
        let name = ServerName::try_from(target.host.clone())
            .map_err(|e| AcmeTermsError::Invalid(format!("invalid host: {e}")))?;
        let tls = TlsConnector::from(self.tls.clone())
            .connect(name, tcp)
            .await
            .map_err(|e| upstream("TLS with", &e))?;
        let (mut sender, conn) = hyper::client::conn::http1::handshake(TokioIo::new(tls))
            .await
            .map_err(|e| upstream("HTTP with", &e))?;
        // Ends with the request: this task holds the connection until then.
        let driver = tokio::spawn(conn);
        let request = Request::get(target.path.as_str())
            .header(header::HOST, target.authority.as_str())
            .header(header::ACCEPT, "application/json")
            .header(
                header::USER_AGENT,
                concat!("shoes-admin/", env!("CARGO_PKG_VERSION")),
            )
            .body(Empty::<Bytes>::new())
            .map_err(|e| AcmeTermsError::Invalid(format!("invalid URL: {e}")))?;
        let result = async {
            let response = sender
                .send_request(request)
                .await
                .map_err(|e| upstream("no answer from", &e))?;
            let status = response.status();
            if status.is_redirection() {
                return Err(AcmeTermsError::Upstream(format!(
                    "{} answered with a redirect ({status}); give the directory URL itself",
                    target.authority
                )));
            }
            if status != StatusCode::OK {
                return Err(AcmeTermsError::Upstream(format!(
                    "{} answered {status}",
                    target.authority
                )));
            }
            let body = Limited::new(response.into_body(), BODY_CAP)
                .collect()
                .await
                .map_err(|_| {
                    AcmeTermsError::Upstream(format!(
                        "the ACME directory is larger than {} KiB, or its body broke off",
                        BODY_CAP / 1024
                    ))
                })?
                .to_bytes();
            terms_of(&body)
        }
        .await;
        driver.abort();
        result
    }
}

impl Default for AcmeFetch {
    fn default() -> Self {
        AcmeFetch::new()
    }
}

/// `meta.termsOfService` from a directory body (RFC 8555 §7.1.1).
fn terms_of(body: &[u8]) -> Result<Option<String>, AcmeTermsError> {
    let json: serde_json::Value = serde_json::from_slice(body)
        .map_err(|_| AcmeTermsError::Upstream("the ACME directory isn't JSON".to_string()))?;
    if !json.is_object() {
        return Err(AcmeTermsError::Upstream(
            "the ACME directory isn't a JSON object".to_string(),
        ));
    }
    match json.pointer("/meta/termsOfService") {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(serde_json::Value::String(terms)) if is_https_url(terms) => Ok(Some(terms.clone())),
        Some(serde_json::Value::String(_)) => Err(AcmeTermsError::Upstream(
            "the ACME directory's termsOfService isn't an https URL".to_string(),
        )),
        Some(_) => Err(AcmeTermsError::Upstream(
            "the ACME directory's termsOfService isn't a string".to_string(),
        )),
    }
}

/// An absolute `https://host/...` URL: the panel shows the terms as a link, so nothing else
/// (`javascript:`, `data:`, a relative path) gets through.
fn is_https_url(s: &str) -> bool {
    s.parse::<Uri>().is_ok_and(|u| {
        u.scheme_str() == Some("https") && u.authority().is_some_and(|a| !a.host().is_empty())
    })
}

/// Where to send the request, from an `https://host[:port]/path` URL.
#[derive(Debug, PartialEq, Eq)]
struct Target {
    host: String,
    port: u16,
    /// `host` or `host:port`, as the URL wrote it, for the `Host` header.
    authority: String,
    path: String,
}

impl Target {
    fn parse(url: &str) -> Result<Target, AcmeTermsError> {
        let invalid = |why: &str| AcmeTermsError::Invalid(format!("{why}: {url}"));
        let uri: Uri = url.parse().map_err(|_| invalid("not a URL"))?;
        if uri.scheme_str() != Some("https") {
            return Err(invalid("the ACME directory URL must be https"));
        }
        let authority = uri
            .authority()
            .ok_or_else(|| invalid("the URL has no host"))?;
        if authority.as_str().contains('@') {
            return Err(invalid("the URL can't carry credentials"));
        }
        let host = authority.host();
        if host.is_empty() {
            return Err(invalid("the URL has no host"));
        }
        // `[::1]` connects and verifies as `::1`.
        let host = host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_string();
        let path = uri.path_and_query().map_or("/", |p| p.as_str()).to_string();
        Ok(Target {
            host,
            port: authority.port_u16().unwrap_or(443),
            authority: authority.as_str().to_string(),
            path,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_https_urls() {
        let t = Target::parse("https://acme-v02.api.letsencrypt.org/directory").unwrap();
        assert_eq!(t.host, "acme-v02.api.letsencrypt.org");
        assert_eq!(t.port, 443);
        assert_eq!(t.path, "/directory");
        let t = Target::parse("https://[::1]:8443/dir?x=1").unwrap();
        assert_eq!((t.host.as_str(), t.port), ("::1", 8443));
        assert_eq!(t.authority, "[::1]:8443");
        assert_eq!(t.path, "/dir?x=1");
    }

    #[test]
    fn refuses_other_urls() {
        for url in [
            "http://acme.example/directory",
            "ftp://acme.example/",
            "acme.example/directory",
            "https://user:pw@acme.example/directory",
            "",
        ] {
            assert!(
                matches!(Target::parse(url), Err(AcmeTermsError::Invalid(_))),
                "{url}"
            );
        }
    }

    #[test]
    fn reads_terms() {
        let body = br#"{"meta":{"termsOfService":"https://ca.example/tos.pdf"},"newOrder":"x"}"#;
        assert_eq!(
            terms_of(body),
            Ok(Some("https://ca.example/tos.pdf".to_string()))
        );
        assert_eq!(terms_of(br#"{"newOrder":"x"}"#), Ok(None));
        assert_eq!(terms_of(br#"{"meta":{}}"#), Ok(None));
        assert!(terms_of(br#"{"meta":{"termsOfService":5}}"#).is_err());
        for bad in [
            "javascript:alert(1)",
            "http://ca.example/tos.pdf",
            "data:text/html,x",
            "/tos.pdf",
            "ca.example/tos.pdf",
            "",
        ] {
            let body = format!(
                r#"{{"meta":{{"termsOfService":{}}}}}"#,
                serde_json::json!(bad)
            );
            assert_eq!(
                terms_of(body.as_bytes()),
                Err(AcmeTermsError::Upstream(
                    "the ACME directory's termsOfService isn't an https URL".to_string()
                )),
                "{bad}"
            );
        }
        assert!(terms_of(b"<html>").is_err());
        assert!(terms_of(b"[]").is_err());
    }
}
