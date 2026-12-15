//! Users (spec 31): added, shared with, cut off, kept out of History, and
//! their keys kept where they belong.
mod common;

use std::time::Duration;

use axum::http::StatusCode;
use common::{Ctx, Req, ctx, get, login, post, put, text};
use serde_json::{Value, json};
use shoes_admin::service::users::check_now;
use shoes_admin::usage::{Bytes, Credit, Meter, record};
use shoes_admin::users::{access, reserved_keys};

const USERS: &str = "/abc123/api/v1/users";
const ENTRIES: &str = "/abc123/api/v1/entries";
/// Text in the YAML editor: comments alone aren't written.
const SOCKS: &str = "- address: 127.0.0.1:1080\n  protocol:\n    type: socks\n";
const SHARING: &str = "/abc123/api/v1/entries/1/users";

fn uri(s: String) -> &'static str {
    Box::leak(s.into_boxed_str())
}

async fn send(c: &Ctx, t: &str, req: Req) -> (StatusCode, Value) {
    let r = req.cookie(t).send(&c.app).await;
    let status = r.status();
    let body = text(r).await;
    (status, serde_json::from_str(&body).unwrap_or(Value::Null))
}

fn if_match(req: Req, rev: i64) -> Req {
    req.header("if-match", &format!("\"{rev}\""))
}

/// Sends an edit on top of `rev` that must apply; the new revision.
async fn edit(c: &Ctx, t: &str, req: Req, rev: i64) -> i64 {
    let (st, v) = send(c, t, if_match(req, rev)).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    v["revision"]["id"].as_i64().unwrap()
}

/// An AmneziaWG listener with the clients `names`, as row 1: the revision
/// and the clients' keys.
async fn listener(c: &Ctx, t: &str, names: &[&str]) -> (i64, Vec<String>) {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/presets/amneziawg.json"
    );
    let mut entry: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut keys = Vec::new();
    for name in names {
        let body = json!({ "entry": entry, "name": name }).to_string();
        let (st, v) = send(c, t, post("/abc123/api/v1/wireguard-clients", &body)).await;
        assert_eq!(st, StatusCode::OK, "{v}");
        entry = v["entry"].clone();
        keys.push(v["public_key"].as_str().unwrap().to_owned());
    }
    let body = json!({ "entry": entry }).to_string();
    (edit(c, t, post(ENTRIES, &body), 0).await, keys)
}

fn sharing(shared: bool, clients: &[String]) -> Req {
    let body = json!({ "shared": shared, "clients": clients });
    post(SHARING, &body.to_string())
}

async fn add(c: &Ctx, t: &str, name: &str) -> Value {
    let (st, v) = send(c, t, post(USERS, &json!({ "name": name }).to_string())).await;
    assert_eq!(st, StatusCode::CREATED, "{v}");
    v
}

/// Puts `patch` over the user.
async fn change(c: &Ctx, t: &str, user: &Value, patch: Value) -> (StatusCode, Value) {
    let mut body = json!({});
    for k in ["name", "note", "enabled", "expires_at", "access", "quota"] {
        body[k] = patch.get(k).unwrap_or(&user[k]).clone();
    }
    let at = uri(format!("{USERS}/{}", user["id"].as_str().unwrap()));
    send(c, t, put(at, &body.to_string())).await
}

async fn delete(c: &Ctx, t: &str, user: &Value) -> StatusCode {
    let at = uri(format!("{USERS}/{}", user["id"].as_str().unwrap()));
    let req = Req {
        method: "DELETE",
        ..get(at)
    };
    send(c, t, req).await.0
}

