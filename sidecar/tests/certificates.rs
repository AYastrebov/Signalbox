//! The certificates' health (spec 36, stage 1) over HTTP.
mod common;

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::http::StatusCode;
use common::{Ctx, Req, ctx, get, login, post, put, text};
use serde_json::{Value, json};
use shoes_admin::certificates::keep;

const CERTIFICATES: &str = "/abc123/api/v1/certificates";
const STATUS: &str = "/abc123/api/v1/status";
const DAY: u64 = 86_400;

async fn send(c: &Ctx, req: Req) -> (StatusCode, Value) {
    let r = req.send(&c.app).await;
    let status = r.status();
    (
        status,
        serde_json::from_str(&text(r).await).unwrap_or(Value::Null),
    )
}

/// A certificate with `left` days to go, and its key, in one file.
fn write_certificate(c: &Ctx, file: &str, left: i64) -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let mut params = rcgen::CertificateParams::new(vec!["proxy.example.com".into()]).unwrap();
    let epoch = rcgen::date_time_ymd(1970, 1, 1);
    params.not_before = epoch + (now - Duration::from_secs(80 * DAY));
    let end = now.as_secs() as i64 + left * DAY as i64 + 60;
    params.not_after = epoch + Duration::from_secs(end as u64);
    let key = rcgen::KeyPair::generate().unwrap();
    let cert = params.self_signed(&key).unwrap();
    let key = key.serialize_pem();
    std::fs::write(c._dir.path().join(file), format!("{key}{}", cert.pem())).unwrap();
    key.lines().nth(1).unwrap().to_owned()
}

fn listener(name: &str, port: u16, cert: &str) -> String {
    let target = json!({ "cert": cert, "key": cert, "protocol": { "type": "socks" } });
    json!({ "entry": {
        "name": name, "address": format!("127.0.0.1:{port}"),
        "protocol": { "type": "tls", "tls_targets": { "proxy.example.com": target } }
    } })
    .to_string()
}

