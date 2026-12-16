//! The apply pipeline against a real shoes. Needs `SHOES_BIN` (the pinned
//! release); without it the test skips, like `tests/init.rs`.

use std::collections::HashSet;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use shoes_admin::amnezia::{AmneziaVersion, generate};
use shoes_admin::db::Db;
use shoes_admin::panel_config::managed::{ManagedEntry, UserPorts, render_managed};
use shoes_admin::panel_config::names::name_clashes;
use shoes_admin::panel_config::pipeline::{
    ApplyRequest, DriftResolution, Pipeline, PipelineDeps, PipelineTiming, Urgency,
};
use shoes_admin::panel_config::{ApplyOutcome, ApplyResult};
use shoes_admin::supervisor::{ShoesState, Supervisor, SupervisorTiming};
use shoes_admin::usage::{Meter, Span, read};
use shoes_admin::user_listeners::Door;
use shoes_admin::users;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

fn socks(port: u16) -> String {
    format!("- address: 127.0.0.1:{port}\n  protocol:\n    type: socks\n")
}

/// Whether a SOCKS5 listener answers the no-auth greeting on `port`.
fn socks_answers(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_secs(2)) else {
        return false;
    };
    s.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
    let mut reply = [0u8; 2];
    s.write_all(&[5, 1, 0]).is_ok() && s.read_exact(&mut reply).is_ok() && reply == [5, 0]
}

async fn apply(
    pipeline: &Pipeline,
    yaml: String,
    message: &str,
    expected_live: Option<i64>,
    restored_from: Option<i64>,
) -> ApplyResult {
    pipeline
        .apply(ApplyRequest {
            custom_yaml: yaml,
            message: message.into(),
            actor: "e2e".into(),
            expected_live,
            urgency: Urgency::Now,
            restored_from,
            managed: None,
        })
        .await
        .unwrap_or_else(|e| panic!("apply failed: {e}"))
}

async fn until_ready(sup: &Supervisor) {
    let deadline = Instant::now() + Duration::from_secs(30);
    while sup.status().state != ShoesState::Ready {
        assert!(
            Instant::now() < deadline,
            "shoes not ready: {:?}",
            sup.status()
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// shoes, running the entries `panel`; and its controller's address.
async fn start(bin: &Path, dir: &Path, panel: &str) -> (Supervisor, SocketAddr) {
    let controller = SocketAddr::from(([127, 0, 0, 1], free_port()));
    let main = dir.join("main.yaml");
    std::fs::write(
        &main,
        format!("- clash_api_address: \"{controller}\"\n  secret: \"e2e-secret\"\n"),
    )
    .unwrap();
    let panel_path = dir.join("panel.shoes.yaml");
    std::fs::write(&panel_path, panel).unwrap();
    let sup = Supervisor::start_with_timing(
        bin.to_owned(),
        vec![
            OsString::from("--no-reload"),
            main.into_os_string(),
            panel_path.into_os_string(),
        ],
        dir.to_path_buf(),
        SupervisorTiming::production(),
    );
    until_ready(&sup).await;
    (sup, controller)
}

fn controller_at(addr: SocketAddr) -> shoes_admin::http::Controller {
    shoes_admin::http::Controller {
        http: shoes_admin::http::controller_client(),
        addr,
        secret: "e2e-secret".into(),
    }
}

/// Serves as many bytes as each connection asks for, in 8 bytes.
async fn origin() -> u16 {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = l.accept().await {
            tokio::spawn(async move {
                let mut left = s.read_u64().await? as usize;
                let some = [7u8; 16 * 1024];
                while left > 0 {
                    let n = left.min(some.len());
                    s.write_all(&some[..n]).await?;
                    left -= n;
                }
                s.shutdown().await
            });
        }
    });
    port
}

/// Downloads `bytes` from [`origin`] through the SOCKS listener at `port`.
async fn download(port: u16, origin: u16, bytes: u64) {
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    s.write_all(&[5, 1, 0]).await.unwrap();
    s.read_exact(&mut [0; 2]).await.unwrap();
    s.write_all(&[5, 1, 0, 1, 127, 0, 0, 1]).await.unwrap();
    s.write_u16(origin).await.unwrap();
    let mut reply = [0; 10];
    s.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], 0, "the proxy refused");
    s.write_u64(bytes).await.unwrap();
    let got = tokio::io::copy(&mut s, &mut tokio::io::sink()).await;
    assert_eq!(got.unwrap(), bytes);
}