/// The list, once the users' changes went through.
async fn settled(c: &Ctx, t: &str) -> Value {
    for _ in 0..200 {
        let (st, v) = send(c, t, get(USERS)).await;
        assert_eq!(st, StatusCode::OK, "{v}");
        if v["apply"]["state"] != "pending" {
            return v;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("still pending");
}

async fn done(c: &Ctx, t: &str) -> Value {
    let v = settled(c, t).await;
    assert_eq!(v["apply"], json!({ "state": "done", "message": null }));
    v
}

async fn share(c: &Ctx, t: &str, user: &Value) -> (StatusCode, Value) {
    let body = json!({ "host": "vpn.example.com", "user": user["id"] });
    let at = "/abc123/api/v1/entries/1/share";
    send(c, t, post(at, &body.to_string())).await
}

fn disk(c: &Ctx) -> String {
    std::fs::read_to_string(c._dir.path().join("panel.shoes.yaml")).unwrap()
}

fn reloads(c: &Ctx) -> u32 {
    let hups = std::fs::read_to_string(c._dir.path().join("panel.shoes.yaml.hups")).unwrap();
    hups.trim().parse().unwrap()
}

fn key(user: &Value) -> String {
    user["listeners"][0]["public_key"]
        .as_str()
        .unwrap()
        .to_owned()
}

async fn revisions(c: &Ctx, t: &str) -> usize {
    let (_, v) = send(c, t, get("/abc123/api/v1/config/revisions")).await;
    v.as_array().unwrap().len()
}

#[tokio::test]
async fn a_user_from_the_listener_to_their_config() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (rev, own) = listener(&c, &t, &["mine"]).await;
    let (_, v) = send(&c, &t, get(USERS)).await;
    assert_eq!(v["listeners"], json!([]));
    // Before any listener is shared: there once one is.
    let anna = add(&c, &t, " Anna ").await;
    assert_eq!(anna["name"], "Anna");
    assert_eq!(anna["listeners"], json!([]));

    edit(&c, &t, sharing(true, &[]), rev).await;
    let v = done(&c, &t).await;
    assert_eq!(v["listeners"][0]["id"], 1);
    let anna = v["users"][0].clone();
    assert_eq!(anna["listeners"][0]["addresses"], json!(["10.77.0.3/32"]));
    assert!(disk(&c).contains(&key(&anna)) && disk(&c).contains(&own[0]));

    let boris = add(&c, &t, "Boris").await;
    // Theirs at once, before shoes has it.
    let (st, v) = share(&c, &t, &boris).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let config = &v["configs"][0];
    assert_eq!(config["label"], "Boris");
    let conf = config["text"].as_str().unwrap();
    assert!(conf.contains("\nAddress = 10.77.0.4/32\n"), "{conf}");
    let private = conf.lines().find_map(|l| l.strip_prefix("PrivateKey = "));
    let derived = shoes_admin::generate::wireguard_public(private.unwrap());
    assert_eq!(derived, Some(key(&boris)));
    done(&c, &t).await;
    assert!(disk(&c).contains(&key(&boris)));
    let (_, v) = send(&c, &t, get(ENTRIES)).await;
    assert_eq!(v["rows"][0]["users"], 2);
    // Users are in no row and no revision.
    assert!(!v.to_string().contains(&key(&boris)));
    let live = v["live"].as_i64().unwrap();
    let at = uri(format!("/abc123/api/v1/config/revisions/{live}"));
    let (_, v) = send(&c, &t, get(at)).await;
    assert!(!v.to_string().contains(&key(&boris)), "{v}");

    // A client added by hand gets an address no user has.
    let (_, v) = send(&c, &t, get(ENTRIES)).await;
    let body = json!({ "entry": v["rows"][0]["entry"], "name": "tv" }).to_string();
    let (_, v) = send(&c, &t, post("/abc123/api/v1/wireguard-clients", &body)).await;
    let mut entry = v["entry"].clone();
    assert_eq!(
        entry["protocol"]["peers"][1]["allowed_ips"],
        json!(["10.77.0.5/32"])
    );
    // One that takes a user's is refused, and says whose it is.
    entry["protocol"]["peers"][1]["allowed_ips"] = json!(["10.77.0.4/32"]);
    let body = json!({ "entry": entry }).to_string();
    let req = put("/abc123/api/v1/entries/1", &body);
    let (st, v) = send(&c, &t, if_match(req, live)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(v.to_string().contains("the user Boris"), "{v}");
    c.shutdown().await;
}

#[tokio::test]
async fn ten_users_are_one_reload_and_no_revision() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (rev, _) = listener(&c, &t, &["mine"]).await;
    edit(&c, &t, sharing(true, &[]), rev).await;
    let (before, revs) = (reloads(&c), revisions(&c, &t).await);
    for n in 0..10 {
        add(&c, &t, &format!("user {n}")).await;
    }
    let v = done(&c, &t).await;
    assert_eq!(reloads(&c), before + 1);
    assert_eq!(revisions(&c, &t).await, revs);
    let keys: std::collections::HashSet<_> =
        v["users"].as_array().unwrap().iter().map(key).collect();
    assert_eq!(keys.len(), 10);
    // The same file again: nothing to do, and no drift.
    check_now(&c.db, &c.pipeline).await;
    assert_eq!(reloads(&c), before + 1);
    assert!(!c.pipeline.status().drift);
    c.shutdown().await;
}

#[tokio::test]
async fn cutting_off_and_letting_back_in() {
    let c = ctx(false).await;
    let t = login(&c).await;
    // No clients of its own: it runs while someone can use it.
    let (rev, own) = listener(&c, &t, &["phone"]).await;
    edit(&c, &t, sharing(true, &own), rev).await;
    let v = done(&c, &t).await;
    let phone = v["users"][0].clone();
    assert_eq!(phone["name"], "phone");
    assert_eq!(key(&phone), own[0], "the key it had");
    let (st, v) = share(&c, &t, &phone).await;
    assert_eq!(
        (st, &v["configs"][0]["label"]),
        (StatusCode::OK, &json!("phone"))
    );

    let (st, v) = change(&c, &t, &phone, json!({ "enabled": false })).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(
        (&v["enabled"], &v["disabled"]),
        (&json!(false), &json!("admin"))
    );
    done(&c, &t).await;
    assert!(!disk(&c).contains("wireguard"), "shoes refuses no peers");
    let (st, _) = share(&c, &t, &phone).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    // Stopping would leave it with nobody.
    let live = c.pipeline.status().live_revision.unwrap();
    let (st, v) = send(&c, &t, if_match(sharing(false, &[]), live)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");

    let (_, phone) = change(&c, &t, &phone, json!({ "enabled": true })).await;
    assert!(phone.get("disabled").is_none());
    done(&c, &t).await;
    assert!(disk(&c).contains(&own[0]));

    // New keys, at the same address.
    let at = uri(format!("{USERS}/{}/rotate", phone["id"].as_str().unwrap()));
    let (st, v) = send(&c, &t, post(at, "")).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    done(&c, &t).await;
    assert!(disk(&c).contains(&key(&v)) && !disk(&c).contains(&own[0]));
    assert_eq!(
        v["listeners"][0]["addresses"],
        phone["listeners"][0]["addresses"]
    );

    assert_eq!(delete(&c, &t, &phone).await, StatusCode::NO_CONTENT);
    assert_eq!(delete(&c, &t, &phone).await, StatusCode::NOT_FOUND);
    done(&c, &t).await;
    assert!(!disk(&c).contains(&key(&v)));
    c.shutdown().await;
}

#[tokio::test]
async fn a_user_expires() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (rev, _) = listener(&c, &t, &["mine"]).await;
    edit(&c, &t, sharing(true, &[]), rev).await;
    let now = shoes_admin::accounts::now_secs();
    let body = json!({ "name": "guest", "expires_at": now }).to_string();
    let (st, v) = send(&c, &t, post(USERS, &body)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let body = json!({ "name": "guest", "expires_at": now + 1 }).to_string();
    let (st, guest) = send(&c, &t, post(USERS, &body)).await;
    assert_eq!(st, StatusCode::CREATED);
    done(&c, &t).await;
    assert!(disk(&c).contains(&key(&guest)));
    tokio::time::sleep(Duration::from_millis(2000)).await;
    check_now(&c.db, &c.pipeline).await;
    let v = done(&c, &t).await;
    assert_eq!(v["users"][0]["disabled"], "expired");
    assert!(!disk(&c).contains(&key(&guest)));
    // Enabling takes a later expiry, or none.
    let (st, _) = change(&c, &t, &guest, json!({ "enabled": true })).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    let patch = json!({ "enabled": true, "expires_at": null });
    let (st, v) = change(&c, &t, &guest, patch).await;
    assert_eq!((st, &v["enabled"]), (StatusCode::OK, &json!(true)));
    c.shutdown().await;
}

/// As if they had moved that much through row 1.
async fn moves(c: &Ctx, user: &Value, upload: u64, download: u64) {
    let credit = Credit {
        user: user["id"].as_str().unwrap().to_owned(),
        template: "t".into(),
        bytes: Bytes { upload, download },
    };
    let now = shoes_admin::accounts::now_secs();
    record(&c.db, now, vec![credit]).await.unwrap();
}

async fn bulk(c: &Ctx, t: &str, users: &[&Value], change: Value) -> (StatusCode, Value) {
    let ids: Vec<&Value> = users.iter().map(|u| &u["id"]).collect();
    let body = json!({ "users": ids, "change": change }).to_string();
    send(c, t, post("/abc123/api/v1/users/bulk", &body)).await
}

#[tokio::test]
async fn a_used_up_quota_ends_access() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (rev, _) = listener(&c, &t, &["mine"]).await;
    edit(&c, &t, sharing(true, &[]), rev).await;
    for bytes in [json!(0), json!(u64::MAX), json!(-1)] {
        let body = json!({ "name": "guest", "quota": { "bytes": bytes } }).to_string();
        let (st, v) = send(&c, &t, post(USERS, &body)).await;
        assert!(st.is_client_error(), "{v}");
    }
    let body = json!({ "name": "guest", "quota": { "bytes": 1000, "reset": "monthly" } });
    let (st, guest) = send(&c, &t, post(USERS, &body.to_string())).await;
    assert_eq!(st, StatusCode::CREATED, "{guest}");
    let q = &guest["quota"];
    assert_eq!((&q["bytes"], &q["used"]), (&json!(1000), &json!(0)));
    let resets = q["resets_at"].as_i64().unwrap();
    assert!(resets > shoes_admin::accounts::now_secs() && resets % 86400 == 0);
    let free = add(&c, &t, "free").await;
    assert_eq!(free["quota"], Value::Null);
    done(&c, &t).await;

    // Both ways count.
    moves(&c, &guest, 400, 599).await;
    moves(&c, &free, 4000, 5000).await;
    check_now(&c.db, &c.pipeline).await;
    let v = done(&c, &t).await;
    assert_eq!(v["users"][0]["enabled"], true);
    assert_eq!(v["users"][0]["quota"]["used"], 999);
    moves(&c, &guest, 1, 0).await;
    check_now(&c.db, &c.pipeline).await;
    let v = done(&c, &t).await;
    assert_eq!(v["users"][0]["disabled"], "quota");
    assert_eq!(v["users"][1]["enabled"], true);
    assert!(!disk(&c).contains(&key(&guest)));

    // Enabling doesn't help; a note changes nothing.
    let patch = json!({ "enabled": true, "note": "asked" });
    let (st, v) = change(&c, &t, &guest, patch).await;
    assert_eq!((st, &v["disabled"]), (StatusCode::OK, &json!("quota")));
    assert_eq!(v["note"], "asked");
    // More of it does, and less turns them off at once.
    for (bytes, disabled) in [(1001, Value::Null), (1000, json!("quota"))] {
        let patch = json!({ "enabled": true, "quota": { "bytes": bytes, "reset": "monthly" } });
        let (_, v) = change(&c, &t, &guest, patch).await;
        assert_eq!(v["disabled"], disabled);
        assert_eq!(v["quota"]["used"], 1000);
        done(&c, &t).await;
        assert_eq!(disk(&c).contains(&key(&guest)), disabled.is_null());
    }

    // The next month.
    let next = |c: &Ctx| {
        let db = c.db.clone();
        async move { shoes_admin::users::limit(&db, resets).await.unwrap() }
    };
    assert_eq!(next(&c).await.back, ["guest"]);
    check_now(&c.db, &c.pipeline).await;
    let v = done(&c, &t).await;
    assert_eq!(v["users"][0]["enabled"], true);
    assert!(disk(&c).contains(&key(&guest)));

    // Off by the operator is off, whatever the quota says.
    moves(&c, &guest, 1000, 0).await;
    check_now(&c.db, &c.pipeline).await;
    let (_, v) = change(&c, &t, &guest, json!({ "enabled": false })).await;
    assert_eq!(v["disabled"], "admin");
    let (st, v) = bulk(&c, &t, &[&guest], json!({ "action": "restart_quota" })).await;
    assert_eq!((st, v), (StatusCode::OK, json!({ "changed": 1 })));
    check_now(&c.db, &c.pipeline).await;
    let v = done(&c, &t).await;
    assert_eq!(v["users"][0]["disabled"], "admin");
    assert_eq!(v["users"][0]["quota"]["used"], 0);
    c.shutdown().await;
}

#[tokio::test]
async fn several_users_are_changed_at_once() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (rev, _) = listener(&c, &t, &["mine"]).await;
    edit(&c, &t, sharing(true, &[]), rev).await;
    let now = shoes_admin::accounts::now_secs();
    let mut all = Vec::new();
    for more in [
        json!({ "name": "late", "expires_at": now + 1 }),
        json!({ "name": "soon", "expires_at": now + 1000 }),
        json!({ "name": "over", "quota": { "bytes": 100 } }),
        json!({ "name": "free" }),
    ] {
        let (st, v) = send(&c, &t, post(USERS, &more.to_string())).await;
        assert_eq!(st, StatusCode::CREATED, "{v}");
        all.push(v);
    }
    let everyone: Vec<&Value> = all.iter().collect();
    let over = &all[2];
    moves(&c, over, 100, 0).await;
    tokio::time::sleep(Duration::from_millis(2000)).await;
    check_now(&c.db, &c.pipeline).await;
    let v = done(&c, &t).await;
    let states = |v: &Value| {
        let users = v["users"].as_array().unwrap().iter();
        users.map(|u| u["disabled"].clone()).collect::<Vec<_>>()
    };
    let off = [json!("expired"), Value::Null, json!("quota"), Value::Null];
    assert_eq!(states(&v), off);

    // Nothing that can't be done is done to anyone.
    let gone = json!({ "id": "nobody" });
    let days = json!({ "action": "add_days", "days": 30 });
    let (st, _) = bulk(&c, &t, &[&all[0], &gone], days.clone()).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    for bad in [
        json!({ "action": "add_days", "days": 0 }),
        json!({ "action": "add_days", "days": 4000 }),
        json!({ "action": "add_quota", "bytes": 0 }),
        json!({ "action": "other" }),
    ] {
        let (st, v) = bulk(&c, &t, &everyone, bad).await;
        assert!(st.is_client_error(), "{v}");
    }
    assert_eq!(states(&done(&c, &t).await), off);

    let (st, v) = bulk(&c, &t, &everyone, days).await;
    assert_eq!((st, v), (StatusCode::OK, json!({ "changed": 2 })));
    let quota = json!({ "action": "add_quota", "bytes": 1 });
    let (st, v) = bulk(&c, &t, &everyone, quota).await;
    assert_eq!((st, v), (StatusCode::OK, json!({ "changed": 1 })));
    let v = done(&c, &t).await;
    assert_eq!(states(&v), vec![Value::Null; 4]);
    let until = |i: usize| v["users"][i]["expires_at"].as_i64().unwrap() - 30 * 86400;
    assert!((now + 1..now + 60).contains(&until(0)), "from now");
    assert_eq!(until(1), now + 1000);
    assert_eq!(v["users"][2]["quota"]["bytes"], 101);
    assert_eq!(v["users"][3]["expires_at"], Value::Null);
    assert!(all.iter().all(|u| disk(&c).contains(&key(u))));

    let (st, v) = bulk(&c, &t, &everyone[..2], json!({ "action": "delete" })).await;
    assert_eq!((st, v), (StatusCode::OK, json!({ "changed": 2 })));
    let v = done(&c, &t).await;
    assert_eq!(v["users"].as_array().unwrap().len(), 2);
    for (i, u) in all.iter().enumerate() {
        assert_eq!(disk(&c).contains(&key(u)), i > 1);
    }
    c.shutdown().await;
}

