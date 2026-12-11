//! AmneziaWG with a client that isn't shoes (spec 32): the hub's API makes the
//! listener and its clients, and amneziawg-go connects with the configs the
//! hub gives out, as they are. Needs `SHOES_BIN` (the pinned release) and
//! `AWG_PROBE` (`tools/awg-probe`, built); without them the tests skip.
mod common;

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::http::StatusCode;
use axum::routing::{get as on_get, post as on_post};
use common::{Ctx, Req, ctx_shoes, get, login, post, put, text};
use serde_json::{Value, json};
use shoes_admin::supervisor::ShoesState;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

const CLIENTS: &str = "/abc123/api/v1/wireguard-clients";
const ENTRIES: &str = "/abc123/api/v1/entries";
const ROW: &str = "/abc123/api/v1/entries/1";
const SHARE: &str = "/abc123/api/v1/entries/1/share";
const PARAMS: &str = "/abc123/api/v1/generate/amnezia-params";
const CONNECTIONS: &str = "/abc123/api/v1/hosts/local/controller/connections";

/// Where the clients find [`origin`]: an address for documentation, which a
/// rule of the listener sends to this host.
const ORIGIN: &str = "198.51.100.1:80";
const DOWNLOAD: u64 = 8 << 20;
const UPLOAD: u64 = 4 << 20;

/// shoes and the probe, or `None` to skip.
fn binaries() -> Option<(PathBuf, PathBuf)> {
    let var = |name| {
        let path = std::env::var_os(name).map(PathBuf::from);
        if path.is_none() {
            eprintln!("{name} not set; skipping");
        }
        path
    };
    Some((var("SHOES_BIN")?, var("AWG_PROBE")?))
}

/// This host's address towards the internet, if it's a private one. Connecting a
/// UDP socket sends nothing.
fn private_address() -> Option<IpAddr> {
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:9").ok()?;
    match s.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if ip.is_private() => Some(ip.into()),
        _ => None,
    }
}

/// A web server on `ip`, an address of this host.
async fn origin(ip: IpAddr) -> SocketAddr {
    let app = Router::new()
        .route("/", on_get(|| async { "through the tunnel" }))
        .route(
            "/download",
            on_get(|| async { vec![7u8; DOWNLOAD as usize] }),
        )
        .route(
            "/upload",
            on_post(|body: axum::body::Bytes| async move { body.len().to_string() }),
        )
        .layer(DefaultBodyLimit::disable());
    let l = tokio::net::TcpListener::bind((ip, 0)).await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, app).await });
    addr
}

async fn send(c: &Ctx, t: &str, req: Req) -> Value {
    let r = req.cookie(t).send(&c.app).await;
    let status = r.status();
    let body = text(r).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    serde_json::from_str(&body).unwrap()
}

/// A hub with the AmneziaWG preset's listener.
struct Hub {
    c: Ctx,
    session: String,
    entry: Value,
    revision: i64,
}

impl Hub {
    /// The preset as the panel makes it, except for its ports, and a rule ahead
    /// of its own that lets clients reach `origin`.
    async fn start(shoes: PathBuf, version: &str) -> Hub {
        let tcp = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let controller = tcp.local_addr().unwrap();
        drop(tcp);
        let c = ctx_shoes(shoes, controller).await;
        let deadline = Instant::now() + Duration::from_secs(30);
        while c.supervisor.status().state != ShoesState::Ready {
            assert!(Instant::now() < deadline, "{:?}", c.supervisor.status());
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let session = login(&c).await;

        let preset = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/presets/amneziawg.json"
        );
        let mut entry: Value =
            serde_json::from_str(&std::fs::read_to_string(preset).unwrap()).unwrap();
        let udp = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        entry["address"] = json!(udp.local_addr().unwrap().to_string());
        drop(udp);
        let options = json!({ "version": version }).to_string();
        let made = send(&c, &session, post(PARAMS, &options)).await;
        entry["protocol"]["amnezia"] = made["amnezia"].clone();
        let to_origin = json!({
            "masks": [ORIGIN],
            "action": "allow",
            "override_address": origin(Ipv4Addr::LOCALHOST.into()).await.to_string(),
        });
        entry["rules"].as_array_mut().unwrap().insert(0, to_origin);
        Hub {
            c,
            session,
            entry,
            revision: 0,
        }
    }

    async fn apply(&mut self, entry: Value) {
        let body = json!({ "entry": entry }).to_string();
        let req = match self.revision {
            0 => post(ENTRIES, &body),
            _ => put(ROW, &body),
        };
        let req = req.header("if-match", &format!("\"{}\"", self.revision));
        let v = send(&self.c, &self.session, req).await;
        assert_eq!(v["outcome"], "applied", "{v}");
        self.revision = v["revision"]["id"].as_i64().unwrap();
        self.entry = entry;
    }

    /// Adds a client by name; its public key and its config.
    async fn add(&mut self, name: &str) -> (String, String) {
        let body = json!({ "entry": self.entry, "name": name }).to_string();
        let v = send(&self.c, &self.session, post(CLIENTS, &body)).await;
        let key = v["public_key"].as_str().unwrap().to_owned();
        self.apply(v["entry"].clone()).await;
        let body = json!({ "host": "127.0.0.1", "client": key }).to_string();
        let v = send(&self.c, &self.session, post(SHARE, &body)).await;
        (key, v["configs"][0]["text"].as_str().unwrap().to_owned())
    }

    async fn remove(&mut self, key: &str) {
        let mut entry = self.entry.clone();
        let peers = entry["protocol"]["peers"].as_array_mut().unwrap();
        peers.retain(|p| p["public_key"] != key);
        self.apply(entry).await;
    }
}