/// Spec 31: what each user moved, within 2%, for one long download and for a
/// thousand short ones at the same time, and over a restart of shoes.
#[tokio::test]
async fn users_traffic_with_real_shoes() {
    let Some(bin) = std::env::var_os("SHOES_BIN").map(PathBuf::from) else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let db = Db::open_in_memory().unwrap();
    let mut panel = String::new();
    let people = [1, 2].map(|n| (format!("{n:016x}"), free_port()));
    for (id, port) in &people {
        let user = users::User {
            id: id.clone(),
            name: id.clone(),
            note: String::new(),
            disabled: None,
            expires_at: None,
            created_at: 0,
            access: None,
            quota: None,
        };
        assert!(users::add(&db, user).await.unwrap());
        let name = format!("- name: edge.{id}.89abcdef\n  ");
        panel.push_str(&socks(*port).replace("- ", &name));
    }
    let (sup, controller) = start(&bin, dir.path(), &panel).await;
    let mut meter = Meter::new(
        db.clone(),
        sup.clone(),
        controller_at(controller),
        Default::default(),
    );
    let origin = origin().await;
    let [long, short] = people.clone().map(|(_, port)| port);
    const LONG: u64 = 64 << 20;
    const SHORT: u64 = 10 << 10;
    let one_round = async || {
        let many = async {
            for _ in 0..1000 {
                download(short, origin, SHORT).await;
            }
        };
        tokio::join!(download(long, origin, LONG), many);
    };
    let check = async |rounds: u64| {
        let span = Span {
            from: 0,
            step: 3600,
            points: u32::MAX,
        };
        for ((id, _), each) in people.iter().zip([LONG, 1000 * SHORT]) {
            let moved = read(&db, span, Some(id.clone())).await.unwrap();
            let got: u64 = moved.iter().map(|m| m.bytes.download).sum();
            let want = each * rounds;
            assert!(got.abs_diff(want) * 50 <= want, "{got} of {want}");
        }
    };
    one_round().await;
    meter.read().await.unwrap();
    check(1).await;
    one_round().await;
    meter.read().await.unwrap();
    check(2).await;

    let pid = sup.status().pid;
    sup.restart_now();
    while matches!(sup.status().pid, now if now == pid || now.is_none()) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    until_ready(&sup).await;
    one_round().await;
    meter.read().await.unwrap();
    check(3).await;
    sup.shutdown().await;
}