#[tokio::test]
async fn history_never_brings_anyone_back() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (clients, own) = listener(&c, &t, &["mine", "phone", "tablet"]).await;
    let shared = edit(&c, &t, sharing(true, &own[1..2]), clients).await;
    let rev = edit(&c, &t, sharing(true, &own[2..]), shared).await;
    let v = done(&c, &t).await;
    let (phone, tablet) = (v["users"][0].clone(), v["users"][1].clone());
    assert_eq!(delete(&c, &t, &phone).await, StatusCode::NO_CONTENT);
    change(&c, &t, &tablet, json!({ "enabled": false })).await;
    done(&c, &t).await;

    // To when both were clients: neither is let in, and it is still shared.
    let restore = |id: i64| {
        post(
            uri(format!("/abc123/api/v1/config/revisions/{id}/restore")),
            "",
        )
    };
    let rev = edit(&c, &t, restore(clients), rev).await;
    let file = disk(&c);
    assert!(file.contains(&own[0]) && !file.contains(&own[1]) && !file.contains(&own[2]));
    let v = done(&c, &t).await;
    assert_eq!(v["listeners"].as_array().unwrap().len(), 1);
    // Nor once the tablet is let in again, as a user.
    change(&c, &t, &v["users"][0], json!({ "enabled": true })).await;
    done(&c, &t).await;
    assert_eq!(disk(&c).matches(&own[2]).count(), 1);

    // Stopped sharing: restoring doesn't start again.
    let rev = edit(&c, &t, sharing(false, &[]), rev).await;
    assert!(!disk(&c).contains(&own[2]));
    let rev = edit(&c, &t, restore(shared), rev).await;
    assert!(!disk(&c).contains(&own[2]));

    // In the YAML editor's text the hub can't take it out: refused.
    assert!(reserved_keys(&c.db).await.unwrap().contains(&own[1]));
    let yaml = format!("# {}\n{SOCKS}", own[1]);
    let body = json!({ "custom_yaml": yaml }).to_string();
    let with = edit(&c, &t, put("/abc123/api/v1/config", &body), rev).await;
    let body = json!({ "custom_yaml": "" }).to_string();
    let rev = edit(&c, &t, put("/abc123/api/v1/config", &body), with).await;
    let (st, v) = send(&c, &t, if_match(restore(with), rev)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    c.shutdown().await;
}

#[tokio::test]
async fn a_deleted_listener_comes_back_with_its_users() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (rev, own) = listener(&c, &t, &["phone"]).await;
    let shared = edit(&c, &t, sharing(true, &own), rev).await;
    // It is users' now: not the YAML editor's.
    let req = post("/abc123/api/v1/entries/1/to-yaml", "");
    let (st, v) = send(&c, &t, if_match(req, shared)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let req = Req {
        method: "DELETE",
        ..get("/abc123/api/v1/entries/1")
    };
    let rev = edit(&c, &t, req, shared).await;
    let v = done(&c, &t).await;
    assert_eq!(v["users"][0]["listeners"], json!([]));
    // Its row's id, given to another, doesn't bring its users.
    let (rev, _) = {
        let body =
            json!({ "entry": { "address": "127.0.0.1:1080", "protocol": { "type": "socks" } } });
        (
            edit(&c, &t, post(ENTRIES, &body.to_string()), rev).await,
            (),
        )
    };
    let (_, v) = send(&c, &t, get(ENTRIES)).await;
    assert_eq!(v["rows"][0]["id"], 1);
    assert!(v["rows"][0].get("users").is_none());
    let at = uri(format!("/abc123/api/v1/config/revisions/{shared}/restore"));
    edit(&c, &t, post(at, ""), rev).await;
    let v = done(&c, &t).await;
    assert_eq!(key(&v["users"][0]), own[0]);
    c.shutdown().await;
}

