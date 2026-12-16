//! Spec 36 with a real shoes. Stage 2, through the hub: a certificate that
//! expired stops only its own listener, and the log level changes while
//! connections go on. Stage 3: how shoes stopped, and what it wrote before.
//! Needs `SHOES_BIN` (the pinned release); without it the test skips.
mod common;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use common::{Ctx, Req, ctx_shoes, get, login, post, put, text};
use serde_json::{Value, json};
use shoes_admin::supervisor::ShoesState;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const ENTRIES: &str = "/abc123/api/v1/entries";
const USERS: &str = "/abc123/api/v1/users";
const LEVEL: &str = "/abc123/api/v1/settings/log-level";

fn free() -> SocketAddr {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    l.local_addr().unwrap()
}

async fn send(c: &Ctx, t: &str, req: Req) -> Value {
    let r = req.cookie(t).send(&c.app).await;
    let status = r.status();
    let body = text(r).await;
    assert!(status.is_success(), "{status}: {body}");
    serde_json::from_str(&body).unwrap()
}

async fn add(c: &Ctx, t: &str, entry: Value, rev: i64) -> i64 {
    let req = post(ENTRIES, &json!({ "entry": entry }).to_string());
    let v = send(c, t, req.header("if-match", &format!("\"{rev}\""))).await;
    assert_eq!(v["outcome"], "applied", "{v}");
    v["revision"]["id"].as_i64().unwrap()
}

async fn ready(c: &Ctx, not: Option<u32>) -> Option<u32> {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let status = c.supervisor.status();
        if status.state == ShoesState::Ready && status.pid != not {
            return status.pid;
        }
        assert!(Instant::now() < deadline, "{status:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Whether something accepts there, once it's as `expected` or after 5 s.
async fn accepts(at: SocketAddr, expected: bool) -> bool {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let open = TcpStream::connect(at).await.is_ok();
        if open == expected || Instant::now() > deadline {
            return open;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn echo() -> SocketAddr {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = l.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((mut s, _)) = l.accept().await {
            tokio::spawn(async move {
                let (mut r, mut w) = s.split();
                tokio::io::copy(&mut r, &mut w).await
            });
        }
    });
    at
}

/// A connection to `target` through the SOCKS listener at `proxy`.
async fn through(proxy: SocketAddr, target: SocketAddr) -> TcpStream {
    let mut s = TcpStream::connect(proxy).await.unwrap();
    s.write_all(&[5, 1, 0]).await.unwrap();
    s.read_exact(&mut [0; 2]).await.unwrap();
    let [hi, lo] = target.port().to_be_bytes();
    let connect = [5, 1, 0, 1, 127, 0, 0, 1, hi, lo];
    s.write_all(&connect).await.unwrap();
    let mut reply = [0; 10];
    s.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], 0);
    s
}

async fn echoes(s: &mut TcpStream) {
    s.write_all(b"ping").await.unwrap();
    let mut back = [0; 4];
    s.read_exact(&mut back).await.unwrap();
    assert_eq!(&back, b"ping");
}