#[tokio::test]
async fn config_pipeline_with_real_shoes() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let bin = PathBuf::from(bin);
    let dir = tempfile::tempdir().unwrap();
    let panel_path = dir.path().join("panel.shoes.yaml");
    let (sup, controller) = start(&bin, dir.path(), "[]\n").await;

    let pipeline = Pipeline::start(
        PipelineDeps {
            db: Db::open_in_memory().unwrap(),
            supervisor: sup.clone(),
            shoes_bin: bin,
            config_dir: dir.path().to_path_buf(),
        },
        PipelineTiming {
            check_timeout: Duration::from_secs(15),
            confirm_timeout: Duration::from_secs(30),
            batch_window: Duration::ZERO,
            ..PipelineTiming::production(Duration::ZERO)
        },
    )
    .await
    .unwrap();

    // 1. A SOCKS listener goes live and answers.
    let port_a = free_port();
    let yaml_a = socks(port_a);
    let r = apply(&pipeline, yaml_a.clone(), "listener a", None, None).await;
    assert_eq!(r.outcome, ApplyOutcome::Applied, "{r:?}");
    let rev_a = r.revision.unwrap().id;
    assert!(socks_answers(port_a), "listener a does not answer");

    // 2. An unknown protocol fails `shoes check` and changes nothing.
    let bad = "- address: 127.0.0.1:1\n  protocol: {type: sock}\n".to_string();
    let r = apply(&pipeline, bad, "bad protocol", Some(rev_a), None).await;
    assert_eq!(r.outcome, ApplyOutcome::CheckFailed, "{r:?}");
    assert!(r.shoes_message.is_some_and(|m| !m.is_empty()));
    assert_eq!(pipeline.status().live_revision, Some(rev_a));
    assert!(socks_answers(port_a));

    // 3. A port someone else holds: shoes cannot bind it on reload.
    let held = TcpListener::bind("127.0.0.1:0").unwrap();
    let held_port = held.local_addr().unwrap().port();
    let both = format!("{yaml_a}{}", socks(held_port));
    let r = apply(&pipeline, both, "held port", Some(rev_a), None).await;
    assert!(
        matches!(
            r.outcome,
            ApplyOutcome::Rejected | ApplyOutcome::FailedRestored
        ),
        "{r:?}"
    );
    assert_ne!(pipeline.status().live_revision, r.revision.map(|v| v.id));
    assert_eq!(pipeline.status().live_revision, Some(rev_a));
    assert!(socks_answers(port_a), "listener a lost after the failure");
    drop(held);

    // 4. Move to another listener, then restore revision 1.
    let port_b = free_port();
    let r = apply(&pipeline, socks(port_b), "listener b", Some(rev_a), None).await;
    assert_eq!(r.outcome, ApplyOutcome::Applied, "{r:?}");
    let rev_b = r.revision.unwrap().id;
    assert!(socks_answers(port_b));
    let r = apply(&pipeline, yaml_a, "restore", Some(rev_b), Some(rev_a)).await;
    assert_eq!(r.outcome, ApplyOutcome::Applied, "{r:?}");
    assert!(socks_answers(port_a), "restored listener does not answer");
    // A restore is a new revision that points back at the one restored.
    let restored = r.revision.unwrap();
    assert_eq!(restored.restored_from, Some(rev_a));
    assert_eq!(pipeline.status().live_revision, Some(restored.id));

    // 5. A hand edit adds a listener; Import checks it and reloads shoes.
    let port_c = free_port();
    let mut edited = std::fs::read_to_string(&panel_path).unwrap();
    edited.push_str(&socks(port_c));
    std::fs::write(&panel_path, edited).unwrap();
    // status() answers from memory; the edit shows by the next disk poll.
    let deadline = Instant::now() + Duration::from_secs(10);
    while !pipeline.status().drift {
        assert!(
            Instant::now() < deadline,
            "the hand edit never showed as drift"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!socks_answers(port_c), "shoes runs with --no-reload");
    let r = pipeline
        .resolve_drift(DriftResolution::Import, "admin")
        .await
        .unwrap();
    assert_eq!(r.outcome, ApplyOutcome::Applied, "{r:?}");
    assert!(!pipeline.status().drift);
    assert!(socks_answers(port_c), "imported listener does not answer");
    assert!(socks_answers(port_a));

    // 6. What a user's listener accepted outlives it, until the hub ends it.
    let name = "a/b c.0123456789abcdef.89abcdef";
    let port_d = free_port();
    let theirs = socks(port_d).replace("- ", &format!("- name: {name}\n  "));
    let live = pipeline.status().live_revision;
    let r = apply(&pipeline, theirs, "a user's listener", live, None).await;
    assert_eq!(r.outcome, ApplyOutcome::Applied, "{r:?}");
    let mut open = tokio::net::TcpStream::connect(("127.0.0.1", port_d))
        .await
        .unwrap();
    open.write_all(&[5, 1, 0]).await.unwrap();
    open.read_exact(&mut [0; 2]).await.unwrap();
    let live = pipeline.status().live_revision;
    let r = apply(&pipeline, socks(port_a), "cut off", live, None).await;
    assert_eq!(r.outcome, ApplyOutcome::Applied, "{r:?}");
    assert!(!socks_answers(port_d));
    let mut ends = async |within| {
        let read = open.read_u8();
        tokio::time::timeout(Duration::from_secs(within), read).await
    };
    assert!(ends(1).await.is_err(), "shoes ended it by itself");
    let door = Door {
        inbound: name.to_owned(),
        scope: None,
        key: "0123456789abcdef.89abcdef".into(),
    };
    let (running, names) = tokio::sync::watch::channel(HashSet::from([door]));
    tokio::spawn(shoes_admin::cutoff::keep_out(
        names,
        controller_at(controller),
        Default::default(),
    ));
    assert!(ends(1).await.is_err(), "it still runs");
    running.send_replace(HashSet::new());
    ends(5).await.expect("the hub didn't end it").unwrap_err();

    sup.shutdown().await;
}

/// Gives every TLS or QUIC identity a preset leaves for the operator the test
/// certificate: `quic_settings`, `default_tls_target` and each `tls_targets`
/// value that has neither `cert` nor `certificate_source`.
fn fill_identity(v: &mut serde_json::Value, cert: &str, key: &str) {
    let Some(map) = v.as_object_mut() else { return };
    let needs = |o: &serde_json::Map<String, serde_json::Value>| {
        !o.contains_key("cert") && !o.contains_key("certificate_source")
    };
    for k in ["quic_settings", "default_tls_target"] {
        if let Some(o) = map.get_mut(k).and_then(|x| x.as_object_mut())
            && needs(o)
        {
            o.insert("cert".into(), cert.into());
            o.insert("key".into(), key.into());
        }
    }
    if let Some(targets) = map.get_mut("tls_targets").and_then(|x| x.as_object_mut()) {
        for o in targets.values_mut().filter_map(|x| x.as_object_mut()) {
            if needs(o) {
                o.insert("cert".into(), cert.into());
                o.insert("key".into(), key.into());
            }
        }
    }
    for child in map.values_mut() {
        fill_identity(child, cert, key);
    }
}

/// The `main.yaml` every fixture check runs with: the controller entry only.
fn write_main(dir: &std::path::Path) -> PathBuf {
    let main = dir.join("main.yaml");
    std::fs::write(
        &main,
        "- clash_api_address: \"127.0.0.1:19090\"\n  secret: \"e2e-secret\"\n",
    )
    .unwrap();
    main
}