#[tokio::test]
async fn a_change_that_cant_run_is_kept_and_tried_again() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (rev, _) = listener(&c, &t, &["mine"]).await;
    let shared = edit(&c, &t, sharing(true, &[]), rev).await;

    // A hand edit.
    let panel = c._dir.path().join("panel.shoes.yaml");
    std::fs::write(&panel, format!("{}# mine\n", disk(&c))).unwrap();
    let anna = add(&c, &t, "Anna").await;
    let v = settled(&c, &t).await;
    assert_eq!(v["apply"]["state"], "failed");
    assert!(
        v["apply"]["message"]
            .as_str()
            .unwrap()
            .contains("changed on disk")
    );
    let (st, v) = send(&c, &t, post("/abc123/api/v1/config/drift/import", "")).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, _) = send(&c, &t, post("/abc123/api/v1/config/drift/overwrite", "")).await;
    assert_eq!(st, StatusCode::OK);
    done(&c, &t).await;
    assert!(disk(&c).contains(&key(&anna)));

    // shoes refuses the file.
    let cache = c._dir.path().join("cache");
    std::fs::write(&cache, "").unwrap();
    let yaml = format!(
        "# fake: check-uncached {}\n# bootstrap_url\n{SOCKS}",
        cache.display()
    );
    let live = c.pipeline.status().live_revision.unwrap();
    assert!(live >= shared);
    let body = json!({ "custom_yaml": yaml }).to_string();
    edit(&c, &t, put("/abc123/api/v1/config", &body), live).await;
    std::fs::remove_file(&cache).unwrap();
    let boris = add(&c, &t, "Boris").await;
    let v = settled(&c, &t).await;
    assert_eq!(v["apply"]["state"], "failed", "{v}");
    assert!(
        v["apply"]["message"]
            .as_str()
            .unwrap()
            .contains("remote cache")
    );
    assert!(!disk(&c).contains(&key(&boris)));
    // Not the same file again; a new change is.
    std::fs::write(&cache, "").unwrap();
    check_now(&c.db, &c.pipeline).await;
    assert_eq!(settled(&c, &t).await["apply"]["state"], "failed");
    add(&c, &t, "Clara").await;
    done(&c, &t).await;
    assert!(disk(&c).contains(&key(&boris)));
    c.shutdown().await;
}

#[tokio::test]
async fn sharing_that_doesnt_apply_leaves_clients_clients() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (rev, own) = listener(&c, &t, &["phone"]).await;
    let (st, _) = send(&c, &t, if_match(sharing(true, &own), rev + 5)).await;
    assert_eq!(st, StatusCode::PRECONDITION_FAILED);
    let nobody = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=".to_owned();
    let both = [own[0].clone(), nobody];
    let (st, _) = send(&c, &t, if_match(sharing(true, &both), rev)).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let panel = c._dir.path().join("panel.shoes.yaml");
    std::fs::write(&panel, format!("{}# mine\n", disk(&c))).unwrap();
    let (st, _) = send(&c, &t, if_match(sharing(true, &own), rev)).await;
    assert_eq!(st, StatusCode::LOCKED);
    let (_, v) = send(&c, &t, get(USERS)).await;
    assert_eq!((&v["users"], &v["listeners"]), (&json!([]), &json!([])));
    assert!(reserved_keys(&c.db).await.unwrap().is_empty());
    c.shutdown().await;
}

#[tokio::test]
async fn sharing_can_set_the_reload_grace_once() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (rev, _) = listener(&c, &t, &["mine"]).await;
    let body = json!({ "shared": true, "reload_grace": true }).to_string();
    let rev = edit(&c, &t, post(SHARING, &body), rev).await;
    let (_, v) = send(&c, &t, get(ENTRIES)).await;
    let set = |n: u32| json!({ "global_settings": { "reload_grace_secs": n } });
    assert_eq!(v["rows"][1]["entry"], set(86400));
    // The operator's own value stays.
    let body = json!({ "entry": set(60) }).to_string();
    let rev = edit(&c, &t, put("/abc123/api/v1/entries/2", &body), rev).await;
    let body = json!({ "shared": true, "reload_grace": true }).to_string();
    edit(&c, &t, post(SHARING, &body), rev).await;
    let (_, v) = send(&c, &t, get(ENTRIES)).await;
    assert_eq!(v["rows"][1]["entry"], set(60));
    c.shutdown().await;
}

#[tokio::test]
async fn bad_requests_and_names() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let anna = add(&c, &t, "Anna").await;
    for body in [
        json!({ "name": " " }),
        json!({ "name": "anna" }),
        json!({ "name": "x".repeat(65) }),
        json!({ "name": "x", "note": "x".repeat(1001) }),
    ] {
        let (st, v) = send(&c, &t, post(USERS, &body.to_string())).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    }
    let boris = add(&c, &t, "Boris").await;
    let (st, _) = change(&c, &t, &boris, json!({ "name": "ANNA" })).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    let (st, v) = change(&c, &t, &anna, json!({ "name": "ANNA", "note": " hi " })).await;
    assert_eq!(
        (st, &v["name"], &v["note"]),
        (StatusCode::OK, &json!("ANNA"), &json!("hi"))
    );
    let gone =
        json!({ "id": "nope", "name": "x", "note": "", "enabled": true, "expires_at": null });
    let (st, _) = change(&c, &t, &gone, json!({})).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    // No password: nothing that could be one person's.
    let body = json!({ "entry": { "address": "127.0.0.1:1080", "protocol": { "type": "socks" } } });
    let rev = edit(&c, &t, post(ENTRIES, &body.to_string()), 0).await;
    let (st, v) = send(&c, &t, if_match(sharing(true, &[]), rev)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, _) = send(&c, &t, sharing(true, &[])).await;
    assert_eq!(st, StatusCode::PRECONDITION_REQUIRED);
    c.shutdown().await;
}

#[tokio::test]
async fn a_users_keys_are_only_in_their_config() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let (rev, _) = listener(&c, &t, &["mine"]).await;
    edit(&c, &t, sharing(true, &[]), rev).await;
    let anna = add(&c, &t, "Anna").await;
    done(&c, &t).await;
    let grant = access(&c.db).await.unwrap().peers.remove(0);
    let private = grant.private_key.clone().unwrap();
    let secrets: Vec<&str> = grant.secrets().collect();
    assert_eq!(secrets.len(), 2);
    let psk = secrets[1];
    assert!(disk(&c).contains(psk) && !disk(&c).contains(&private));

    let body = json!({ "name": "reader", "scope": "read" }).to_string();
    let (_, v) = send(&c, &t, post("/abc123/api/v1/tokens", &body)).await;
    let read = format!("Bearer {}", v["token"].as_str().unwrap());
    let live = c.pipeline.status().live_revision.unwrap();
    for at in [
        USERS,
        ENTRIES,
        "/abc123/api/v1/wireguard-clients",
        "/abc123/api/v1/config",
        "/abc123/api/v1/config/revisions",
        uri(format!("/abc123/api/v1/config/revisions/{live}")),
        "/abc123/api/v1/status",
    ] {
        let mine = text(get(at).cookie(&t).send(&c.app).await).await;
        assert!(!mine.contains(&private), "{at}");
        let r = get(at).header("authorization", &read).send(&c.app).await;
        assert_eq!(r.status(), StatusCode::OK, "{at}");
        let theirs = text(r).await;
        assert!(!theirs.contains(&private) && !theirs.contains(psk), "{at}");
    }
    let one = uri(format!("{USERS}/{}", anna["id"].as_str().unwrap()));
    let body = json!({ "name": "x" }).to_string();
    for req in [
        post(USERS, &body),
        put(one, &body),
        Req {
            method: "DELETE",
            ..get(one)
        },
        post(uri(format!("{one}/rotate")), ""),
        if_match(sharing(false, &[]), live),
        post(
            "/abc123/api/v1/entries/1/share",
            r#"{"host":"a.example","user":"x"}"#,
        ),
    ] {
        let at = req.uri;
        let r = req.header("authorization", &read).send(&c.app).await;
        assert_eq!(r.status(), StatusCode::FORBIDDEN, "{at}");
    }
    let log: Vec<String> =
        c.db.call(|c| {
            c.prepare("SELECT actor || ' ' || action || ' ' || detail FROM audit_log")?
                .query_map([], |r| r.get(0))?
                .collect()
        })
        .await
        .unwrap();
    assert!(log.contains(&"admin user_added Anna".to_owned()), "{log:?}");
    assert!(!log.concat().contains(&private) && !log.concat().contains(psk));
    c.shutdown().await;
}

/// A listener for a path each, as row 1: the revision.
async fn websocket(c: &Ctx, t: &str) -> i64 {
    let target = json!({ "matching_path": "/in",
        "protocol": { "type": "vless", "user_id": "7bd7b4c0-3c4d-4f0c-9d6e-3d0b5f0c1a2b" } });
    let entry = json!({ "name": "cdn", "address": "0.0.0.0:8080",
        "protocol": { "type": "websocket", "targets": [target] } });
    let body = json!({ "entry": entry }).to_string();
    edit(c, t, post(ENTRIES, &body), 0).await
}

