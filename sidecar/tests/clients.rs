//! WireGuard clients (spec 32, stage 2): made, applied, shown, renamed,
//! removed and brought back, and their keys kept where they belong.
mod common;

use axum::http::StatusCode;
use common::{Ctx, Req, ctx, get, login, post, put, text};
use serde_json::{Value, json};

const CLIENTS: &str = "/abc123/api/v1/wireguard-clients";
const ENTRIES: &str = "/abc123/api/v1/entries";
const ROW: &str = "/abc123/api/v1/entries/1";
const SHARE: &str = "/abc123/api/v1/entries/1/share";

fn preset() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/presets/amneziawg.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// Sends as the session; the status and the JSON body (`null` for none).
async fn send(c: &Ctx, t: &str, req: Req) -> (StatusCode, Value) {
    let r = req.cookie(t).send(&c.app).await;
    let status = r.status();
    let body = text(r).await;
    (status, serde_json::from_str(&body).unwrap_or(Value::Null))
}

async fn prepare(c: &Ctx, t: &str, body: Value) -> (StatusCode, Value) {
    send(c, t, post(CLIENTS, &body.to_string())).await
}

/// Puts `entry` in row 1 on top of revision `rev` (0: adds it); the new
/// revision.
async fn apply(c: &Ctx, t: &str, rev: i64, entry: &Value, message: &str) -> i64 {
    let body = json!({ "entry": entry, "message": message }).to_string();
    let req = match rev {
        0 => post(ENTRIES, &body),
        _ => put(ROW, &body),
    };
    let (st, v) = send(c, t, req.header("if-match", &format!("\"{rev}\""))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["outcome"], "applied", "{v}");
    v["revision"]["id"].as_i64().unwrap()
}

async fn clients(c: &Ctx, t: &str) -> Value {
    let (st, v) = send(c, t, get(CLIENTS)).await;
    assert_eq!(st, StatusCode::OK);
    v["listeners"][0]["clients"].clone()
}

async fn share(c: &Ctx, t: &str, client: Option<&str>) -> (StatusCode, Value) {
    let body = json!({ "host": "vpn.example.com", "client": client });
    send(c, t, post(SHARE, &body.to_string())).await
}

async fn token(c: &Ctx, t: &str, scope: &str) -> String {
    let body = json!({ "name": scope, "scope": scope }).to_string();
    let (st, v) = send(c, t, post("/abc123/api/v1/tokens", &body)).await;
    assert_eq!(st, StatusCode::CREATED);
    format!("Bearer {}", v["token"].as_str().unwrap())
}

#[tokio::test]
async fn a_client_from_the_preset_to_its_config() {
    let c = ctx(false).await;
    let t = login(&c).await;
    // The preset has no client, and shoes wouldn't run it: the first one is
    // made before the listener exists.
    let body = json!({ "entry": preset(), "name": " phone " });
    let (st, v) = prepare(&c, &t, body).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let key = v["public_key"].as_str().unwrap().to_owned();
    let entry = v["entry"].clone();
    let peers = entry["protocol"]["peers"].as_array().unwrap();
    assert_eq!(peers.len(), 1);
    assert_eq!(peers[0]["public_key"], json!(key));
    assert_eq!(peers[0]["allowed_ips"], json!(["10.77.0.2/32"]));
    assert!(peers[0]["pre_shared_key"].is_string());
    let rev = apply(&c, &t, 0, &entry, "").await;

    let (st, v) = prepare(&c, &t, json!({ "entry": entry, "name": "laptop" })).await;
    assert_eq!(st, StatusCode::OK);
    let laptop = v["public_key"].as_str().unwrap().to_owned();
    apply(&c, &t, rev, &v["entry"], "").await;
    assert_eq!(
        clients(&c, &t).await,
        json!([
            { "public_key": key, "name": "phone", "addresses": ["10.77.0.2/32"], "has_config": true },
            { "public_key": laptop, "name": "laptop", "addresses": ["10.77.0.3/32"], "has_config": true },
        ])
    );

    let (st, v) = share(&c, &t, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["configs"].as_array().unwrap().len(), 2);
    let (st, v) = share(&c, &t, Some(&laptop)).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["links"], json!([]));
    let [config] = &v["configs"].as_array().unwrap()[..] else {
        panic!("{v}")
    };
    assert_eq!(config["label"], "laptop");
    assert_eq!(config["filename"], "laptop.conf");
    let conf = config["text"].as_str().unwrap();
    assert!(conf.contains("\nAddress = 10.77.0.3/32\n"), "{conf}");
    assert!(conf.contains("\nEndpoint = vpn.example.com:20000\n"));
    // The config's private key is the one whose public key shoes was given.
    let private = conf
        .lines()
        .find_map(|l| l.strip_prefix("PrivateKey = "))
        .unwrap();
    let derived = shoes_admin::generate::wireguard_public(private).unwrap();
    assert_eq!(derived, laptop);
    let (st, _) = share(&c, &t, Some("nobody")).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    c.shutdown().await;
}