struct Check {
    ok: bool,
    /// shoes' stderr, then its stdout.
    output: String,
    rendered: String,
}

/// `shoes check` on `main` and the entries, rendered as the hub renders panel rows.
fn shoes_check(
    bin: &OsString,
    dir: &std::path::Path,
    main: &std::path::Path,
    entries: Vec<serde_json::Value>,
) -> Check {
    let rows: Vec<ManagedEntry> = entries
        .into_iter()
        .enumerate()
        .map(|(i, entry)| ManagedEntry {
            user_ports: None,
            users: None,
            id: u32::try_from(i).unwrap() + 1,
            enabled: true,
            note: String::new(),
            entry,
        })
        .collect();
    let rendered = render_managed(&rows);
    let panel = dir.join("panel.shoes.yaml");
    std::fs::write(&panel, &rendered).unwrap();
    let out = std::process::Command::new(bin)
        .arg("check")
        .arg(main)
        .arg(&panel)
        .current_dir(dir)
        .output()
        .unwrap();
    Check {
        ok: out.status.success(),
        output: format!(
            "{}{}",
            String::from_utf8_lossy(&out.stderr),
            String::from_utf8_lossy(&out.stdout)
        ),
        rendered,
    }
}

/// The JSON files in `tests/fixtures/<name>`, sorted.
fn fixture_files(name: &str) -> Vec<PathBuf> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name);
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();
    files
}

fn read_json(file: &std::path::Path) -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap()
}

/// A self-signed certificate's files in `dir`: the certificate, the key.
fn identity(dir: &std::path::Path) -> (String, String) {
    let rcgen::CertifiedKey { cert, signing_key } =
        rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let (cert_path, key_path) = (dir.join("test.crt"), dir.join("test.key"));
    std::fs::write(&cert_path, cert.pem()).unwrap();
    std::fs::write(&key_path, signing_key.serialize_pem()).unwrap();
    let path = |p: PathBuf| p.to_str().unwrap().to_owned();
    (path(cert_path), path(key_path))
}

/// Each panel preset (written by frontend/src/forms/__tests__/presets.spec.ts)
/// rendered as a managed row passes the pinned `shoes check`.
#[test]
fn presets_pass_shoes_check() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let files = fixture_files("presets");
    assert_eq!(
        files.len(),
        9,
        "expected spec 27's eight presets and AmneziaWG"
    );

    let dir = tempfile::tempdir().unwrap();
    let (cert, key) = identity(dir.path());
    let main = write_main(dir.path());

    let mut failures = vec![];
    for file in &files {
        let mut entry = read_json(file);
        fill_identity(&mut entry, &cert, &key);
        add_wireguard_client(&mut entry);
        let check = shoes_check(&bin, dir.path(), &main, vec![entry]);
        if !check.ok {
            failures.push(format!(
                "{}: {}\n{}",
                file.display(),
                check.output,
                check.rendered
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}

/// Gives a WireGuard preset the client it starts without: shoes refuses a server of none.
fn add_wireguard_client(entry: &mut serde_json::Value) {
    if entry["protocol"]["type"] == "wireguard" {
        entry["protocol"]["peers"] = serde_json::json!([{
            "public_key": "ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA=",
            "allowed_ips": ["10.77.0.2/32"],
        }]);
    }
}

/// The hub's generated AmneziaWG sets pass the pinned `shoes check` (spec 32, stage 1).
#[test]
fn generated_amnezia_sets_pass_shoes_check() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let main = write_main(dir.path());
    let mut entry = read_json(
        &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/presets/amneziawg.json"),
    );
    add_wireguard_client(&mut entry);
    for version in [AmneziaVersion::V2_0, AmneziaVersion::V3_1] {
        for _ in 0..20 {
            entry["protocol"]["amnezia"] = serde_json::to_value(generate(version)).unwrap();
            let check = shoes_check(&bin, dir.path(), &main, vec![entry.clone()]);
            assert!(check.ok, "{}\n{}", check.output, check.rendered);
        }
    }
}

/// Users of a shared AmneziaWG listener (spec 31): the hub's keys and
/// addresses beside the listener's own client, some of them off.
#[tokio::test]
async fn users_of_a_shared_listener_pass_shoes_check() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let main = write_main(dir.path());
    let mut entry = read_json(
        &PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/presets/amneziawg.json"),
    );
    add_wireguard_client(&mut entry);
    let row = ManagedEntry {
        user_ports: None,
        users: Some("t".into()),
        id: 1,
        enabled: true,
        note: String::new(),
        entry,
    };
    let db = Db::open_in_memory().unwrap();
    for n in 0..20 {
        let user = users::User {
            id: users::new_id(),
            name: format!("user {n}"),
            note: String::new(),
            disabled: (n % 5 == 0).then_some(users::Disabled::Admin),
            expires_at: None,
            created_at: 0,
            access: None,
            quota: None,
        };
        assert!(users::add(&db, user).await.unwrap());
    }
    let rows = [row];
    users::grant_missing(&db, &rows).await.unwrap();
    let grants = users::access(&db).await.unwrap();
    let full = users::with_users(&rows, &grants);
    let peers = full[0].entry["protocol"]["peers"].as_array().unwrap();
    assert_eq!(peers.len(), 1 + 16);
    let check = shoes_check(&bin, dir.path(), &main, vec![full[0].entry.clone()]);
    assert!(check.ok, "{}\n{}", check.output, check.rendered);
}

/// Every preset but AmneziaWG shared with two users: their copies run together.
#[tokio::test]
async fn users_of_every_preset_pass_shoes_check() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let main = write_main(dir.path());
    let (cert, key) = identity(dir.path());
    let db = Db::open_in_memory().unwrap();
    for name in ["anna", "boris"] {
        let user = users::User {
            id: users::new_id(),
            name: name.into(),
            note: String::new(),
            disabled: None,
            expires_at: None,
            created_at: 0,
            access: None,
            quota: None,
        };
        assert!(users::add(&db, user).await.unwrap());
    }
    let rows: Vec<ManagedEntry> = fixture_files("presets")
        .iter()
        .filter(|f| !f.ends_with("amneziawg.json"))
        .enumerate()
        .map(|(i, f)| {
            let mut entry = read_json(f);
            fill_identity(&mut entry, &cert, &key);
            let first = 30000 + 10 * i as u16;
            ManagedEntry {
                users: Some(format!("t{i}")),
                user_ports: Some(UserPorts {
                    first,
                    last: first + 9,
                }),
                id: i as u32 + 1,
                enabled: true,
                note: String::new(),
                entry,
            }
        })
        .collect();
    assert_eq!(rows.len(), 8);
    users::grant_missing(&db, &rows).await.unwrap();
    let full = users::with_users(&rows, &users::access(&db).await.unwrap());
    let on: Vec<_> = full.into_iter().filter(|r| r.enabled).collect();
    assert_eq!(on.len(), 16);
    let entries = on.into_iter().map(|r| r.entry).collect();
    let check = shoes_check(&bin, dir.path(), &main, entries);
    assert!(check.ok, "{}\n{}", check.output, check.rendered);
}

