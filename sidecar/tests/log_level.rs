//! How much shoes logs (spec 36, stage 2).

use std::ffi::OsString;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::http::StatusCode;
use axum::routing::get as route;
use axum::{Json, Router};
use serde_json::{Value, json};
use shoes_admin::log_level::{LogLevel, keep};
use shoes_admin::supervisor::{Supervisor, SupervisorTiming};

mod common;
use common::{Ctx, Req, ctx_with, get, login, post, put, text};

const SETTING: &str = "/abc123/api/v1/settings/log-level";

/// A controller with a level. `None` refuses to change it, as before
/// panel-0.3.8-5.
async fn controller(changes: bool) -> (SocketAddr, Arc<Mutex<String>>) {
    let level = Arc::new(Mutex::new("error".to_owned()));
    let (read, write) = (level.clone(), level.clone());
    let configs = route(move || async move {
        let level = read.lock().unwrap().clone();
        Json(json!({ "mode": "rule", "log-level": level }))
    })
    .patch(move |Json(body): Json<Value>| async move {
        if !changes {
            return StatusCode::NOT_IMPLEMENTED;
        }
        *write.lock().unwrap() = body["log-level"].as_str().unwrap().to_owned();
        StatusCode::NO_CONTENT
    });
    let app = Router::new().route("/configs", configs);
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    (addr, level)
}

async fn send(c: &Ctx, req: Req) -> (StatusCode, Value) {
    let r = req.send(&c.app).await;
    let status = r.status();
    let body = text(r).await;
    (status, serde_json::from_str(&body).unwrap_or(Value::Null))
}

async fn token(c: &Ctx, t: &str, scope: &str) -> String {
    let body = json!({ "name": scope, "scope": scope }).to_string();
    let (_, v) = send(c, post("/abc123/api/v1/tokens", &body).cookie(t)).await;
    format!("Bearer {}", v["token"].as_str().unwrap())
}

#[tokio::test]
async fn the_level_changes_at_once_and_is_kept() {
    let (addr, running) = controller(true).await;
    let c = ctx_with(false, addr).await;
    let (st, _) = send(&c, get(SETTING)).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let t = login(&c).await;
    let (st, v) = send(&c, get(SETTING).cookie(&t)).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["level"], "error");
    assert_ne!(v["from"], "panel");
    assert_eq!(v["pending"], Value::Null);
    assert_eq!(c.supervisor.log_level(), None);

    let pid = c.supervisor.status().pid;
    let (st, v) = send(&c, put(SETTING, r#"{"level":"info"}"#).cookie(&t)).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        v,
        json!({ "level": "info", "from": "panel", "pending": null })
    );
    assert_eq!(*running.lock().unwrap(), "info");
    assert_eq!(c.supervisor.log_level(), Some(LogLevel::Info));
    let stored = shoes_admin::settings::log_level(&c.db).await.unwrap();
    assert_eq!(stored, Some(LogLevel::Info));
    assert_eq!(c.supervisor.status().pid, pid, "no restart");

    // Only what a released shoes has messages of.
    for level in ["debug", "silent", "warn"] {
        let body = json!({ "level": level }).to_string();
        let (st, _) = send(&c, put(SETTING, &body).cookie(&t)).await;
        assert!(st.is_client_error(), "{level}: {st}");
    }

    // A read token sees it and can't change it.
    let (read, admin) = (token(&c, &t, "read").await, token(&c, &t, "admin").await);
    let (st, v) = send(&c, get(SETTING).header("authorization", &read)).await;
    assert_eq!((st, &v["level"]), (StatusCode::OK, &json!("info")));
    let change = put(SETTING, r#"{"level":"warning"}"#);
    let (st, _) = send(&c, change.header("authorization", &read)).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    assert_eq!(*running.lock().unwrap(), "info");
    let change = put(SETTING, r#"{"level":"warning"}"#);
    let (st, _) = send(&c, change.header("authorization", &admin)).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(*running.lock().unwrap(), "warning");

    let audited: Vec<(String, String)> =
        c.db.call(|db| {
            let sql = "SELECT actor, detail FROM audit_log WHERE action = 'log_level' ORDER BY id";
            let mut q = db.prepare(sql)?;
            q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
        })
        .await
        .unwrap();
    assert_eq!(audited[0], ("admin".into(), "info".into()));
    assert_eq!(audited[1].1, "warning");
    assert_eq!(audited.len(), 2);
    c.shutdown().await;
}

#[tokio::test]
async fn a_shoes_that_cannot_change_it_gets_it_at_its_next_start() {
    let (addr, running) = controller(false).await;
    let c = ctx_with(false, addr).await;
    let t = login(&c).await;
    let (st, v) = send(&c, put(SETTING, r#"{"level":"info"}"#).cookie(&t)).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(
        v,
        json!({ "level": "error", "from": "panel", "pending": "info" })
    );
    assert_eq!(*running.lock().unwrap(), "error");
    assert_eq!(c.supervisor.log_level(), Some(LogLevel::Info));
    c.shutdown().await;
}

#[tokio::test]
async fn every_start_has_the_level_and_one_set_meanwhile_follows() {
    let sh = |script: &str| {
        Supervisor::start_with_timing(
            "/bin/sh".into(),
            vec![OsString::from("-c"), OsString::from(script)],
            std::env::temp_dir(),
            SupervisorTiming::scaled(Duration::from_millis(20)),
        )
    };
    let sup = sh(r#"echo "level=$RUST_LOG"; echo "Servers ready"; exec sleep 1000"#);
    let until = async |what: &str| {
        for _ in 0..200 {
            if sup.recent_lines().iter().any(|l| l == what) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("no {what}: {:?}", sup.recent_lines());
    };
    until("Servers ready").await;
    sup.set_log_level(LogLevel::Warning);
    sup.restart_now();
    until("level=warn").await;
    sup.shutdown().await;

    // Chosen while shoes was starting with another.
    let (addr, running) = controller(true).await;
    let c = ctx_with(false, addr).await;
    let sup = sh(r#"sleep 0.5; echo "Servers ready"; exec sleep 1000"#);
    tokio::spawn(keep(sup.clone(), c.state.controller()));
    tokio::time::sleep(Duration::from_millis(100)).await;
    sup.set_log_level(LogLevel::Info);
    for _ in 0..100 {
        if *running.lock().unwrap() == "info" {
            sup.shutdown().await;
            c.shutdown().await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("never told");
}
