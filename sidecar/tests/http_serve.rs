//! `http::serve` and `http::shutdown_signals`, outside the router.

mod common;

use std::sync::Arc;
use std::time::Duration;

use common::ctx;
use shoes_admin::http::{self, Assets};

/// A signal that arrives after `shutdown_signals` but before anything polls
/// it (shoes starting, the pipeline loading) is kept, not lost or fatal.
#[tokio::test]
async fn a_signal_before_serving_is_kept() {
    let shutdown = http::shutdown_signals().unwrap();
    // The handlers are installed: without them SIGTERM would end this process.
    nix::sys::signal::raise(nix::sys::signal::Signal::SIGTERM).unwrap();
    tokio::time::timeout(Duration::from_secs(5), shutdown)
        .await
        .expect("the earlier SIGTERM resolves the shutdown future");
}

#[tokio::test]
async fn tls_load_error_names_the_cert_and_the_key() {
    let c = ctx(true).await;
    let mut state = c.state.clone();
    let mut config = (*state.config).clone();
    let dir = tempfile::tempdir().unwrap();
    config.tls_cert = Some(dir.path().join("missing-cert.pem"));
    config.tls_key = Some(dir.path().join("missing-key.pem"));
    assert!(config.uses_tls());
    state.config = Arc::new(config);
    let err = http::serve(
        state,
        Assets::Dir(dir.path().to_path_buf()),
        std::future::pending(),
    )
    .await
    .unwrap_err();
    let msg = format!("{err:#}");
    assert!(msg.contains("missing-cert.pem"), "{msg}");
    assert!(msg.contains("missing-key.pem"), "{msg}");
}