/// Opens a WebSocket at `path` of a listener on `port`; `None` if there is
/// none there.
async fn upgraded(port: u16, path: &str) -> Option<tokio::net::TcpStream> {
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    let ask = format!(
        "GET {path} HTTP/1.1\r\nHost: a.example\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
         Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
    );
    s.write_all(ask.as_bytes()).await.unwrap();
    let mut answer = Vec::new();
    while !answer.ends_with(b"\r\n\r\n") {
        answer.push(s.read_u8().await.ok()?);
    }
    answer.starts_with(b"HTTP/1.1 101").then_some(s)
}

/// Users with a path each of one listener: shoes lets in only them, and ends
/// what one's path accepted without the others' (the fork, from 0.3.8-4).
#[tokio::test]
async fn one_path_is_cut_off_with_real_shoes() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let (sup, controller) = start(Path::new(&bin), dir.path(), "[]\n").await;
    let db = Db::open_in_memory().unwrap();
    let deps = PipelineDeps {
        db: db.clone(),
        supervisor: sup.clone(),
        shoes_bin: PathBuf::from(bin),
        config_dir: dir.path().to_path_buf(),
    };
    let timing = PipelineTiming::production(Duration::ZERO);
    let pipeline = Pipeline::start(deps, timing).await.unwrap();
    let mut people = Vec::new();
    for name in ["anna", "boris"] {
        let user = users::User {
            id: users::new_id(),
            name: name.into(),
            note: String::new(),
            disabled: None,
            expires_at: None,
            created_at: 0,
            access: None,
            quota: None,
        };
        assert!(users::add(&db, user.clone()).await.unwrap());
        people.push(user);
    }
    let port = free_port();
    let row = ManagedEntry {
        users: Some(users::new_id()),
        user_ports: None,
        id: 1,
        enabled: true,
        note: String::new(),
        entry: serde_json::json!({
            "name": "a/b c",
            "address": format!("127.0.0.1:{port}"),
            "protocol": { "type": "websocket", "targets": {
                "matching_path": "/in",
                "protocol": { "type": "vless", "user_id": users::new_id() } } },
        }),
    };
    let request = ApplyRequest {
        custom_yaml: String::new(),
        message: "paths".into(),
        actor: "admin".into(),
        expected_live: None,
        urgency: Urgency::Now,
        restored_from: None,
        managed: Some(vec![row]),
    };
    let r = pipeline.apply(request).await.unwrap();
    assert_eq!(r.outcome, ApplyOutcome::Applied, "{r:?}");
    tokio::spawn(shoes_admin::cutoff::keep_out(
        pipeline.doors(),
        controller_at(controller),
        Default::default(),
    ));
    let mut doors: Vec<_> = pipeline.doors().borrow().iter().cloned().collect();
    doors.sort_by(|a, b| a.scope.cmp(&b.scope));
    let [anna, boris] = [0, 1].map(|n| format!("/in/{}", doors[n].key));
    let mut a = upgraded(port, &anna).await.unwrap();
    let mut b = upgraded(port, &boris).await.unwrap();
    for path in ["/in", "/in/", "/", "unused-0"] {
        assert!(upgraded(port, path).await.is_none(), "{path}");
    }

    let off = users::User {
        disabled: Some(users::Disabled::Admin),
        ..people.remove(0)
    };
    users::update(&db, off).await.unwrap();
    pipeline.sync_users(Urgency::Now);
    let ends = async |s: &mut tokio::net::TcpStream, secs| {
        tokio::time::timeout(Duration::from_secs(secs), s.read_u8())
            .await
            .is_ok()
    };
    assert!(ends(&mut a, 10).await, "the hub didn't end it");
    assert!(!ends(&mut b, 1).await, "another user's ended");
    assert!(upgraded(port, &anna).await.is_none());
    for path in ["unused-0", "/unused-0"] {
        assert!(upgraded(port, path).await.is_none(), "{path}");
    }
    assert!(upgraded(port, &boris).await.is_some());
    sup.shutdown().await;
}