/// The paths in the file, as they are there.
fn paths(c: &Ctx) -> Vec<String> {
    disk(c)
        .lines()
        .filter_map(|l| {
            l.trim_start_matches([' ', '-'])
                .strip_prefix("matching_path: ")
        })
        .map(|p| p.trim_matches('"').to_owned())
        .collect()
}

#[tokio::test]
async fn users_with_a_path_each_of_one_listener() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = websocket(&c, &t).await;
    let rev = edit(&c, &t, sharing(true, &[]), rev).await;
    // Nobody yet: nothing runs.
    assert!(names(&c).is_empty());
    let anna = add(&c, &t, "Anna").await;
    let boris = add(&c, &t, "Boris").await;
    assert_eq!(
        boris["listeners"],
        json!([{ "id": 1, "name": "cdn", "addresses": [], "position": 1, "has_config": true }])
    );
    let v = done(&c, &t).await;
    assert_eq!(
        v["listeners"],
        json!([{ "id": 1, "name": "cdn", "enabled": true, "paths": true, "left_out": 0 }])
    );
    let [a, b] = paths(&c).try_into().unwrap();
    assert!(a.starts_with("/in/") && b.starts_with("/in/") && a != b);
    let [name] = names(&c).try_into().unwrap();
    assert!(name.starts_with("cdn."));
    assert!(disk(&c).contains("0.0.0.0:8080") && !disk(&c).contains("7bd7b4c0"));
    let (_, v) = send(&c, &t, get(ENTRIES)).await;
    assert_eq!(v["rows"][0]["users"], 2);
    assert_eq!(v["rows"][0]["user_ports"], Value::Null);
    let mut entry = v["rows"][0]["entry"].clone();
    assert_eq!(entry["name"], "cdn");

    // Their own link, under the listener's name; the listener has none.
    let (st, v) = link(&c, &t, 1, &anna).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["links"].as_array().unwrap().len(), 1);
    let uri_of = |v: &Value| v["links"][0]["uri"].as_str().unwrap().to_owned();
    let first = uri_of(&v);
    assert!(first.contains(&a.replace('/', "%2F")), "{first}");
    assert!(first.contains("@vpn.example.com:8080?") && first.ends_with("#cdn"));
    let body = json!({ "host": "vpn.example.com" }).to_string();
    let req = post("/abc123/api/v1/entries/1/share", &body);
    assert_eq!(send(&c, &t, req).await.0, StatusCode::UNPROCESSABLE_ENTITY);

    // Off, Anna leaves her place empty; deleted, for good.
    let (_, anna) = change(&c, &t, &anna, json!({ "enabled": false })).await;
    done(&c, &t).await;
    assert_eq!(paths(&c), ["unused-0", &b]);
    let (_, anna) = change(&c, &t, &anna, json!({ "enabled": true })).await;
    done(&c, &t).await;
    assert_eq!(paths(&c), [a.as_str(), &b]);
    let at = uri(format!("{USERS}/{}/rotate", anna["id"].as_str().unwrap()));
    let (st, v) = send(&c, &t, post(at, "")).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["listeners"].as_array().unwrap().len(), 1, "{v}");
    delete(&c, &t, &boris).await;
    add(&c, &t, "Clara").await;
    done(&c, &t).await;
    let now = paths(&c);
    assert_eq!(now[..2], ["unused-0", "unused-1"]);
    assert_eq!(now.len(), 4);
    assert!(!now.contains(&a));
    assert_ne!(uri_of(&link(&c, &t, 1, &anna).await.1), first);
    assert_eq!(names(&c), [name.as_str()]);

    // What its users need of it stays, and so does how it is shared.
    let mut second = entry["protocol"]["targets"][0].clone();
    second["matching_path"] = "/second".into();
    let targets = entry["protocol"]["targets"].as_array_mut().unwrap();
    targets.push(second);
    let body = json!({ "entry": entry }).to_string();
    let ports = share_with(1, 30000, 30009);
    for (req, why) in [
        (put("/abc123/api/v1/entries/1", &body), "a path each"),
        (ports, "stop sharing"),
    ] {
        let (st, v) = send(&c, &t, if_match(req, rev)).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
        assert!(v["message"].as_str().unwrap().contains(why), "{v}");
    }

    // No longer shared, it can be by ports.
    let rev = edit(&c, &t, sharing(false, &[]), rev).await;
    assert_eq!(
        (names(&c), paths(&c)),
        (vec!["cdn".into()], vec!["/in".into()])
    );
    edit(&c, &t, share_with(1, 30000, 30009), rev).await;
    assert_eq!(paths(&c), ["/in", "/in"]);
    c.shutdown().await;
}

#[tokio::test]
async fn a_users_path_is_only_in_their_link() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = websocket(&c, &t).await;
    edit(&c, &t, sharing(true, &[]), rev).await;
    let anna = add(&c, &t, "Anna").await;
    done(&c, &t).await;
    let path = paths(&c).remove(0);
    let token = path.strip_prefix("/in/").unwrap();
    let live = c.pipeline.status().live_revision.unwrap();
    for at in [
        USERS,
        uri(format!("{USERS}/{}", anna["id"].as_str().unwrap())),
        ENTRIES,
        "/abc123/api/v1/config/revisions",
        uri(format!("/abc123/api/v1/config/revisions/{live}")),
        "/abc123/api/v1/status",
    ] {
        let mine = text(get(at).cookie(&t).send(&c.app).await).await;
        assert!(!mine.contains(token), "{at}");
    }
    // Nor in what shoes says of it.
    let hub = c.state.hub();
    let secrets = shoes_admin::service::reads::live_secrets(hub);
    assert!(secrets.await.unwrap().iter().any(|s| s == token));
    c.shutdown().await;
}

/// A Shadowsocks listener as the next row, on top of `rev`: the revision.
async fn shadowsocks(c: &Ctx, t: &str, name: &str, rev: i64) -> i64 {
    let entry = json!({ "name": name, "address": "0.0.0.0:4433",
        "protocol": { "type": "ss", "cipher": "aes-128-gcm", "password": "the-listeners" } });
    let body = json!({ "entry": entry }).to_string();
    edit(c, t, post(ENTRIES, &body), rev).await
}

fn share_with(id: u32, first: u16, last: u16) -> Req {
    let body = json!({ "shared": true, "ports": { "first": first, "last": last } });
    let at = uri(format!("/abc123/api/v1/entries/{id}/users"));
    post(at, &body.to_string())
}

async fn link(c: &Ctx, t: &str, id: u32, user: &Value) -> (StatusCode, Value) {
    let body = json!({ "host": "vpn.example.com", "user": user["id"] });
    let at = uri(format!("/abc123/api/v1/entries/{id}/share"));
    send(c, t, post(at, &body.to_string())).await
}

/// The names of the listeners in the file.
fn names(c: &Ctx) -> Vec<String> {
    disk(c)
        .lines()
        .filter_map(|l| l.trim_start_matches("- ").strip_prefix("name: "))
        .map(|name| name.trim_matches('"').to_owned())
        .collect()
}