#[tokio::test]
async fn an_expired_certificate_and_the_log_level() {
    let Some(shoes) = std::env::var_os("SHOES_BIN").map(PathBuf::from) else {
        eprintln!("SHOES_BIN not set; skipping");
        return;
    };
    let c = ctx_shoes(shoes, free()).await;
    ready(&c, None).await;
    let t = login(&c).await;

    let key = rcgen::KeyPair::generate().unwrap();
    let write = |until| {
        let mut params = rcgen::CertificateParams::new(vec!["proxy.example.com".into()]).unwrap();
        params.not_before = rcgen::date_time_ymd(2020, 1, 1);
        params.not_after = rcgen::date_time_ymd(until, 1, 1);
        let cert = params.self_signed(&key).unwrap();
        std::fs::write(c._dir.path().join("cert.pem"), cert.pem()).unwrap();
    };
    write(2021);
    std::fs::write(c._dir.path().join("key.pem"), key.serialize_pem()).unwrap();

    // A listener with an expired certificate, then one with nothing of it,
    // then a user with a port of their own.
    let (tls, socks, shared, theirs) = (free(), free(), free(), free());
    let entry = json!({ "name": "tls", "address": tls.to_string(), "protocol": {
        "type": "tls", "default_tls_target": { "cert": "cert.pem", "key": "key.pem", "protocol": { "type": "socks" } } } });
    let rev = add(&c, &t, entry, 0).await;
    let entry =
        json!({ "name": "socks", "address": socks.to_string(), "protocol": { "type": "socks" } });
    let rev = add(&c, &t, entry, rev).await;
    let target = echo().await;
    let mut open = through(socks, target).await;
    echoes(&mut open).await;
    let entry = json!({ "name": "ss", "address": shared.to_string(), "protocol": {
        "type": "shadowsocks", "cipher": "aes-256-gcm", "password": "for nobody in particular" } });
    let rev = add(&c, &t, entry, rev).await;
    let ports = json!({ "first": theirs.port(), "last": theirs.port() });
    let sharing = json!({ "shared": true, "ports": ports }).to_string();
    let req = post("/abc123/api/v1/entries/3/users", &sharing);
    send(&c, &t, req.header("if-match", &format!("\"{rev}\""))).await;
    let anna = send(&c, &t, post(USERS, r#"{"name":"Anna"}"#)).await;
    assert!(accepts(theirs, true).await, "a user with a port");
    let body = json!({ "name": "Anna", "enabled": false }).to_string();
    let at = format!("{USERS}/{}", anna["id"].as_str().unwrap());
    send(&c, &t, put(Box::leak(at.into_boxed_str()), &body)).await;
    assert!(!accepts(theirs, false).await, "someone who was cut off");

    // The log level, under an open connection.
    let pid = c.supervisor.status().pid;
    let v = send(&c, &t, put(LEVEL, r#"{"level":"info"}"#)).await;
    assert_eq!(
        v,
        json!({ "level": "info", "from": "panel", "pending": null })
    );
    echoes(&mut open).await;
    assert_eq!(c.supervisor.status().pid, pid);

    // shoes starts again after a crash, with that level.
    let mut kill = std::process::Command::new("kill");
    kill.args(["-9", &pid.unwrap().to_string()]);
    assert!(kill.status().unwrap().success());
    ready(&c, pid).await;
    echoes(&mut through(socks, target).await).await;
    let v = send(&c, &t, get(LEVEL)).await;
    assert_eq!((&v["level"], &v["pending"]), (&json!("info"), &Value::Null));

    // How it stopped is told once it runs again, with what it wrote before.
    let v = send(&c, &t, get("/abc123/api/v1/status")).await;
    let exit = &v["shoes"]["last_exit"];
    assert_eq!((&exit["signal"], &exit["last_day"]), (&json!(9), &json!(1)));
    let v = send(&c, &t, get("/abc123/api/v1/logs/recent")).await;
    let lines = v["lines"].as_array().unwrap();
    let starts: Vec<_> = (0..lines.len())
        .filter(|i| lines[*i]["kind"] == "started")
        .collect();
    assert_eq!(starts.len(), 2, "{v}");
    // The expired certificate, as shoes' logger has it, before the stop.
    assert!(
        lines[..starts[1]].iter().any(|l| l["level"] == "error"
            && l["message"]
                .as_str()
                .unwrap()
                .starts_with("Certificate source")),
        "{v}"
    );

    // A renewed certificate is taken without an apply, and said to be.
    let rotated = "rotated";
    assert!(
        !c.supervisor
            .recent_lines()
            .iter()
            .any(|l| l.ends_with(rotated))
    );
    write(2400);
    let deadline = Instant::now() + Duration::from_secs(10);
    while !c
        .supervisor
        .recent_lines()
        .iter()
        .any(|l| l.ends_with(rotated))
    {
        assert!(
            Instant::now() < deadline,
            "{:?}",
            c.supervisor.recent_lines()
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    c.shutdown().await;
}
