//! `http::serve` and `http::shutdown_signals`, outside the router.

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::{Ctx, LOGIN, PW, ctx, good_login, post};
use signalbox::config::AdminConfig;
use signalbox::healthcheck;
use signalbox::http::{self, Assets};
use signalbox::listen::Listen;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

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

/// `http::serve` of the test hub, listening on `listen`, until told to stop.
struct Serving {
    config: AdminConfig,
    stop: oneshot::Sender<()>,
    task: JoinHandle<anyhow::Result<()>>,
}

impl Serving {
    fn start(c: &Ctx, change: impl FnOnce(&mut AdminConfig)) -> Self {
        let mut state = c.state.clone();
        let mut config = (*state.config).clone();
        change(&mut config);
        state.config = Arc::new(config.clone());
        let (stop, stopped) = oneshot::channel();
        let assets = Assets::Dir(c._dir.path().to_path_buf());
        let task = tokio::spawn(http::serve(state, assets, async {
            let _ = stopped.await;
        }));
        Serving { config, stop, task }
    }

    /// Waits until the health check passes, as Docker does.
    async fn healthy(&self) {
        let mut last = None;
        for _ in 0..100 {
            match healthcheck::run(&self.config).await {
                Ok(()) => return,
                Err(e) => last = Some(e),
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("never healthy: {:#}", last.unwrap());
    }

    async fn stop(self) {
        self.stop.send(()).unwrap();
        self.task.await.unwrap().unwrap();
    }
}

/// One sign-in over the socket, with these extra headers: the whole answer.
async fn sign_in(socket: &Path, body: &str, headers: &str) -> String {
    let request = format!(
        "POST {LOGIN} HTTP/1.1\r\nHost: panel.example:8443\r\nOrigin: https://panel.example:8443\r\n\
         Connection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{headers}\r\n{body}",
        body.len()
    );
    let mut s = UnixStream::connect(socket).await.unwrap();
    s.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    s.read_to_string(&mut answer).await.unwrap();
    answer
}

/// Behind a proxy on the socket, the client is who the proxy says, and the
/// cookie is for HTTPS when the proxy says the browser is on it.
#[tokio::test]
async fn on_the_socket_the_proxy_names_the_client() {
    let c = ctx(false).await;
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("hub.sock");
    // What a killed hub leaves behind.
    drop(std::os::unix::net::UnixListener::bind(&socket).unwrap());
    let hub = Serving::start(&c, |cfg| cfg.listen = Listen::Unix(socket.clone()));
    hub.healthy().await;
    let mode = std::fs::metadata(&socket).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o666);

    // The client can put anything before the address the proxy adds.
    let bad = "X-Forwarded-For: 198.51.100.7, 203.0.113.9\r\nX-Forwarded-Proto: https\r\n";
    let wrong = good_login().replace(PW, "wrong");
    for _ in 0..5 {
        let a = sign_in(&socket, &wrong, bad).await;
        assert!(a.starts_with("HTTP/1.1 401"), "{a}");
    }
    let spoofed = "X-Forwarded-For: 8.8.8.8, 203.0.113.9\r\nX-Forwarded-Proto: https\r\n";
    let a = sign_in(&socket, &good_login(), spoofed).await;
    assert!(a.starts_with("HTTP/1.1 429"), "{a}");

    // Nobody else is locked out.
    let good = "X-Forwarded-For: 203.0.113.10\r\nX-Forwarded-Proto: https\r\n";
    let a = sign_in(&socket, &good_login(), good).await;
    assert!(a.starts_with("HTTP/1.1 204"), "{a}");
    assert!(a.contains("; Secure\r\n"), "{a}");
    let plain = "X-Forwarded-For: 203.0.113.10\r\nX-Forwarded-Proto: http\r\n";
    let a = sign_in(&socket, &good_login(), plain).await;
    assert!(a.starts_with("HTTP/1.1 204"), "{a}");
    assert!(!a.contains("Secure"), "{a}");

    let from: Vec<String> =
        c.db.call(|conn| {
            conn.prepare(
                "SELECT DISTINCT detail FROM audit_log WHERE action LIKE 'login%' ORDER BY id",
            )?
            .query_map([], |r| r.get(0))?
            .collect()
        })
        .await
        .unwrap();
    assert_eq!(from, ["203.0.113.9", "203.0.113.10"]);

    let config = hub.config.clone();
    hub.stop().await;
    assert!(!socket.exists(), "the socket goes with the hub");
    assert!(healthcheck::run(&config).await.is_err());
    c.shutdown().await;
}

/// On a TCP port the same headers are only a client's words.
#[tokio::test]
async fn on_a_port_nobody_names_the_client() {
    let c = ctx(false).await;
    let claim = |ip: &str, from: &'static str, body: &str| {
        post(LOGIN, body)
            .ip(from)
            .header("x-forwarded-for", ip)
            .header("x-forwarded-proto", "https")
    };
    let wrong = r#"{"username":"admin","password":"wrong"}"#;
    for i in 0..6 {
        let ip = format!("203.0.113.{i}");
        let res = claim(&ip, "10.0.0.1", wrong).send(&c.app).await;
        assert_eq!(res.status(), if i < 5 { 401 } else { 429 }, "{ip}");
    }
    let res = claim("203.0.113.9", "10.0.0.2", &good_login())
        .send(&c.app)
        .await;
    assert_eq!(res.status(), 204);
    let cookie = res.headers()["set-cookie"].to_str().unwrap();
    assert!(!cookie.contains("Secure"), "{cookie}");
    c.shutdown().await;
}

/// The socket never replaces a file that isn't one.
#[tokio::test]
async fn a_file_in_the_sockets_place_stays() {
    let c = ctx(false).await;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.txt");
    std::fs::write(&path, "keep").unwrap();
    let hub = Serving::start(&c, |cfg| cfg.listen = Listen::Unix(path.clone()));
    let err = format!("{:#}", hub.task.await.unwrap().unwrap_err());
    assert!(err.contains("isn't a socket"), "{err}");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "keep");
    c.shutdown().await;
}

/// The health check speaks TLS to the hub's own self-signed certificate, and
/// tells the panel's path to no other.
#[tokio::test]
async fn the_health_check_knows_the_hubs_certificate() {
    let c = ctx(true).await;
    let dir = tempfile::tempdir().unwrap();
    let make = |name: &str| {
        let made = rcgen::generate_simple_self_signed(vec!["localhost".into()]).unwrap();
        let (cert, key) = (
            dir.path().join(format!("{name}.pem")),
            dir.path().join(format!("{name}.key")),
        );
        std::fs::write(&cert, made.cert.pem()).unwrap();
        std::fs::write(&key, made.signing_key.serialize_pem()).unwrap();
        (Some(cert), Some(key))
    };
    let port = std::net::TcpListener::bind("0.0.0.0:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let (cert, key) = make("hub");
    let hub = Serving::start(&c, |cfg| {
        (cfg.tls_cert, cfg.tls_key) = (cert, key);
        cfg.listen = Listen::Tcp(port);
    });
    hub.healthy().await;

    let mut other = hub.config.clone();
    other.tls_cert = make("other").0;
    let err = format!("{:#}", healthcheck::run(&other).await.unwrap_err());
    assert!(err.contains("another certificate"), "{err}");
    let mut lost = hub.config.clone();
    lost.panel_path = "elsewhere".into();
    let err = format!("{:#}", healthcheck::run(&lost).await.unwrap_err());
    assert!(err.contains("404"), "{err}");
    hub.stop().await;
    c.shutdown().await;
}