#[tokio::test]
async fn users_of_their_own_copies_of_a_listener() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = shadowsocks(&c, &t, "edge", 0).await;
    for (body, why) in [
        (json!({ "shared": true }), "Give the ports"),
        (
            json!({ "shared": true, "ports": { "first": 9, "last": 8 } }),
            "lower",
        ),
        (
            json!({ "shared": true, "ports": { "first": 0, "last": 8 } }),
            "lower",
        ),
        (
            json!({ "shared": true, "ports": { "first": 1, "last": 2000 } }),
            "more than 1000",
        ),
        (
            json!({ "shared": true, "clients": ["x"], "ports": { "first": 1, "last": 2 } }),
            "WireGuard",
        ),
    ] {
        let req = post(SHARING, &body.to_string());
        let (st, v) = send(&c, &t, if_match(req, rev)).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
        assert!(v["message"].as_str().unwrap().contains(why), "{v}");
    }
    let rev = edit(&c, &t, share_with(1, 30000, 30001), rev).await;
    // Nobody yet: nothing runs.
    assert!(names(&c).is_empty());
    let anna = add(&c, &t, "Anna").await;
    let boris = add(&c, &t, "Boris").await;
    assert_eq!(anna["access"], Value::Null);
    assert_eq!(
        boris["listeners"],
        json!([{ "id": 1, "name": "edge", "addresses": [], "port": 30001, "has_config": true }])
    );
    let clara = add(&c, &t, "Clara").await;
    assert_eq!(clara["listeners"], json!([]), "no port left");
    let v = done(&c, &t).await;
    assert_eq!(
        v["listeners"],
        json!([{ "id": 1, "name": "edge", "enabled": true,
            "ports": { "first": 30000, "last": 30001 }, "paths": false, "left_out": 1 }])
    );
    let file = disk(&c);
    assert!(file.contains("0.0.0.0:30000") && file.contains("0.0.0.0:30001"));
    assert!(!file.contains("the-listeners") && !file.contains(":4433"));
    let at = |u: &Value| format!("edge.{}.", u["id"].as_str().unwrap());
    assert!(names(&c)[0].starts_with(&at(&anna)), "{:?}", names(&c));

    // Their own link, under the listener's name; the listener has none.
    let (st, v) = link(&c, &t, 1, &anna).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let first = v["links"][0]["uri"].as_str().unwrap().to_owned();
    assert!(first.ends_with("@vpn.example.com:30000#edge"), "{first}");
    let (_, v) = link(&c, &t, 1, &boris).await;
    assert!(v["links"][0]["uri"].as_str().unwrap().contains(":30001#"));
    assert_eq!(link(&c, &t, 1, &clara).await.0, StatusCode::NOT_FOUND);
    let body = json!({ "host": "vpn.example.com" }).to_string();
    let req = post("/abc123/api/v1/entries/1/share", &body);
    assert_eq!(send(&c, &t, req).await.0, StatusCode::UNPROCESSABLE_ENTITY);

    // More ports: the links stay good, and Clara gets in.
    let rev = edit(&c, &t, share_with(1, 30000, 30009), rev).await;
    assert_eq!(names(&c).len(), 3);
    assert_eq!(link(&c, &t, 1, &anna).await.1["links"][0]["uri"], first);
    let (_, v) = send(&c, &t, get(ENTRIES)).await;
    assert_eq!(v["rows"][0]["users"], 3);
    assert_eq!(
        v["rows"][0]["user_ports"],
        json!({ "first": 30000, "last": 30009 })
    );
    assert_eq!(v["rows"][0]["entry"]["address"], "0.0.0.0:4433");

    // An edit reaches every copy; one that leaves nothing to share doesn't.
    let mut entry = v["rows"][0]["entry"].clone();
    entry["name"] = "renamed".into();
    let body = json!({ "entry": entry }).to_string();
    let rev = edit(&c, &t, put("/abc123/api/v1/entries/1", &body), rev).await;
    assert!(names(&c).iter().all(|n| n.starts_with("renamed.")));
    entry["protocol"] = json!({ "type": "socks" });
    let body = json!({ "entry": entry }).to_string();
    let req = put("/abc123/api/v1/entries/1", &body);
    let (st, v) = send(&c, &t, if_match(req, rev)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert!(
        v["message"].as_str().unwrap().contains("shared with users"),
        "{v}"
    );

    // Another listener where a user's is, and other users' ports.
    let entry =
        json!({ "name": "other", "address": "0.0.0.0:30001", "protocol": { "type": "socks" } });
    let body = json!({ "entry": entry }).to_string();
    let (st, v) = send(&c, &t, if_match(post(ENTRIES, &body), rev)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert!(v.to_string().contains("a user of renamed"), "{v}");
    let rev = shadowsocks(&c, &t, "second", rev).await;
    let (st, v) = send(&c, &t, if_match(share_with(2, 30009, 30019), rev)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert!(
        v["message"]
            .as_str()
            .unwrap()
            .contains("users of listener renamed"),
        "{v}"
    );

    // No longer shared: the listener runs as it is written.
    let rev = edit(&c, &t, sharing(false, &[]), rev).await;
    assert_eq!(names(&c), ["renamed", "second"]);
    assert!(disk(&c).contains("the-listeners"));
    // Shared again: other credentials.
    edit(&c, &t, share_with(1, 30000, 30009), rev).await;
    assert_ne!(link(&c, &t, 1, &anna).await.1["links"][0]["uri"], first);
    c.shutdown().await;
}

#[tokio::test]
async fn a_users_access_is_narrowed() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = shadowsocks(&c, &t, "one", 0).await;
    let rev = edit(&c, &t, share_with(1, 30000, 30009), rev).await;
    let rev = shadowsocks(&c, &t, "two", rev).await;
    let body = json!({ "name": "Anna", "access": [1, 2] }).to_string();
    let (st, v) = send(&c, &t, post(USERS, &body)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "not shared: {v}");
    edit(&c, &t, share_with(2, 30010, 30019), rev).await;
    let body = json!({ "name": "Anna", "access": [2] }).to_string();
    let (st, anna) = send(&c, &t, post(USERS, &body)).await;
    assert_eq!(st, StatusCode::CREATED, "{anna}");
    assert_eq!(anna["access"], json!([2]));
    assert_eq!(anna["listeners"][0]["id"], 2);
    let v = done(&c, &t).await;
    assert_eq!(v["listeners"][0]["left_out"], 0);
    let ends = |c: &Ctx| -> Vec<String> {
        let names = names(c);
        names
            .iter()
            .map(|n| n.split('.').next().unwrap().to_owned())
            .collect()
    };
    assert_eq!(ends(&c), ["two"]);
    assert_eq!(link(&c, &t, 1, &anna).await.0, StatusCode::NOT_FOUND);

    let (_, anna) = change(&c, &t, &anna, json!({ "access": [1] })).await;
    done(&c, &t).await;
    assert_eq!(
        (ends(&c), &anna["access"]),
        (vec!["one".to_owned()], &json!([1]))
    );
    assert_eq!(link(&c, &t, 1, &anna).await.0, StatusCode::OK);
    let (_, anna) = change(&c, &t, &anna, json!({ "access": null })).await;
    done(&c, &t).await;
    assert_eq!(ends(&c), ["one", "two"]);
    change(&c, &t, &anna, json!({ "access": [] })).await;
    done(&c, &t).await;
    assert!(ends(&c).is_empty());
    c.shutdown().await;
}

#[tokio::test]
async fn a_users_password_is_only_in_their_link() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let rev = shadowsocks(&c, &t, "edge", 0).await;
    edit(&c, &t, share_with(1, 30000, 30009), rev).await;
    let anna = add(&c, &t, "Anna").await;
    done(&c, &t).await;
    let file = disk(&c);
    let password = file
        .lines()
        .find_map(|l| l.trim().strip_prefix("password: "))
        .unwrap()
        .trim_matches('"');
    let secret = hex::encode(&access(&c.db).await.unwrap().seats[0].secret);

    let body = json!({ "name": "reader", "scope": "read" }).to_string();
    let (_, v) = send(&c, &t, post("/abc123/api/v1/tokens", &body)).await;
    let read = format!("Bearer {}", v["token"].as_str().unwrap());
    let live = c.pipeline.status().live_revision.unwrap();
    for at in [
        USERS,
        ENTRIES,
        "/abc123/api/v1/config",
        "/abc123/api/v1/config/revisions",
        uri(format!("/abc123/api/v1/config/revisions/{live}")),
        "/abc123/api/v1/status",
    ] {
        let r = get(at).header("authorization", &read).send(&c.app).await;
        assert_eq!(r.status(), StatusCode::OK, "{at}");
        let theirs = text(r).await;
        assert!(
            !theirs.contains(password) && !theirs.contains(&secret),
            "{at}"
        );
        // The file itself is the operator's to see; nothing else has it.
        if !at.ends_with("/config") {
            let mine = text(get(at).cookie(&t).send(&c.app).await).await;
            assert!(!mine.contains(password), "{at}");
        }
    }
    // Nor when shoes quotes it.
    let hub = c.state.hub();
    let secrets = shoes_admin::service::reads::live_secrets(hub)
        .await
        .unwrap();
    assert!(secrets.iter().any(|s| s == password));

    let at = uri(format!("{USERS}/{}/rotate", anna["id"].as_str().unwrap()));
    let before = names(&c);
    send(&c, &t, post(at, "")).await;
    done(&c, &t).await;
    assert!(!disk(&c).contains(password));
    assert_ne!(names(&c), before);
    c.shutdown().await;
}