/// Exits, groups and routing modes the panel's forms build (`exit-fixtures.spec.ts` writes
/// them): each fixture is a list of entries rendered after the controller entry.
#[test]
fn exits_pass_shoes_check() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let files = fixture_files("exits");
    assert_eq!(
        files.len(),
        30,
        "expected three group types, the wrapped members (group-chains), two routing modes, 19 client protocols, WebSocket early data, AmneziaWG and Phobos exits and guarded and imported WireGuard listeners"
    );
    let dir = tempfile::tempdir().unwrap();
    let main = write_main(dir.path());
    let mut failures = vec![];
    for file in &files {
        let serde_json::Value::Array(entries) = read_json(file) else {
            panic!("{}: not a list of entries", file.display());
        };
        let check = shoes_check(&bin, dir.path(), &main, entries);
        if !check.ok {
            failures.push(format!(
                "{}: {}\n{}",
                file.display(),
                check.output,
                check.rendered
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}

/// Each case the panel's exit rules refuse is refused by shoes too, for the same reason:
/// `{ "entries": [...], "expect": "<substring of shoes' error>" }`.
#[test]
fn exit_refusals_match_shoes() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let files = fixture_files("exits-refused");
    assert_eq!(
        files.len(),
        33,
        "expected the 33 refused exit cases (the reserved names, shoes 0.3.7's member rules, the native QUIC, WebSocket early data and AmneziaWG ones among them)"
    );
    let dir = tempfile::tempdir().unwrap();
    let main = write_main(dir.path());
    let mut failures = vec![];
    for file in &files {
        let fixture = read_json(file);
        let entries = fixture["entries"].as_array().unwrap().clone();
        let expect = fixture["expect"].as_str().unwrap();
        let check = shoes_check(&bin, dir.path(), &main, entries);
        if check.ok {
            failures.push(format!("{}: accepted\n{}", file.display(), check.rendered));
        } else if !check.output.contains(expect) {
            failures.push(format!(
                "{}: refused without {expect:?}: {}\n{}",
                file.display(),
                check.output,
                check.rendered
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}

/// A directory to run the stage 4 fixtures in: the controller entry, the rule-set files under
/// `files/` (as `tests/fixtures/stage4/files/` holds them) and a throwaway certificate and key
/// as `test.crt` and `test.key`, so every relative path a fixture names resolves in it. Returns
/// the certificate's PEM text, which replaces a PEM `data` of `TEST_CERT_PEM`.
fn stage4_dir(dir: &std::path::Path) -> (PathBuf, String) {
    let main = write_main(dir);
    let src = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/stage4/files");
    let files = dir.join("files");
    std::fs::create_dir(&files).unwrap();
    for name in ["ads.srs", "geosite.dat"] {
        std::fs::copy(src.join(name), files.join(name)).unwrap();
    }
    let rcgen::CertifiedKey { cert, signing_key } =
        rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    std::fs::write(dir.join("test.crt"), cert.pem()).unwrap();
    std::fs::write(dir.join("test.key"), signing_key.serialize_pem()).unwrap();
    (main, cert.pem())
}

/// Replaces every `"data": "TEST_CERT_PEM"` with the test certificate's text.
fn fill_pem_data(v: &mut serde_json::Value, pem: &str) {
    match v {
        serde_json::Value::Object(map) => {
            if map.get("data").and_then(|d| d.as_str()) == Some("TEST_CERT_PEM") {
                map.insert("data".into(), pem.into());
            }
            map.values_mut().for_each(|x| fill_pem_data(x, pem));
        }
        serde_json::Value::Array(list) => list.iter_mut().for_each(|x| fill_pem_data(x, pem)),
        _ => {}
    }
}

/// Stage 4's entries as the panel's forms write them (`stage4-fixtures.spec.ts`): rule groups
/// through an exit and a chain, rule-set files, a DNS group per protocol (composition, a
/// bootstrap, fake IP, the presets), files and ACME certificate sources, PEMs, limits and the
/// cache. The paths are relative, so they resolve against the config dir shoes runs in.
#[test]
fn stage4_passes_shoes_check() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let files = fixture_files("stage4");
    assert_eq!(
        files.len(),
        30,
        "expected the 30 stage 4 fixtures (spec 28 B1's traffic conditions, B2's hosts, B3's NTP and rule cache, B4's default DNS and B10's nested conditions among them)"
    );
    let dir = tempfile::tempdir().unwrap();
    let (main, pem) = stage4_dir(dir.path());
    let mut failures = vec![];
    for file in &files {
        let mut value = read_json(file);
        fill_pem_data(&mut value, &pem);
        let serde_json::Value::Array(entries) = value else {
            panic!("{}: not a list of entries", file.display());
        };
        let check = shoes_check(&bin, dir.path(), &main, entries);
        if !check.ok {
            failures.push(format!(
                "{}: {}\n{}",
                file.display(),
                check.output,
                check.rendered
            ));
        }
    }
    // `shoes check` contacts no ACME CA and creates no state_dir (certificates/acme.rs:479-485).
    assert!(
        !dir.path().join("acme").exists(),
        "shoes check made a state_dir"
    );
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}

/// Each case stage 4's field rules refuse is refused by shoes too, for the same reason:
/// `{ "entries": [...], "expect": "<substring of shoes' error>" }`. A fixture with `hub` is
/// one the hub's name check refuses before shoes (its message holds that substring).
#[test]
fn stage4_refusals_match_shoes() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let files = fixture_files("stage4-refused");
    assert_eq!(
        files.len(),
        90,
        "expected the 71 refused cases of stage 4 (spec 28's rule-set groups, DNS chain and global settings among them), stage 5's Vision one, spec 28 B1's two traffic conditions, B2's four hosts cases, B3's six NTP and rule cache cases, B4's unknown default DNS group, B10's emptied all and not and B11's three remote sources"
    );
    let dir = tempfile::tempdir().unwrap();
    let (main, pem) = stage4_dir(dir.path());
    let mut failures = vec![];
    for file in &files {
        let mut fixture = read_json(file);
        fill_pem_data(&mut fixture, &pem);
        let entries = fixture["entries"].as_array().unwrap().clone();
        let expect = fixture["expect"].as_str().unwrap();
        if let Some(hub) = fixture["hub"].as_str() {
            let rows: Vec<ManagedEntry> = entries
                .iter()
                .enumerate()
                .map(|(i, entry)| ManagedEntry {
                    user_ports: None,
                    users: None,
                    id: u32::try_from(i).unwrap() + 1,
                    enabled: true,
                    note: String::new(),
                    entry: entry.clone(),
                })
                .collect();
            let clashes = name_clashes(&rows, "", "");
            if !clashes.iter().any(|p| p.message.contains(hub)) {
                failures.push(format!(
                    "{}: the hub's name check gave {clashes:?}, not {hub:?}",
                    file.display()
                ));
            }
        }
        let check = shoes_check(&bin, dir.path(), &main, entries);
        if check.ok {
            failures.push(format!("{}: accepted\n{}", file.display(), check.rendered));
        } else if !check.output.contains(expect) {
            failures.push(format!(
                "{}: refused without {expect:?}: {}\n{}",
                file.display(),
                check.output,
                check.rendered
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}

/// Serves `body` to every request on a loopback port, as plain HTTP.
fn serve_list(body: &'static str) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf);
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    port
}

/// Spec 28 B11 against the pinned shoes: a remote rule source with no cached
/// copy fails `shoes check`, passes the stub check, applies once shoes has
/// downloaded it, and is cached; one shoes can't download rolls back.
#[tokio::test]
async fn remote_rule_source_with_real_shoes() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let bin = PathBuf::from(bin);
    let tmp = tempfile::tempdir().unwrap();
    // shoes refuses a cache folder behind a symlink, as macOS's /var is.
    let dir = tmp.path().canonicalize().unwrap();
    let main = dir.join("main.yaml");
    std::fs::write(
        &main,
        format!(
            "- clash_api_address: \"127.0.0.1:{}\"\n  secret: \"e2e-secret\"\n",
            free_port()
        ),
    )
    .unwrap();
    let panel = dir.join("panel.shoes.yaml");
    std::fs::write(&panel, "[]\n").unwrap();
    let cache = dir.join("rule-cache");

    let sup = Supervisor::start_with_timing(
        bin.clone(),
        vec![
            OsString::from("--no-reload"),
            main.into_os_string(),
            panel.clone().into_os_string(),
        ],
        dir.clone(),
        SupervisorTiming::production(),
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    while sup.status().state != ShoesState::Ready {
        assert!(Instant::now() < deadline, "not ready: {:?}", sup.status());
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let pipeline = Pipeline::start(
        PipelineDeps {
            db: Db::open_in_memory().unwrap(),
            supervisor: sup.clone(),
            shoes_bin: bin,
            config_dir: dir.clone(),
        },
        PipelineTiming::production(Duration::ZERO),
    )
    .await
    .unwrap();

    let row = |id: u32, entry: serde_json::Value| ManagedEntry {
        user_ports: None,
        users: None,
        id,
        enabled: true,
        note: String::new(),
        entry,
    };
    let source = |port: u16| {
        serde_json::json!({
            "url": format!("http://127.0.0.1:{port}/list.txt"),
            "format": "mihomo_text",
            "behavior": "domain",
            "download": {"client_chain": "direct", "bootstrap_url": "system"},
        })
    };
    let listener = row(
        3,
        serde_json::json!({
            "address": format!("127.0.0.1:{}", free_port()),
            "protocol": {"type": "socks"},
            "rules": [
                {"masks": {"rule_source_group": "lists"}, "action": "block"},
                {"masks": "0.0.0.0/0", "action": "allow"},
            ],
        }),
    );
    let settings = row(
        1,
        serde_json::json!({"global_settings": {"rule_cache_dir": cache.to_string_lossy()}}),
    );
    let apply_rows = async |rows: Vec<ManagedEntry>, live: Option<i64>| {
        pipeline
            .apply(ApplyRequest {
                custom_yaml: String::new(),
                message: "e2e".into(),
                actor: "e2e".into(),
                expected_live: live,
                urgency: Urgency::Now,
                restored_from: None,
                managed: Some(rows),
            })
            .await
            .unwrap_or_else(|e| panic!("apply failed: {e}"))
    };

    // 1. The cache folder first: its own apply, a restart.
    let r = apply_rows(vec![settings.clone()], None).await;
    assert_eq!(r.outcome, ApplyOutcome::Applied, "{r:?}");
    let rev_1 = r.revision.unwrap().id;

    // 2. A source shoes can download: checked through the stub, applied
    // after the download, and cached.
    let port = serve_list("+.blocked.example\n");
    let group = |sources: Vec<serde_json::Value>| {
        row(
            2,
            serde_json::json!({"rule_source_group": "lists", "rules": sources}),
        )
    };
    let rows = vec![
        settings.clone(),
        group(vec![source(port)]),
        listener.clone(),
    ];
    let check = pipeline.check("", Some(rows.clone())).await.unwrap();
    assert!(check.ok, "{check:?}");
    assert!(check.impact.unwrap().downloads);
    let r = apply_rows(rows.clone(), Some(rev_1)).await;
    assert_eq!(r.outcome, ApplyOutcome::Applied, "{r:?}");
    let rev_2 = r.revision.unwrap().id;
    let cached = std::fs::read_dir(&cache)
        .unwrap()
        .filter_map(|e| e.ok())
        .any(|e| e.file_name().to_string_lossy().ends_with(".rules"));
    assert!(cached, "no cached rules in {}", cache.display());
    let check = pipeline
        .check("# again\n", Some(rows.clone()))
        .await
        .unwrap();
    assert!(check.ok && !check.impact.unwrap().downloads, "cached now");
    let live = std::fs::read_to_string(&panel).unwrap();

    // 3. A second source nothing serves: the stub check passes, shoes
    // refuses the reload, and the file goes back.
    let dead = free_port();
    let rows = vec![settings, group(vec![source(port), source(dead)]), listener];
    let check = pipeline.check("", Some(rows.clone())).await.unwrap();
    assert!(check.ok && check.impact.unwrap().downloads, "stub check");
    let r = apply_rows(rows, Some(rev_2)).await;
    assert_eq!(r.outcome, ApplyOutcome::Rejected, "{r:?}");
    let message = r.shoes_message.unwrap();
    assert!(message.contains("rule bootstrap"), "{message}");
    assert_eq!(std::fs::read_to_string(&panel).unwrap(), live);
    assert_eq!(sup.status().state, ShoesState::Ready);

    sup.shutdown().await;
}