/// A client that stays connected: one request a line in, one answer a line out.
struct Client {
    _process: Child,
    requests: ChildStdin,
    answers: Lines<BufReader<ChildStdout>>,
}

impl Client {
    /// `timeout` is for each request, the handshake included.
    fn connect(probe: &Path, dir: &Path, name: &str, conf: &str, timeout: &str) -> Client {
        let path = dir.join(format!("{name}.conf"));
        std::fs::write(&path, conf).unwrap();
        let mut process = Command::new(probe)
            .args(["-timeout", timeout])
            .arg(path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        Client {
            requests: process.stdin.take().unwrap(),
            answers: BufReader::new(process.stdout.take().unwrap()).lines(),
            _process: process,
        }
    }

    async fn ask(&mut self, request: &str) -> Value {
        let line = format!("{request}\n");
        self.requests.write_all(line.as_bytes()).await.unwrap();
        let answer = self.answers.next_line().await.unwrap();
        serde_json::from_str(&answer.expect("the client quit")).unwrap()
    }

    async fn reaches_origin(&mut self) -> bool {
        let a = self.ask(&format!("http://{ORIGIN}/")).await;
        a["ok"] == true && a["body"] == "through the tunnel"
    }

    /// Moves data both ways, all of it.
    async fn transfers(&mut self) {
        let a = self.ask(&format!("http://{ORIGIN}/download")).await;
        assert_eq!(
            (&a["ok"], &a["bytes"]),
            (&json!(true), &json!(DOWNLOAD)),
            "{a}"
        );
        let a = self.ask(&format!("{UPLOAD} http://{ORIGIN}/upload")).await;
        assert_eq!(a["body"], json!(UPLOAD.to_string()), "{a}");
    }
}

/// The version most clients know, through the same steps.
#[tokio::test]
async fn amneziawg_2_0_connects() {
    let Some((shoes, probe)) = binaries() else {
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let mut hub = Hub::start(shoes, "2.0").await;
    let (_, conf) = hub.add("phone").await;
    assert!(conf.contains("\nH1 = ") && !conf.contains("HeaderProtectionKey"));
    let mut phone = Client::connect(&probe, dir.path(), "phone", &conf, "30s");
    assert!(phone.reaches_origin().await);
    phone.transfers().await;
    hub.c.shutdown().await;
}

/// 3.1 from the first client to a removed one.
#[tokio::test]
async fn amneziawg_3_1_connects() {
    let Some((shoes, probe)) = binaries() else {
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let mut hub = Hub::start(shoes, "3.1").await;
    let (phone_key, conf) = hub.add("phone").await;
    for line in ["\nHeaderProtectionKey = ", "\nRandomTrailers = on\n"] {
        assert!(conf.contains(line), "no {line:?} in the config");
    }
    let mut phone = Client::connect(&probe, dir.path(), "phone", &conf, "30s");
    assert!(phone.reaches_origin().await);
    phone.transfers().await;

    // What the phone moved is counted as the phone's, at once; shoes looks at
    // the handshakes every 5 s.
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let v = send(&hub.c, &hub.session, get(CONNECTIONS)).await;
        let totals = v["shoesPeerTotals"].as_array().unwrap();
        let phones = totals.iter().find(|p| p["publicKey"] == phone_key.as_str());
        let phones = phones.unwrap_or_else(|| panic!("no phone in {totals:?}"));
        assert!(phones["download"].as_u64().unwrap() >= DOWNLOAD, "{phones}");
        assert!(phones["upload"].as_u64().unwrap() >= UPLOAD, "{phones}");
        if phones["lastHandshake"].is_string() {
            break;
        }
        assert!(Instant::now() < deadline, "no handshake in {phones}");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }

    // A second client comes and goes, and the first stays connected: a client
    // whose session was lost waits 15 s before it shakes hands again.
    let stays = async |phone: &mut Client| {
        let since = Instant::now();
        assert!(phone.reaches_origin().await);
        let took = since.elapsed();
        assert!(took < Duration::from_secs(10), "reconnected in {took:?}");
    };
    let (laptop_key, conf) = hub.add("laptop").await;
    stays(&mut phone).await;
    let mut laptop = Client::connect(&probe, dir.path(), "laptop", &conf, "8s");
    assert!(laptop.reaches_origin().await);

    // The preset keeps clients off the networks around this host. (Off its
    // loopback too, by the same rule, but the client's network stack sends
    // nothing to 127.0.0.1, so a request there would fail without the rule.)
    match private_address() {
        Some(ip) => {
            let near = origin(ip).await;
            tokio::net::TcpStream::connect(near)
                .await
                .expect("it isn't there to be reached");
            let a = laptop.ask(&format!("http://{near}/")).await;
            assert_eq!((&a["ok"], a.get("status")), (&json!(false), None), "{a}");
        }
        None => eprintln!("this host has no private address; not checking the guard"),
    }

    // Right keys and a wrong header protection key: the server doesn't answer.
    let line = conf.lines().find(|l| l.starts_with("HeaderProtectionKey"));
    let other = "HeaderProtectionKey = MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    let wrong = conf.replace(line.unwrap(), other);
    let mut stranger = Client::connect(&probe, dir.path(), "stranger", &wrong, "8s");
    assert!(!stranger.reaches_origin().await);
    assert!(laptop.reaches_origin().await);

    hub.remove(&laptop_key).await;
    assert!(!laptop.reaches_origin().await, "a removed client got in");
    stays(&mut phone).await;
    hub.c.shutdown().await;
}