/// A controller with `open` tunnels: (id, the listener's name).
async fn controller(
    open: std::sync::Arc<std::sync::Mutex<Vec<(String, String)>>>,
) -> std::net::SocketAddr {
    use axum::extract::Path;
    use axum::routing::delete;
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = l.local_addr().unwrap();
    let of_paths = open.clone();
    let end = async move |Path(name): Path<String>| {
        open.lock().unwrap().retain(|(_, n)| *n != name);
        StatusCode::NO_CONTENT
    };
    // A path's tunnels are listed under `<name> <scope>`.
    let end_path = async move |Path((name, scope)): Path<(String, String)>| {
        let at = format!("{name} {scope}");
        of_paths.lock().unwrap().retain(|(_, n)| *n != at);
        StatusCode::NO_CONTENT
    };
    let app = axum::Router::new()
        .route("/inbounds/{name}/connections", delete(end))
        .route(
            "/inbounds/{name}/scopes/{scope}/connections",
            delete(end_path),
        );
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    at
}

#[tokio::test]
async fn the_connections_of_who_is_cut_off_are_ended() {
    let open = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let c = common::ctx_with(false, controller(open.clone()).await).await;
    let timing = shoes_admin::cutoff::Timing {
        again: Duration::from_millis(200),
        ..Default::default()
    };
    tokio::spawn(shoes_admin::cutoff::keep_out(
        c.pipeline.doors(),
        c.state.controller(),
        timing,
    ));
    let t = login(&c).await;
    let rev = shadowsocks(&c, &t, "edge 1/2", 0).await;
    let rev = edit(&c, &t, share_with(1, 30000, 30009), rev).await;
    let anna = add(&c, &t, "Anna").await;
    add(&c, &t, "Boris").await;
    done(&c, &t).await;
    let [a, b] = names(&c).try_into().unwrap();
    let connect = |ids: &[(&str, &str)]| {
        let mut open = open.lock().unwrap();
        open.extend(ids.iter().map(|(i, n)| (i.to_string(), n.to_string())));
    };
    let left = async |want: &[&str]| {
        let mut ids = Vec::new();
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let open = open.lock().unwrap();
            ids = open.iter().map(|(i, _)| i.clone()).collect::<Vec<_>>();
            if ids == want {
                return;
            }
        }
        panic!("{ids:?} instead of {want:?}");
    };
    connect(&[("a1", &a), ("a2", &a), ("b1", &b), ("x", "edge 1/2")]);
    left(&["a1", "a2", "b1", "x"]).await;

    let (_, anna) = change(&c, &t, &anna, json!({ "enabled": false })).await;
    done(&c, &t).await;
    left(&["b1", "x"]).await;
    // Accepted late, by a shoes that was slow to reload.
    connect(&[("a3", &a)]);
    left(&["b1", "x"]).await;
    // Let in again.
    change(&c, &t, &anna, json!({ "enabled": true })).await;
    done(&c, &t).await;
    connect(&[("a4", &a)]);
    left(&["b1", "x", "a4"]).await;

    // A new name for the listener cuts nobody off; new keys do.
    let (_, v) = send(&c, &t, get(ENTRIES)).await;
    let mut entry = v["rows"][0]["entry"].clone();
    entry["name"] = "renamed".into();
    let body = json!({ "entry": entry }).to_string();
    let rev = edit(&c, &t, put("/abc123/api/v1/entries/1", &body), rev).await;
    left(&["b1", "x", "a4"]).await;
    let at = uri(format!("{USERS}/{}/rotate", anna["id"].as_str().unwrap()));
    send(&c, &t, post(at, "")).await;
    done(&c, &t).await;
    left(&["b1", "x"]).await;
    // Nor is anyone on the listener once it isn't shared.
    edit(&c, &t, sharing(false, &[]), rev).await;
    left(&["x"]).await;
    c.shutdown().await;
}

#[tokio::test]
async fn only_the_path_of_who_is_cut_off_is_ended() {
    let open = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let c = common::ctx_with(false, controller(open.clone()).await).await;
    let timing = shoes_admin::cutoff::Timing {
        again: Duration::from_millis(200),
        ..Default::default()
    };
    tokio::spawn(shoes_admin::cutoff::keep_out(
        c.pipeline.doors(),
        c.state.controller(),
        timing,
    ));
    let t = login(&c).await;
    let rev = websocket(&c, &t).await;
    edit(&c, &t, sharing(true, &[]), rev).await;
    let anna = add(&c, &t, "Anna").await;
    let boris = add(&c, &t, "Boris").await;
    done(&c, &t).await;
    let [name] = names(&c).try_into().unwrap();
    let at = |n: u16| format!("{name} root/websocket/{n}");
    let connect = |id: &str, n: u16| open.lock().unwrap().push((id.to_owned(), at(n)));
    let left = async |want: &[&str]| {
        let mut ids = Vec::new();
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let open = open.lock().unwrap();
            ids = open.iter().map(|(i, _)| i.clone()).collect::<Vec<_>>();
            if ids == want {
                return;
            }
        }
        panic!("{ids:?} instead of {want:?}");
    };
    open.lock().unwrap().push(("x".into(), "cdn".into()));
    connect("a1", 0);
    connect("b1", 1);
    left(&["x", "a1", "b1"]).await;
    // New credentials are at another place, which nobody ends.
    let at = uri(format!("{USERS}/{}/rotate", anna["id"].as_str().unwrap()));
    send(&c, &t, post(at, "")).await;
    done(&c, &t).await;
    connect("a2", 2);
    left(&["x", "b1", "a2"]).await;
    delete(&c, &t, &boris).await;
    done(&c, &t).await;
    left(&["x", "a2"]).await;
    c.shutdown().await;
}

/// A controller that answers `GET /connections` with what is in `answer`.
async fn counting(answer: std::sync::Arc<std::sync::Mutex<Value>>) -> std::net::SocketAddr {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = l.local_addr().unwrap();
    let get = async move || axum::Json(answer.lock().unwrap().clone());
    let app = axum::Router::new().route("/connections", axum::routing::get(get));
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    at
}

fn meter(c: &Ctx) -> Meter {
    Meter::new(
        c.db.clone(),
        c.supervisor.clone(),
        c.state.controller(),
        c.state.uncounted.clone(),
    )
}

fn scope(inbound: &str, up: u64, down: u64) -> Value {
    json!({ "inbound": inbound, "scope": "root", "upload": up, "download": down })
}

fn peer_total(inbound: &str, key: &str, up: u64, down: u64) -> Value {
    json!({ "inbound": inbound, "publicKey": key, "upload": up, "download": down,
        "lastHandshake": "2026-12-08T10:00:00Z" })
}

/// The last two days, in two points.
fn lately(more: &str) -> Req {
    let from = (shoes_admin::accounts::now_secs() / 3600 + 1) * 3600 - 2 * 86400;
    get(uri(format!(
        "/abc123/api/v1/usage?from={from}&step=86400&points=2{more}"
    )))
}

/// Each user's name and the bytes they moved, up and down.
async fn moved(c: &Ctx, t: &str) -> Vec<(String, u64, u64)> {
    let (st, v) = send(c, t, lately("")).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let of = |u: &Value| {
        let total = |k: &str| u["total"][k].as_u64().unwrap();
        let name = u["name"].as_str().unwrap().to_owned();
        (name, total("upload"), total("download"))
    };
    v["users"].as_array().unwrap().iter().map(of).collect()
}

fn is(name: &str, up: u64, down: u64) -> (String, u64, u64) {
    (name.to_owned(), up, down)
}

