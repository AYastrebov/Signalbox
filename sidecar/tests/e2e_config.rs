//! The apply pipeline against a real shoes. Needs `SHOES_BIN` (the pinned
//! v0.3.6); without it the test skips, like `tests/init.rs`.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use shoes_admin::db::Db;
use shoes_admin::panel_config::managed::{ManagedEntry, render_managed};
use shoes_admin::panel_config::pipeline::{
    ApplyRequest, DriftResolution, Pipeline, PipelineDeps, PipelineTiming, Urgency,
};
use shoes_admin::panel_config::{ApplyOutcome, ApplyResult};
use shoes_admin::supervisor::{ShoesState, Supervisor, SupervisorTiming};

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

#[tokio::test]
async fn config_pipeline_with_real_shoes() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let bin = PathBuf::from(bin);
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("main.yaml");
    let panel = dir.path().join("panel.shoes.yaml");
    let panel_path = panel.clone();
    std::fs::write(
        &main,
        format!(
            "- clash_api_address: \"127.0.0.1:{}\"\n  secret: \"e2e-secret\"\n",
            free_port()
        ),
    )
    .unwrap();
    std::fs::write(&panel, "[]\n").unwrap();

    let sup = Supervisor::start_with_timing(
        bin.clone(),
        vec![
            OsString::from("--no-reload"),
            main.into_os_string(),
            panel.into_os_string(),
        ],
        SupervisorTiming::production(),
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    while sup.status().state != ShoesState::Ready {
        assert!(
            Instant::now() < deadline,
            "shoes not ready: {:?}",
            sup.status()
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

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

/// Each panel preset (written by frontend/src/forms/__tests__/presets.spec.ts)
/// rendered as a managed row passes the pinned `shoes check`.
#[test]
fn presets_pass_shoes_check() {
    let Some(bin) = std::env::var_os("SHOES_BIN") else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let fixtures = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/presets");
    let mut files: Vec<PathBuf> = std::fs::read_dir(&fixtures)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();
    assert_eq!(files.len(), 8, "expected the eight stage 1 presets");

    let dir = tempfile::tempdir().unwrap();
    let rcgen::CertifiedKey { cert, signing_key } =
        rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let cert_path = dir.path().join("test.crt");
    let key_path = dir.path().join("test.key");
    std::fs::write(&cert_path, cert.pem()).unwrap();
    std::fs::write(&key_path, signing_key.serialize_pem()).unwrap();
    let main = dir.path().join("main.yaml");
    std::fs::write(
        &main,
        "- clash_api_address: \"127.0.0.1:19090\"\n  secret: \"e2e-secret\"\n",
    )
    .unwrap();

    let mut failures = vec![];
    for file in &files {
        let mut entry: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        fill_identity(
            &mut entry,
            cert_path.to_str().unwrap(),
            key_path.to_str().unwrap(),
        );
        let rendered = render_managed(&[ManagedEntry {
            id: 1,
            enabled: true,
            note: String::new(),
            entry,
        }]);
        let panel = dir.path().join("panel.shoes.yaml");
        std::fs::write(&panel, &rendered).unwrap();
        let out = std::process::Command::new(&bin)
            .arg("check")
            .arg(&main)
            .arg(&panel)
            .current_dir(dir.path())
            .output()
            .unwrap();
        if !out.status.success() {
            failures.push(format!(
                "{}: {}{}\n{rendered}",
                file.display(),
                String::from_utf8_lossy(&out.stderr),
                String::from_utf8_lossy(&out.stdout)
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}
