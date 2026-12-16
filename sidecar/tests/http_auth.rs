mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::{Ctx, LOGIN, PW, ctx, get, good_login, login, peer, post, text};
use tower::ServiceExt;

const ME: &str = "/abc123/api/v1/auth/me";
const LOGOUT: &str = "/abc123/api/v1/auth/logout";
const PASSWORD: &str = "/abc123/api/v1/auth/password";

#[tokio::test]
async fn login_sets_cookie_with_flags() {
    let c = ctx(true).await;
    let r = post(LOGIN, &good_login()).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    let cookie = r.headers()["set-cookie"].to_str().unwrap().to_string();
    for part in [
        "HttpOnly",
        "SameSite=Strict",
        "Path=/abc123/",
        "Max-Age=604800",
        "Secure",
    ] {
        assert!(cookie.contains(part), "{part} missing in {cookie}");
    }
    let c = ctx(false).await;
    let r = post(LOGIN, &good_login()).send(&c.app).await;
    let cookie = r.headers()["set-cookie"].to_str().unwrap();
    assert!(!cookie.contains("Secure"), "{cookie}");
    assert!(cookie.contains("HttpOnly"));
}

#[tokio::test]
async fn me_requires_session() {
    let c = ctx(false).await;
    let r = get(ME).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(text(r).await, r#"{"message":"Not signed in"}"#);
    let r = get(ME).cookie("bogus").send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    let t = login(&c).await;
    let r = get(ME).cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(text(r).await, r#"{"username":"admin"}"#);
}

/// The panel's check on every load: a 200 either way, so a signed-out
/// browser's console holds no error. A token is never a session here.
#[tokio::test]
async fn session_state_answers_200_signed_in_or_out() {
    const SESSION: &str = "/abc123/api/v1/auth/session";
    let c = ctx(false).await;
    for req in [get(SESSION), get(SESSION).cookie("bogus")] {
        let r = req.send(&c.app).await;
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.headers()["cache-control"], "no-store");
        assert_eq!(text(r).await, r#"{"username":null}"#);
    }
    let t = login(&c).await;
    let r = get(SESSION).cookie(&t).send(&c.app).await;
    assert_eq!(text(r).await, r#"{"username":"admin"}"#);
    let r = get(SESSION)
        .header("authorization", "Bearer shp_whatever")
        .send(&c.app)
        .await;
    assert_eq!(text(r).await, r#"{"username":null}"#);
    let r = post(LOGOUT, "{}").cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    let r = get(SESSION).cookie(&t).send(&c.app).await;
    assert_eq!(text(r).await, r#"{"username":null}"#);
}

#[tokio::test]
async fn wrong_password_401_then_429_after_five() {
    let c = ctx(false).await;
    let bad = r#"{"username":"admin","password":"nope"}"#;
    for _ in 0..5 {
        let r = post(LOGIN, bad).send(&c.app).await;
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(text(r).await, r#"{"message":"Wrong username or password"}"#);
    }
    let r = post(LOGIN, bad).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    let wait: u64 = r.headers()["retry-after"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((800..=900).contains(&wait), "{wait}");
    assert_eq!(
        text(r).await,
        r#"{"message":"Too many attempts, try again in 15 minutes"}"#
    );
    // The right password is refused too while limited, but other IPs are fine.
    let r = post(LOGIN, &good_login()).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    let r = post(LOGIN, &good_login()).ip("10.0.0.2").send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    // Only real wrong-password attempts are audited.
    let n: i64 =
        c.db.call(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM audit_log WHERE action = 'login_failed'",
                [],
                |r| r.get(0),
            )
        })
        .await
        .unwrap();
    assert_eq!(n, 5);
}

#[tokio::test]
async fn logout_invalidates_cookie() {
    let c = ctx(false).await;
    let t = login(&c).await;
    let r = post(LOGOUT, "{}").cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    let cookie = r.headers()["set-cookie"].to_str().unwrap();
    assert!(cookie.starts_with("shoes_admin_session=;"), "{cookie}");
    assert!(cookie.contains("Max-Age=0"));
    assert!(cookie.contains("Path=/abc123/"));
    let r = get(ME).cookie(&t).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn password_change_ends_other_sessions() {
    let c = ctx(false).await;
    let a = login(&c).await;
    let b = login(&c).await;
    let body = format!(r#"{{"current":"{PW}","new":"a-brand-new-password"}}"#);
    let r = post(PASSWORD, &body).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        get(ME).cookie(&b).send(&c.app).await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        get(ME).cookie(&a).send(&c.app).await.status(),
        StatusCode::OK
    );
    // New password works, old does not.
    let new = r#"{"username":"admin","password":"a-brand-new-password"}"#;
    assert_eq!(
        post(LOGIN, new).send(&c.app).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        post(LOGIN, &good_login()).send(&c.app).await.status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn password_change_wrong_current_is_401() {
    let c = ctx(false).await;
    let a = login(&c).await;
    let body = r#"{"current":"wrong","new":"a-brand-new-password"}"#;
    let r = post(PASSWORD, body).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    let r = post(PASSWORD, body).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(text(r).await, r#"{"message":"Not signed in"}"#);
}

#[tokio::test]
async fn wrong_current_password_is_rate_limited() {
    let c = ctx(false).await;
    let a = login(&c).await;
    let body = r#"{"current":"wrong","new":"a-brand-new-password"}"#;
    for _ in 0..5 {
        let r = post(PASSWORD, body).cookie(&a).send(&c.app).await;
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(text(r).await, r#"{"message":"Current password is wrong"}"#);
    }
    let r = post(PASSWORD, body).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    let wait: u64 = r.headers()["retry-after"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((800..=900).contains(&wait), "{wait}");
    assert_eq!(
        text(r).await,
        r#"{"message":"Too many attempts, try again in 15 minutes"}"#
    );
    // The right current password is refused too while limited.
    let good = format!(r#"{{"current":"{PW}","new":"a-brand-new-password"}}"#);
    let r = post(PASSWORD, &good).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    let n: i64 =
        c.db.call(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM audit_log WHERE action = 'password_change_failed'",
                [],
                |r| r.get(0),
            )
        })
        .await
        .unwrap();
    assert_eq!(n, 5);
}

#[tokio::test]
async fn short_new_password_rejected() {
    let c = ctx(false).await;
    let a = login(&c).await;
    let body = format!(r#"{{"current":"{PW}","new":"short"}}"#);
    let r = post(PASSWORD, &body).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        text(r).await,
        r#"{"message":"New password must be at least 12 characters"}"#
    );
    // 11 multi-byte chars is still too short; 12 is enough.
    let body = format!(r#"{{"current":"{PW}","new":"ééééééééééé"}}"#);
    let r = post(PASSWORD, &body).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    let body = format!(r#"{{"current":"{PW}","new":"éééééééééééé"}}"#);
    let r = post(PASSWORD, &body).cookie(&a).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn cross_origin_post_refused() {
    let c = ctx(false).await;
    let r = post(LOGIN, &good_login())
        .origin("https://evil.example")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        text(r).await,
        r#"{"message":"Cross-origin request refused"}"#
    );
    // Same host:port passes, whatever the scheme or case.
    let r = post(LOGIN, &good_login())
        .origin("https://PANEL.example:8443")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    let r = post(LOGIN, &good_login())
        .origin("https://panel.example")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    let r = post(LOGIN, &good_login()).origin("null").send(&c.app).await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn body_requires_json_content_type() {
    let c = ctx(false).await;
    for ct in ["text/plain", "application/x-www-form-urlencoded"] {
        let body = good_login();
        let mut req = Request::post(LOGIN)
            .header("host", "panel.example:8443")
            .header("content-type", ct)
            .header("content-length", body.len())
            .body(Body::from(body))
            .unwrap();
        req.extensions_mut().insert(peer("10.0.0.1"));
        let r = c.app.clone().oneshot(req).await.unwrap();
        assert_eq!(r.status(), StatusCode::FORBIDDEN, "{ct}");
    }
    let body = good_login();
    let mut req = Request::post(LOGIN)
        .header("host", "panel.example:8443")
        .header("content-type", "application/json; charset=utf-8")
        .header("content-length", body.len())
        .body(Body::from(body))
        .unwrap();
    req.extensions_mut().insert(peer("10.0.0.1"));
    let r = c.app.clone().oneshot(req).await.unwrap();
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    // No body, no content type needed.
    let mut req = Request::post(LOGOUT)
        .header("host", "panel.example:8443")
        .body(Body::empty())
        .unwrap();
    req.extensions_mut().insert(peer("10.0.0.1"));
    let r = c.app.clone().oneshot(req).await.unwrap();
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
}

/// HTTP/2 can send a body with neither Content-Length nor Transfer-Encoding;
/// it still has to be JSON.
#[tokio::test]
async fn body_without_length_headers_requires_json() {
    let c = ctx(false).await;
    let send = |ct: &'static str| {
        let app = c.app.clone();
        async move {
            let chunks = futures_util::stream::iter([Ok::<_, std::io::Error>(
                axum::body::Bytes::from(good_login()),
            )]);
            let mut req = Request::post(LOGIN)
                .header("host", "panel.example:8443")
                .header("content-type", ct)
                .body(Body::from_stream(chunks))
                .unwrap();
            assert!(req.headers().get("content-length").is_none());
            req.extensions_mut().insert(peer("10.0.0.1"));
            app.oneshot(req).await.unwrap().status()
        }
    };
    assert_eq!(send("text/plain").await, StatusCode::FORBIDDEN);
    assert_eq!(send("application/json").await, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn sec_fetch_site_cross_site_refused() {
    let c = ctx(false).await;
    for site in ["cross-site", "Cross-Site"] {
        let r = post(LOGIN, &good_login())
            .header("sec-fetch-site", site)
            .send(&c.app)
            .await;
        assert_eq!(r.status(), StatusCode::FORBIDDEN, "{site}");
        assert_eq!(
            text(r).await,
            r#"{"message":"Cross-origin request refused"}"#
        );
    }
    // Even with a matching Origin.
    let r = post(LOGOUT, "{}")
        .origin("https://panel.example:8443")
        .header("sec-fetch-site", "cross-site")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::FORBIDDEN);
    for site in ["same-origin", "same-site", "none"] {
        let r = post(LOGIN, &good_login())
            .header("sec-fetch-site", site)
            .send(&c.app)
            .await;
        assert_eq!(r.status(), StatusCode::NO_CONTENT, "{site}");
    }
    // Reads are not mutating; and no header at all still passes.
    let t = login(&c).await;
    let r = get(ME)
        .cookie(&t)
        .header("sec-fetch-site", "cross-site")
        .send(&c.app)
        .await;
    assert_eq!(r.status(), StatusCode::OK);
}

#[tokio::test]
async fn failed_login_audit_truncates_the_username() {
    let c = ctx(false).await;
    let long = "é".repeat(300);
    let body = format!(r#"{{"username":"{long}","password":"nope"}}"#);
    let r = post(LOGIN, &body).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    let actor: String =
        c.db.call(|conn| {
            conn.query_row(
                "SELECT actor FROM audit_log WHERE action = 'login_failed'",
                [],
                |r| r.get(0),
            )
        })
        .await
        .unwrap();
    assert_eq!(actor, "é".repeat(64));
}

async fn h2_style(c: &Ctx, origin: &str) -> StatusCode {
    let body = good_login();
    let mut req = Request::post("https://panel.example:8443/abc123/api/v1/auth/login")
        .header("origin", origin)
        .header("content-type", "application/json")
        .header("content-length", body.len())
        .body(Body::from(body))
        .unwrap();
    assert!(req.headers().get("host").is_none());
    req.extensions_mut().insert(peer("10.0.0.1"));
    c.app.clone().oneshot(req).await.unwrap().status()
}

#[tokio::test]
async fn authority_without_host_header_is_used() {
    let c = ctx(true).await;
    assert_eq!(
        h2_style(&c, "https://panel.example:8443").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        h2_style(&c, "https://evil.example").await,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_bad_logins_respect_the_limit() {
    let c = ctx(false).await;
    let bad = r#"{"username":"admin","password":"nope"}"#;
    let mut set = tokio::task::JoinSet::new();
    for _ in 0..10 {
        let app = c.app.clone();
        set.spawn(async move { post(LOGIN, bad).send(&app).await.status() });
    }
    let (mut n401, mut n429) = (0, 0);
    while let Some(s) = set.join_next().await {
        match s.unwrap() {
            StatusCode::UNAUTHORIZED => n401 += 1,
            StatusCode::TOO_MANY_REQUESTS => n429 += 1,
            other => panic!("unexpected {other}"),
        }
    }
    assert_eq!((n401, n429), (5, 5));
}