/// Waits for a shoes other than `pid`; the one that runs then.
async fn another(c: &Ctx, pid: Option<u32>) -> Option<u32> {
    for _ in 0..200 {
        let now = c.supervisor.status().pid;
        if now.is_some() && now != pid {
            return now;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("shoes didn't start");
}

#[tokio::test]
async fn what_users_move_is_credited_to_them() {
    let answer = std::sync::Arc::new(std::sync::Mutex::new(json!({})));
    let c = common::ctx_with(false, counting(answer.clone()).await).await;
    let says = |scopes: Vec<Value>| {
        *answer.lock().unwrap() =
            json!({ "connections": [], "shoesScopeTotals": scopes, "shoesPeerTotals": [] });
    };
    let t = login(&c).await;
    another(&c, None).await;
    let rev = shadowsocks(&c, &t, "edge", 0).await;
    let rev = edit(&c, &t, share_with(1, 30000, 30009), rev).await;
    let anna = add(&c, &t, "Anna").await;
    let boris = add(&c, &t, "Boris").await;
    done(&c, &t).await;
    let [a, b] = names(&c).try_into().unwrap();
    let mut meter = meter(&c);

    // A shoes that doesn't count.
    let (_, v) = send(&c, &t, lately("")).await;
    assert_eq!(v["counted"], true);
    meter.read().await.unwrap();
    let (_, v) = send(&c, &t, lately("")).await;
    assert_eq!(v["counted"], false);
    assert_eq!(v["users"], json!([]));

    // Every scope of theirs, and of nobody else.
    let mut other = scope(&a, 1, 2);
    other["scope"] = "root/tls/x".into();
    says(vec![
        scope(&a, 10, 100),
        other,
        scope(&b, 3, 4),
        scope("edge", 900, 900),
        scope("x.0123456789abcdef.89abcdef", 900, 900),
    ]);
    meter.read().await.unwrap();
    meter.read().await.unwrap();
    assert_eq!(
        moved(&c, &t).await,
        [is("Anna", 11, 102), is("Boris", 3, 4)]
    );
    let (_, v) = send(&c, &t, lately("")).await;
    assert_eq!(v["counted"], true);
    let u = &v["users"][0];
    assert_eq!(u["id"], anna["id"]);
    let traffic = json!({ "upload": 11, "download": 102 });
    assert_eq!(
        u["points"],
        json!([{ "upload": 0, "download": 0 }, traffic])
    );
    assert_eq!(
        u["listeners"],
        json!([{ "id": 1, "name": "edge", "traffic": traffic }])
    );

    // What they move on is what counts.
    says(vec![scope(&a, 20, 200), scope(&b, 3, 1004)]);
    meter.read().await.unwrap();
    assert_eq!(
        moved(&c, &t).await,
        [is("Anna", 21, 202), is("Boris", 3, 1004)]
    );

    // A new name for the listener, then new passwords: the old copy's last
    // bytes are still theirs, and the listener's.
    let (_, v) = send(&c, &t, get(ENTRIES)).await;
    let mut entry = v["rows"][0]["entry"].clone();
    entry["name"] = "renamed".into();
    let body = json!({ "entry": entry }).to_string();
    let rev = edit(&c, &t, put("/abc123/api/v1/entries/1", &body), rev).await;
    let at = uri(format!("{USERS}/{}/rotate", anna["id"].as_str().unwrap()));
    send(&c, &t, post(at, "")).await;
    done(&c, &t).await;
    let a2 = names(&c).remove(0);
    assert!(a2.starts_with("renamed.") && a2 != a, "{a2}");
    says(vec![
        scope(&a, 21, 201),
        scope(&a2, 1, 1),
        scope(&b, 3, 1004),
    ]);
    meter.read().await.unwrap();
    assert_eq!(moved(&c, &t).await[0], is("Anna", 23, 204));
    let (_, v) = send(&c, &t, lately("")).await;
    let listeners = v["users"][0]["listeners"].as_array().unwrap();
    assert_eq!(listeners.len(), 1, "{v}");
    assert_eq!(listeners[0]["name"], "renamed");

    // shoes starts again, and so do its counts: past where they were, for one.
    let pid = c.supervisor.restart_now();
    another(&c, pid).await;
    says(vec![scope(&a2, 7, 300), scope(&b, 1, 1)]);
    meter.read().await.unwrap();
    assert_eq!(
        moved(&c, &t).await,
        [is("Anna", 30, 504), is("Boris", 4, 1005)]
    );

    // One user's alone, and one whom there isn't.
    let one = format!("&user={}", boris["id"].as_str().unwrap());
    let (_, v) = send(&c, &t, lately(&one)).await;
    assert_eq!(v["users"].as_array().unwrap().len(), 1);
    assert_eq!(v["users"][0]["name"], "Boris");
    let (st, _) = send(&c, &t, lately("&user=0")).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // No longer shared; then no longer there.
    edit(&c, &t, sharing(false, &[]), rev).await;
    let (_, v) = send(&c, &t, lately("")).await;
    assert_eq!(v["users"][1]["listeners"][0].get("id"), None, "{v}");
    assert_eq!(delete(&c, &t, &anna).await, StatusCode::NO_CONTENT);
    says(vec![scope(&a2, 9, 900), scope(&b, 1, 1)]);
    meter.read().await.unwrap();
    assert_eq!(moved(&c, &t).await, [is("Boris", 4, 1005)]);
    c.shutdown().await;
}

#[tokio::test]
async fn what_wireguard_users_move_is_counted_once() {
    let answer = std::sync::Arc::new(std::sync::Mutex::new(json!({})));
    let c = common::ctx_with(false, counting(answer.clone()).await).await;
    let says = |scopes: Vec<Value>, peers: Vec<Value>| {
        *answer.lock().unwrap() = json!({ "shoesScopeTotals": scopes, "shoesPeerTotals": peers });
    };
    let t = login(&c).await;
    another(&c, None).await;
    let (rev, keys) = listener(&c, &t, &["phone", "tv"]).await;
    let (_, v) = send(&c, &t, get(ENTRIES)).await;
    let name = v["rows"][0]["entry"]["name"].as_str().unwrap().to_owned();
    let mut meter = meter(&c);

    // As a client, the phone's traffic is nobody's.
    let (phone, tv) = (&keys[0], &keys[1]);
    let totals = |phone_down, tv_down| {
        says(
            vec![scope(&name, 10, phone_down + tv_down)],
            vec![
                peer_total(&name, phone, 5, phone_down),
                peer_total(&name, tv, 5, tv_down),
                peer_total("other", phone, 900, 900),
            ],
        );
    };
    totals(1000, 1000);
    meter.read().await.unwrap();
    edit(&c, &t, sharing(true, std::slice::from_ref(phone)), rev).await;
    done(&c, &t).await;
    totals(1200, 2000);
    meter.read().await.unwrap();
    assert_eq!(moved(&c, &t).await, [is("phone", 0, 200)]);

    // New keys: what the old one moved last is theirs too.
    let (_, v) = send(&c, &t, get(USERS)).await;
    let user = &v["users"][0];
    let at = uri(format!("{USERS}/{}/rotate", user["id"].as_str().unwrap()));
    let (_, user) = send(&c, &t, post(at, "")).await;
    done(&c, &t).await;
    says(
        vec![],
        vec![
            peer_total(&name, phone, 6, 1200),
            peer_total(&name, &key(&user), 1, 1),
        ],
    );
    // A hub that stops reads once more.
    let (stop, stopped) = tokio::sync::oneshot::channel();
    drop(stop);
    meter.run(stopped).await;
    assert_eq!(moved(&c, &t).await, [is("phone", 2, 201)]);
    c.shutdown().await;
}

#[tokio::test]
async fn usage_is_for_those_who_may_read_and_ask_right() {
    let c = ctx(false).await;
    let t = login(&c).await;
    assert_eq!(
        lately("").send(&c.app).await.status(),
        StatusCode::UNAUTHORIZED
    );
    let body = json!({ "name": "ci", "scope": "read" }).to_string();
    let (_, v) = send(&c, &t, post("/abc123/api/v1/tokens", &body)).await;
    let bearer = format!("Bearer {}", v["token"].as_str().unwrap());
    let r = lately("").header("authorization", &bearer).send(&c.app);
    assert_eq!(r.await.status(), StatusCode::OK);
    for bad in [
        "from=0&step=90&points=2",
        "from=0&step=0&points=2",
        "from=0&step=4294967280&points=2",
        "from=0&step=60&points=0",
        "from=0&step=60&points=401",
        "from=-1&step=60&points=1",
        "from=9223372036854775807&step=60&points=1",
    ] {
        let at = uri(format!("/abc123/api/v1/usage?{bad}"));
        let (st, v) = send(&c, &t, get(at)).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {v}");
    }
    let (st, _) = send(&c, &t, get("/abc123/api/v1/usage?from=0")).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    c.shutdown().await;
}