#[tokio::test]
async fn what_cant_be_a_client_is_refused() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let taken = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    let mut full = preset();
    full["protocol"]["addresses"] = json!(["10.0.0.1/30"]);
    full["protocol"]["peers"] = json!([{ "public_key": taken, "allowed_ips": ["10.0.0.2/32"] }]);
    let mut one = preset();
    one["protocol"]["peers"] = full["protocol"]["peers"].clone();
    let socks = json!({ "address": "127.0.0.1:1080", "protocol": { "type": "socks" } });
    for (entry, name, key, why) in [
        (preset(), " ", None, "a name"),
        (preset(), "x", Some("short"), "32 bytes"),
        (one, "x", Some(taken), "with this key"),
        (full, "x", None, "no free address"),
        (socks, "x", None, "Only a WireGuard"),
        (json!("text"), "x", None, "Only a WireGuard"),
    ] {
        let body = json!({ "entry": entry, "name": name, "public_key": key });
        let (st, v) = prepare(&c, &t, body).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{why}");
        assert!(v["message"].as_str().unwrap().contains(why), "{v}");
    }
    assert!(shoes_admin::clients::all(&c.db).await.unwrap().is_empty());
    c.shutdown().await;
}

#[tokio::test]
async fn a_listener_has_one_client_of_a_name() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let own = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    let refused = |(st, v): (StatusCode, Value)| {
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
        assert_eq!(v["message"], "The listener has a client called phone");
    };

    // A review given up keeps its record, not the name.
    let body = json!({ "entry": preset(), "name": "phone" });
    let (st, _) = prepare(&c, &t, body.clone()).await;
    assert_eq!(st, StatusCode::OK);
    let (st, phone) = prepare(&c, &t, body).await;
    assert_eq!(st, StatusCode::OK, "{phone}");

    // The entry's own peers count, applied or not.
    for key in [None, Some(own)] {
        let body = json!({ "entry": phone["entry"], "name": " Phone ", "public_key": key });
        refused(prepare(&c, &t, body).await);
    }
    let known = shoes_admin::clients::all(&c.db).await.unwrap();
    assert_eq!(known.len(), 2, "a refusal keeps no record");

    let body = json!({ "entry": phone["entry"], "name": "laptop" });
    let (st, laptop) = prepare(&c, &t, body).await;
    assert_eq!(st, StatusCode::OK);
    apply(&c, &t, 0, &laptop["entry"], "").await;

    let rename = |key: &Value, name: &str| {
        let body = json!({ "public_key": key, "name": name }).to_string();
        put(CLIENTS, &body)
    };
    refused(send(&c, &t, rename(&laptop["public_key"], "PHONE")).await);
    assert_eq!(clients(&c, &t).await[1]["name"], "laptop");
    // Its own name, in another case.
    let (st, _) = send(&c, &t, rename(&phone["public_key"], "Phone")).await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    // Another listener may have a client of the same name.
    let (st, _) = prepare(&c, &t, json!({ "entry": preset(), "name": "Phone" })).await;
    assert_eq!(st, StatusCode::OK);
    c.shutdown().await;
}

