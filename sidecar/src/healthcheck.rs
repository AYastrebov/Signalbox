//! `signalbox healthcheck`: whether the running hub answers (spec 33). It
//! asks for the panel's `config.json`, so it says nothing about shoes: a bad
//! listener must not get the panel you'd fix it in restarted.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, ensure};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{CryptoProvider, verify_tls12_signature, verify_tls13_signature};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpStream, UnixStream};

use crate::config::AdminConfig;
use crate::listen::Listen;

const TIMEOUT: Duration = Duration::from_secs(5);
/// More than the answer, headers included.
const MOST: u64 = 8 * 1024;

pub async fn run(config: &AdminConfig) -> anyhow::Result<()> {
    tokio::time::timeout(TIMEOUT, ask(config))
        .await
        .with_context(|| format!("no answer on {} in {TIMEOUT:?}", config.listen))?
        .with_context(|| format!("asking the hub on {}", config.listen))
}

async fn ask(config: &AdminConfig) -> anyhow::Result<()> {
    let mut addr = match &config.listen {
        Listen::Unix(path) => {
            return get(UnixStream::connect(path).await?, &config.panel_path).await;
        }
        Listen::Tcp(addr) => *addr,
    };
    // Listening everywhere includes this machine's own address.
    match addr.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => addr.set_ip(Ipv4Addr::LOCALHOST.into()),
        IpAddr::V6(ip) if ip.is_unspecified() => addr.set_ip(Ipv6Addr::LOCALHOST.into()),
        _ => {}
    }
    let tcp = TcpStream::connect(addr).await?;
    if !config.uses_tls() {
        return get(tcp, &config.panel_path).await;
    }
    let cert = config.tls_cert.as_deref().context("tls_cert is not set")?;
    let tls = tokio_rustls::TlsConnector::from(Arc::new(only(cert)?));
    get(
        tls.connect(ServerName::from(addr.ip()), tcp).await?,
        &config.panel_path,
    )
    .await
}

/// `GET /<panel_path>/config.json`, which must be a 200.
async fn get(mut hub: impl AsyncRead + AsyncWrite + Unpin, panel_path: &str) -> anyhow::Result<()> {
    let request = format!(
        "GET /{panel_path}/config.json HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
    );
    hub.write_all(request.as_bytes()).await?;
    hub.flush().await?;
    let mut answer = Vec::new();
    // What came is what counts: a peer may close without a TLS goodbye.
    let read = (&mut hub).take(MOST).read_to_end(&mut answer).await;
    let status = answer.split(|b| *b == b'\r').next().unwrap_or_default();
    let status = String::from_utf8_lossy(status);
    if status.is_empty() {
        read?;
    }
    ensure!(
        status.split(' ').nth(1) == Some("200"),
        "it answered {status:?}"
    );
    Ok(())
}

/// A TLS client that talks to the holder of the certificate in `cert` and to
/// nobody else. The hub's own is usually self-signed, and the request names
/// the panel's secret path, so it mustn't go to whoever has the port.
fn only(cert: &Path) -> anyhow::Result<rustls::ClientConfig> {
    let expected = CertificateDer::from_pem_file(cert)
        .map_err(|e| anyhow::anyhow!("reading {}: {e}", cert.display()))?;
    // Deprecated for having no post-quantum algorithms. The hub has no other
    // provider (AGENTS.md).
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let only = Only {
        expected,
        provider: provider.clone(),
    };
    Ok(rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(only))
        .with_no_client_auth())
}

#[derive(Debug)]
struct Only {
    expected: CertificateDer<'static>,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for Only {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        if *end_entity == self.expected {
            return Ok(ServerCertVerified::assertion());
        }
        Err(rustls::Error::General(
            "it has another certificate than tls_cert; restart signalbox if that file changed"
                .into(),
        ))
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let algorithms = &self.provider.signature_verification_algorithms;
        verify_tls12_signature(message, cert, dss, algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let algorithms = &self.provider.signature_verification_algorithms;
        verify_tls13_signature(message, cert, dss, algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}