async fn add(c: &Ctx, t: &str, body: &str, rev: i64) -> i64 {
    let req = post("/abc123/api/v1/entries", body).cookie(t);
    let (st, v) = send(c, req.header("if-match", &format!("\"{rev}\""))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    v["revision"]["id"].as_i64().unwrap()
}

async fn token(c: &Ctx, t: &str, scope: &str) -> String {
    let body = json!({ "name": scope, "scope": scope }).to_string();
    let (st, v) = send(c, post("/abc123/api/v1/tokens", &body).cookie(t)).await;
    assert_eq!(st, StatusCode::CREATED);
    format!("Bearer {}", v["token"].as_str().unwrap())
}

fn watch(c: &Ctx) {
    tokio::spawn(keep(
        c.state.certificates.clone(),
        c.db.clone(),
        c.pipeline.clone(),
        common::SECRET.into(),
        c.supervisor.clone(),
    ));
}

/// `GET status`'s certificates once `ok` likes them.
async fn until(c: &Ctx, t: &str, ok: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..200 {
        let (_, v) = send(c, get(STATUS).cookie(t)).await;
        if ok(&v["certificates"]) {
            return v["certificates"].clone();
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("never");
}

#[tokio::test]
async fn certificates_say_until_when() {
    let c = ctx(false).await;
    let (st, _) = send(&c, get(CERTIFICATES)).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let t = login(&c).await;
    let (_, v) = send(&c, get(STATUS).cookie(&t)).await;
    assert!(v["certificates"].is_null(), "not looked yet");
    watch(&c);
    until(&c, &t, |v| v["soon"] == 0).await;

    let key = write_certificate(&c, "a.pem", 13);
    write_certificate(&c, "b.pem", 15);
    let rev = add(&c, &t, &listener("one", 1443, "a.pem"), 0).await;
    let rev = add(&c, &t, &listener("two", 1444, "b.pem"), rev).await;
    let soon = until(&c, &t, |v| v["soon"] == 1).await;
    assert_eq!(soon["expired"], 0);
    assert_eq!(soon["worst"]["name"], "proxy.example.com");
    assert_eq!(soon["worst"]["state"], "soon");

    let (st, v) = send(&c, get(CERTIFICATES).cookie(&t)).await;
    assert_eq!(st, StatusCode::OK);
    let list = v["certificates"].as_array().unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0]["kind"], "path");
    assert_eq!(list[0]["path"], "a.pem");
    assert_eq!(list[0]["state"], "soon");
    assert_eq!(list[0]["listeners"][0]["id"], 1);
    assert_eq!(list[0]["listeners"][0]["name"], "one");
    assert_eq!(list[1]["state"], "ok");
    // The key is in the same file.
    assert!(!v.to_string().contains(&key));
    assert!(!v.to_string().contains("PRIVATE"));

    // Expired beats soon; a call reads anew, and tells the status too.
    write_certificate(&c, "b.pem", -1);
    send(&c, get(CERTIFICATES).cookie(&t)).await;
    let v = until(&c, &t, |v| v["expired"] == 1).await;
    assert_eq!(v["worst"]["state"], "expired");
    assert!(rev > 0);
    c.shutdown().await;
}

#[tokio::test]
async fn a_check_tells_of_a_certificate_that_is_out_of_date() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let key = write_certificate(&c, "old.pem", -1);
    write_certificate(&c, "good.pem", 60);
    let check = async |body: &str| {
        let (st, v) = send(&c, post("/abc123/api/v1/entries/check", body).cookie(&t)).await;
        assert_eq!(st, StatusCode::OK, "{v}");
        assert_eq!(v["ok"], true, "{v}");
        v["certificates"].clone()
    };
    let old = check(&listener("one", 1443, "old.pem")).await;
    assert_eq!(old[0]["state"], "expired");
    assert_eq!(old[0]["names"], json!(["proxy.example.com"]));
    assert_eq!(old[0]["listeners"][0]["name"], "one");
    assert!(!old.to_string().contains(&key));
    assert_eq!(check(&listener("one", 1443, "good.pem")).await, json!([]));

    // Once it's there, only a change that touches it says so.
    let rev = add(&c, &t, &listener("one", 1443, "old.pem"), 0).await;
    assert!(rev > 0);
    assert_eq!(check(&listener("two", 1444, "good.pem")).await, json!([]));

    // And the YAML editor's check.
    let yaml = "- address: 127.0.0.1:1445\n  protocol:\n    type: tls\n    default_tls_target: { cert: old.pem, key: old.pem, protocol: { type: socks } }\n";
    let body = json!({ "custom_yaml": yaml }).to_string();
    let (st, v) = send(&c, post("/abc123/api/v1/config/check", &body).cookie(&t)).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["certificates"].as_array().unwrap().len(), 1, "{v}");
    c.shutdown().await;
}

#[tokio::test]
async fn a_failed_renewal_is_told_but_not_to_everyone() {
    let c = ctx(false).await;
    let t = login(&c).await;
    watch(&c);
    write_certificate(&c, "a.pem", 5);
    // Text in the YAML editor: what the fake logs comes with it.
    let dir = c._dir.path().display();
    let yaml = format!(
        "# fake: log [2026-12-15T16:47:27.432 ERROR shoes::certificates::runtime] Certificate source web update failed: certificate file '{dir}/a.pem' and private key file 'k': invalid or mismatched certificate/private key; retrying and retaining last good pair (expired certificates are not served)\n\
         - certificate_source: web\n  type: files\n  cert: '{dir}/a.pem'\n  key: k\n"
    );
    let body = json!({ "custom_yaml": yaml }).to_string();
    let req = put("/abc123/api/v1/config", &body).cookie(&t);
    let (st, v) = send(&c, req.header("if-match", "\"0\"")).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let v = until(&c, &t, |v| v["worst"]["reason"].is_string()).await;
    let reason = v["worst"]["reason"].as_str().unwrap();
    assert!(reason.ends_with("mismatched certificate/private key"));

    let (read, admin) = (token(&c, &t, "read").await, token(&c, &t, "admin").await);
    let (st, v) = send(&c, get(STATUS).header("authorization", &read)).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["certificates"]["soon"], 1);
    assert!(v["certificates"]["worst"]["reason"].is_null());
    let (_, v) = send(&c, get(STATUS).header("authorization", &admin)).await;
    assert!(v["certificates"]["worst"]["reason"].is_string());
    let (st, v) = send(&c, get(CERTIFICATES).header("authorization", &read)).await;
    assert_eq!(st, StatusCode::OK);
    let failure = &v["certificates"][0]["failure"];
    assert!(failure["at"].as_i64().unwrap() > 1_700_000_000);
    c.shutdown().await;
}