#[tokio::test]
async fn a_client_with_its_own_key_has_no_config() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let key = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    let body = json!({ "entry": preset(), "name": "router", "public_key": key });
    let (st, v) = prepare(&c, &t, body).await;
    assert_eq!(st, StatusCode::OK);
    let peer = &v["entry"]["protocol"]["peers"][0];
    assert_eq!(
        *peer,
        json!({ "public_key": key, "allowed_ips": ["10.77.0.2/32"] })
    );
    apply(&c, &t, 0, &v["entry"], "").await;
    assert_eq!(clients(&c, &t).await[0]["has_config"], json!(false));
    let (_, v) = share(&c, &t, Some(key)).await;
    assert_eq!(v["configs"], json!([]));
    assert_eq!(
        v["unsupported"],
        json!([{ "label": "router", "protocol": "wireguard", "reason": "client_key_unknown" }])
    );
    c.shutdown().await;
}

#[tokio::test]
async fn names_and_configs_survive_removing_restoring_and_yaml() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, a) = prepare(&c, &t, json!({ "entry": preset(), "name": "a" })).await;
    let (_, b) = prepare(&c, &t, json!({ "entry": a["entry"], "name": "b" })).await;
    let key = b["public_key"].as_str().unwrap().to_owned();
    let both = apply(&c, &t, 0, &b["entry"], "").await;

    let rename = |key: &str, name: &str| {
        let body = json!({ "public_key": key, "name": name }).to_string();
        put(CLIENTS, &body)
    };
    let (st, _) = send(&c, &t, rename(&key, "tablet")).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let nobody = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    let (st, _) = send(&c, &t, rename(nobody, "x")).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = send(&c, &t, rename(&key, "")).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);

    // Removed: no longer listed, nothing to share.
    let one = apply(&c, &t, both, &a["entry"], "Remove").await;
    assert_eq!(clients(&c, &t).await.as_array().unwrap().len(), 1);
    let (st, _) = share(&c, &t, Some(&key)).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Restored: back with the name and the config.
    let uri = format!("/abc123/api/v1/config/revisions/{both}/restore");
    let restore = post(Box::leak(uri.into_boxed_str()), "{}");
    let (st, v) = send(&c, &t, restore.header("if-match", &format!("\"{one}\""))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let rev = v["revision"]["id"].as_i64().unwrap();
    assert_eq!(clients(&c, &t).await[1]["name"], "tablet");
    let (st, v) = share(&c, &t, Some(&key)).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["configs"][0]["label"], "tablet");

    // Edit as YAML keeps both too.
    let to_yaml = post("/abc123/api/v1/entries/1/to-yaml", "");
    let (st, v) = send(&c, &t, to_yaml.header("if-match", &format!("\"{rev}\""))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let rev = v["revision"]["id"].as_i64().unwrap();
    assert_eq!(clients(&c, &t).await[1]["name"], "tablet");
    let body = json!({ "index": 0, "host": "vpn.example.com", "client": key }).to_string();
    let req = post("/abc123/api/v1/entries/share", &body).header("if-match", &format!("\"{rev}\""));
    let (st, v) = send(&c, &t, req).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["configs"][0]["label"], "tablet");
    c.shutdown().await;
}

#[tokio::test]
async fn a_clients_private_key_is_only_in_its_config() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (_, v) = prepare(&c, &t, json!({ "entry": preset(), "name": "phone" })).await;
    let key = v["public_key"].as_str().unwrap().to_owned();
    let psk = v["entry"]["protocol"]["peers"][0]["pre_shared_key"]
        .as_str()
        .unwrap()
        .to_owned();
    let known = shoes_admin::clients::all(&c.db).await.unwrap();
    let private = known[&key].private_key.clone().unwrap();
    assert!(!v.to_string().contains(&private), "the answer to adding it");
    apply(&c, &t, 0, &v["entry"], "").await;

    let read = token(&c, &t, "read").await;
    for uri in [
        CLIENTS,
        ENTRIES,
        "/abc123/api/v1/config",
        "/abc123/api/v1/config/revisions",
        "/abc123/api/v1/config/revisions/1",
        "/abc123/api/v1/status",
    ] {
        let mine = get(uri).cookie(&t).send(&c.app).await;
        assert!(!text(mine).await.contains(&private), "{uri}");
        let r = get(uri).header("authorization", &read).send(&c.app).await;
        assert_eq!(r.status(), StatusCode::OK, "{uri}");
        let theirs = text(r).await;
        assert!(!theirs.contains(&private), "{uri}");
        assert!(!theirs.contains(&psk), "{uri}");
        if uri == CLIENTS {
            assert!(theirs.contains("phone") && theirs.contains("10.77.0.2/32"));
        }
    }
    // A read token can't add, rename or see a config.
    for req in [
        post(
            CLIENTS,
            &json!({ "entry": preset(), "name": "x" }).to_string(),
        ),
        put(
            CLIENTS,
            &json!({ "public_key": key, "name": "x" }).to_string(),
        ),
        post(SHARE, r#"{"host":"vpn.example.com"}"#),
    ] {
        let r = req.header("authorization", &read).send(&c.app).await;
        assert_eq!(r.status(), StatusCode::FORBIDDEN);
    }
    let disk = std::fs::read_to_string(c._dir.path().join("panel.shoes.yaml")).unwrap();
    assert!(!disk.contains(&private));
    let rows: Vec<String> =
        c.db.call(|c| {
            c.prepare("SELECT actor || action || detail FROM audit_log")?
                .query_map([], |r| r.get(0))?
                .collect()
        })
        .await
        .unwrap();
    assert!(!rows.concat().contains(&private));
    assert!(!rows.concat().contains(&psk));
    c.shutdown().await;
}

#[tokio::test]
async fn a_server_moving_here_brings_its_clients_names_and_configs() {
    const IMPORT: &str = "/abc123/api/v1/wireguard-clients/import";
    let c = ctx(false).await;
    let t = login(&c).await;
    let private = "cGFuZWwtdGVzdC13aXJlZ3VhcmQtcHJpdmF0ZS1rZXk=";
    let phone = shoes_admin::generate::wireguard_public(private).unwrap();
    let laptop = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
    let import = |clients: Value| post(IMPORT, &json!({ "clients": clients }).to_string());

    // All or nothing.
    let good = json!({ "public_key": laptop, "name": "laptop" });
    for (bad, why) in [
        (json!({ "public_key": "short", "name": "x" }), "32 bytes"),
        (json!({ "public_key": phone, "name": " " }), "a name"),
        (
            json!({ "public_key": phone, "name": "x", "private_key": laptop }),
            "isn't the one of its public key",
        ),
    ] {
        let (st, v) = send(&c, &t, import(json!([good, bad]))).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{why}");
        assert!(v["message"].as_str().unwrap().contains(why), "{v}");
        assert!(shoes_admin::clients::all(&c.db).await.unwrap().is_empty());
    }
    let read = token(&c, &t, "read").await;
    let req = import(json!([good])).header("authorization", &read);
    assert_eq!(req.send(&c.app).await.status(), StatusCode::FORBIDDEN);

    let both = json!([good, { "public_key": phone, "name": "phone", "private_key": private }]);
    let (st, v) = send(&c, &t, import(both)).await;
    assert_eq!((st, v), (StatusCode::NO_CONTENT, Value::Null));
    let mut entry = preset();
    entry["protocol"]["peers"] = json!([
        { "public_key": laptop, "allowed_ips": ["10.77.0.2/32"] },
        { "public_key": phone, "allowed_ips": ["10.77.0.3/32"] },
    ]);
    apply(&c, &t, 0, &entry, "").await;
    assert_eq!(
        clients(&c, &t).await,
        json!([
            { "public_key": laptop, "name": "laptop", "addresses": ["10.77.0.2/32"], "has_config": false },
            { "public_key": phone, "name": "phone", "addresses": ["10.77.0.3/32"], "has_config": true },
        ])
    );
    let (_, v) = share(&c, &t, Some(&phone)).await;
    assert!(v["configs"][0]["text"].as_str().unwrap().contains(private));

    // Again, under other names: what the hub has stays.
    let again = json!([{ "public_key": phone, "name": "peer_phone" }]);
    let (st, _) = send(&c, &t, import(again)).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let known = clients(&c, &t).await;
    assert_eq!(known[1]["name"], "phone");
    assert_eq!(known[1]["has_config"], true);
    c.shutdown().await;
}
