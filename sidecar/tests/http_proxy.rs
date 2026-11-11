mod common;

use shoes_admin::tokens::Scope;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::ws::{Message as AxMessage, WebSocketUpgrade};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, Response, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{any, get};
use common::{Ctx, LOGOUT, SECRET, ctx_http, ctx_opts, ctx_with, login, peer, post, text};
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tower::ServiceExt;

const BASE: &str = "/abc123/api/v1/hosts/local/controller";

#[derive(Clone, Debug)]
struct Seen {
    method: String,
    path_and_query: String,
    headers: HeaderMap,
    body: Bytes,
}

type Log = Arc<Mutex<Vec<Seen>>>;

async fn record(log: &Log, req: Request) -> Seen {
    let (parts, body) = req.into_parts();
    let body = axum::body::to_bytes(body, 1 << 20)
        .await
        .unwrap_or_default();
    let seen = Seen {
        method: parts.method.to_string(),
        path_and_query: parts
            .uri
            .path_and_query()
            .map(|p| p.to_string())
            .unwrap_or_default(),
        headers: parts.headers,
        body,
    };
    log.lock().unwrap().push(seen.clone());
    seen
}

async fn fake_rest(State(log): State<Log>, req: Request) -> Response<Body> {
    let seen = record(&log, req).await;
    let path = seen.path_and_query.split('?').next().unwrap().to_string();
    match (seen.method.as_str(), path.as_str()) {
        ("GET", "/") => (
            [("content-type", "application/json")],
            r#"{"hello":"clash"}"#,
        )
            .into_response(),
        ("GET", "/version") => (
            [
                ("content-type", "application/json"),
                ("set-cookie", "upstream=1"),
            ],
            r#"{"version":"0.3.7"}"#,
        )
            .into_response(),
        ("GET", "/proxies/x") => (
            [("content-type", "application/json")],
            r#"{"name":"x","type":"Selector","now":"a","all":["a","b"]}"#,
        )
            .into_response(),
        ("PUT", "/proxies/x") => (
            StatusCode::BAD_REQUEST,
            [("content-type", "application/json")],
            r#"{"message":"Must be a Selector"}"#,
        )
            .into_response(),
        _ => (
            StatusCode::NOT_FOUND,
            [("content-type", "application/json")],
            r#"{"message":"Not found"}"#,
        )
            .into_response(),
    }
}

async fn fake_traffic(
    State(log): State<Log>,
    ws: WebSocketUpgrade,
    uri: axum::http::Uri,
    headers: HeaderMap,
) -> Response<Body> {
    log.lock().unwrap().push(Seen {
        method: "GET".into(),
        path_and_query: uri
            .path_and_query()
            .map(|p| p.to_string())
            .unwrap_or_default(),
        headers,
        body: Bytes::new(),
    });
    ws.on_upgrade(move |mut s| async move {
        let _ = s.send(AxMessage::Text(r#"{"up":1,"down":2}"#.into())).await;
        let _ = s.send(AxMessage::Text(r#"{"up":3,"down":4}"#.into())).await;
        let mark = |method: &str, body: Bytes| {
            log.lock().unwrap().push(Seen {
                method: method.into(),
                path_and_query: "/traffic".into(),
                headers: HeaderMap::new(),
                body,
            })
        };
        while let Some(Ok(m)) = s.recv().await {
            match m {
                AxMessage::Text(t) => mark("TEXT", Bytes::from(t.as_str().to_string())),
                AxMessage::Ping(_) => mark("PING", Bytes::new()),
                AxMessage::Close(_) => break,
                _ => {}
            }
        }
        mark("CLOSED", Bytes::new());
    })
}

/// Chunked NDJSON that sends one line and then never ends.
async fn fake_logs() -> Response<Body> {
    let first = futures_util::stream::once(async {
        Ok::<_, std::io::Error>(Bytes::from_static(
            b"{\"type\":\"info\",\"payload\":\"hi\"}\n",
        ))
    });
    (
        [("content-type", "application/x-ndjson")],
        Body::from_stream(first.chain(futures_util::stream::pending())),
    )
        .into_response()
}

/// A stream that sends one frame and then drops its socket, no close frame.
async fn fake_ws_drop(ws: WebSocketUpgrade) -> Response<Body> {
    ws.on_upgrade(|mut s| async move {
        let _ = s.send(AxMessage::Text("last".into())).await;
        drop(s);
    })
}

/// A stream that closes properly with 1000 "bye".
async fn fake_ws_bye(ws: WebSocketUpgrade) -> Response<Body> {
    ws.on_upgrade(|mut s| async move {
        let frame = axum::extract::ws::CloseFrame {
            code: 1000,
            reason: "bye".into(),
        };
        let _ = s.send(AxMessage::Close(Some(frame))).await;
        // Wait for the browser's answer to come through.
        while let Some(Ok(_)) = s.recv().await {}
    })
}

/// Never answers.
async fn fake_hang() -> Response<Body> {
    std::future::pending().await
}

/// Headers at once, then a line, a pause longer than the tests' response
/// timeout, and a second line.
async fn fake_slow_stream() -> Response<Body> {
    let lines = futures_util::stream::unfold(0, |i| async move {
        match i {
            0 => Some((Ok::<_, std::io::Error>(Bytes::from_static(b"one\n")), 1)),
            1 => {
                tokio::time::sleep(SHORT_TIMEOUT * 3).await;
                Some((Ok(Bytes::from_static(b"two\n")), 2))
            }
            _ => None,
        }
    });
    (
        [("content-type", "application/x-ndjson")],
        Body::from_stream(lines),
    )
        .into_response()
}

/// The response-header timeout of `setup_short`'s client.
const SHORT_TIMEOUT: Duration = Duration::from_millis(200);

/// An axum "controller" on 127.0.0.1:0 that records every request.
async fn fake_controller() -> (SocketAddr, Log) {
    let log: Log = Arc::default();
    let app = Router::new()
        .route("/traffic", get(fake_traffic))
        .route("/logs", get(fake_logs))
        .route("/hang", get(fake_hang))
        .route("/drop", get(fake_ws_drop))
        .route("/bye", get(fake_ws_bye))
        .route("/slow", get(fake_slow_stream))
        .fallback(any(fake_rest))
        .with_state(log.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (addr, log)
}

async fn setup() -> (Ctx, Log, String) {
    let (addr, log) = fake_controller().await;
    let c = ctx_with(false, addr).await;
    let t = login(&c).await;
    (c, log, t)
}

fn req(method: &str, uri: &str, token: Option<&str>) -> axum::http::request::Builder {
    let mut b = axum::http::Request::builder()
        .method(method)
        .uri(uri)
        .header("host", "panel.example:8443");
    if let Some(t) = token {
        b = b.header("cookie", format!("shoes_admin_session={t}"));
    }
    b
}

async fn send(c: &Ctx, r: axum::http::Request<Body>) -> Response<Body> {
    let mut r = r;
    r.extensions_mut().insert(peer("10.0.0.1"));
    c.app.clone().oneshot(r).await.unwrap()
}

fn put_json(uri: &str, token: &str, body: &str) -> axum::http::Request<Body> {
    req("PUT", uri, Some(token))
        .header("content-type", "application/json")
        .header("content-length", body.len())
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[tokio::test]
async fn proxies_get_with_bearer_and_no_origin() {
    let (c, log, _t) = setup().await;
    // An API token (spec 30): the client's Authorization never reaches the
    // controller, which gets the hub's own secret instead.
    let (token, _) = shoes_admin::tokens::create(&c.db, "ci", Scope::Read, 0)
        .await
        .unwrap()
        .unwrap();
    let uri = format!("{BASE}/proxies/x?token=leak&foo=a%20b&%74oken=leak2");
    let r = req("GET", &uri, None)
        .header("origin", "https://hub.example")
        .header("authorization", format!("Bearer {token}"))
        .header("accept", "application/json")
        .header("x-custom", "nope")
        .body(Body::empty())
        .unwrap();
    let r = send(&c, r).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["content-type"], "application/json");
    assert!(text(r).await.contains(r#""now":"a""#));

    let seen = log.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    let s = &seen[0];
    assert_eq!(s.method, "GET");
    assert_eq!(s.path_and_query, "/proxies/x?foo=a%20b");
    assert_eq!(s.headers["authorization"], format!("Bearer {SECRET}"));
    assert_eq!(s.headers.get_all("authorization").iter().count(), 1);
    assert_eq!(s.headers["accept"], "application/json");
    for h in ["origin", "cookie", "x-custom"] {
        assert!(s.headers.get(h).is_none(), "{h} leaked: {:?}", s.headers);
    }
    assert_ne!(s.headers["host"], "panel.example:8443");
    assert!(!format!("{:?}", s.headers).contains(&token), "token leaked");
}

/// A read token looks but doesn't steer; a cookie with a bad token is a 401,
/// never a session (spec 30).
#[tokio::test]
async fn a_read_token_only_reads_the_controller() {
    let (c, log, t) = setup().await;
    let (token, _) = shoes_admin::tokens::create(&c.db, "ci", Scope::Read, 0)
        .await
        .unwrap()
        .unwrap();
    let put = req("PUT", &format!("{BASE}/proxies/x"), None)
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .body(Body::from(r#"{"name":"a"}"#))
        .unwrap();
    assert_eq!(send(&c, put).await.status(), StatusCode::FORBIDDEN);
    let bad = req("GET", &format!("{BASE}/proxies/x"), Some(&t))
        .header("authorization", "Bearer shp_not-a-token")
        .body(Body::empty())
        .unwrap();
    let r = send(&c, bad).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(r.headers()["www-authenticate"], "Bearer");
    assert!(log.lock().unwrap().is_empty());
}

#[tokio::test]
async fn query_without_token_is_dropped_entirely() {
    let (c, log, t) = setup().await;
    let r = req("GET", &format!("{BASE}/version?token=leak"), Some(&t))
        .body(Body::empty())
        .unwrap();
    let r = send(&c, r).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert!(
        r.headers().get("set-cookie").is_none(),
        "upstream Set-Cookie passed"
    );
    assert_eq!(text(r).await, r#"{"version":"0.3.7"}"#);
    assert_eq!(log.lock().unwrap()[0].path_and_query, "/version");
}

#[tokio::test]
async fn passes_controller_errors_through() {
    let (c, _log, t) = setup().await;
    let r = send(
        &c,
        put_json(&format!("{BASE}/proxies/x"), &t, r#"{"name":"b"}"#),
    )
    .await;
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    assert_eq!(r.headers()["content-type"], "application/json");
    assert_eq!(text(r).await, r#"{"message":"Must be a Selector"}"#);
    // Unknown controller routes keep shoes' own 404 body.
    let r = req("GET", &format!("{BASE}/nope"), Some(&t))
        .body(Body::empty())
        .unwrap();
    let r = send(&c, r).await;
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    assert_eq!(text(r).await, r#"{"message":"Not found"}"#);
}

#[tokio::test]
async fn put_body_forwarded() {
    let (c, log, t) = setup().await;
    send(
        &c,
        put_json(&format!("{BASE}/proxies/x"), &t, r#"{"name":"b"}"#),
    )
    .await;
    let seen = log.lock().unwrap().clone();
    assert_eq!(seen[0].method, "PUT");
    assert_eq!(seen[0].body, Bytes::from_static(br#"{"name":"b"}"#));
    assert_eq!(seen[0].headers["content-type"], "application/json");
}

#[tokio::test]
async fn delete_without_body_forwarded() {
    let (c, log, t) = setup().await;
    let r = req("DELETE", &format!("{BASE}/connections/abc"), Some(&t))
        .body(Body::empty())
        .unwrap();
    send(&c, r).await;
    let seen = log.lock().unwrap().clone();
    assert_eq!(seen[0].method, "DELETE");
    assert_eq!(seen[0].path_and_query, "/connections/abc");
}

#[tokio::test]
async fn body_over_64k_is_413() {
    let (c, log, t) = setup().await;
    let big = format!(r#"{{"name":"{}"}}"#, "a".repeat(64 * 1024));
    let r = send(&c, put_json(&format!("{BASE}/proxies/x"), &t, &big)).await;
    assert_eq!(r.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(text(r).await, r#"{"message":"Request body too large"}"#);
    assert!(log.lock().unwrap().is_empty());
}

/// A chunked body (no Content-Length) is capped like a sized one.
#[tokio::test]
async fn chunked_body_over_64k_is_413() {
    let (c, log, t) = setup().await;
    let chunks = futures_util::stream::iter(
        (0..80).map(|_| Ok::<_, std::io::Error>(Bytes::from(vec![b'a'; 1024]))),
    );
    let r = req("PUT", &format!("{BASE}/proxies/x"), Some(&t))
        .header("content-type", "application/json")
        .header("transfer-encoding", "chunked")
        .body(Body::from_stream(chunks))
        .unwrap();
    let r = send(&c, r).await;
    assert_eq!(r.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(text(r).await, r#"{"message":"Request body too large"}"#);
    assert!(log.lock().unwrap().is_empty());
}

#[tokio::test]
async fn controller_root_is_proxied() {
    let (c, log, t) = setup().await;
    let r = send(
        &c,
        req("GET", &format!("{BASE}/?token=leak"), Some(&t))
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(text(r).await, r#"{"hello":"clash"}"#);
    let seen = log.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].path_and_query, "/");
    assert_eq!(seen[0].headers["authorization"], format!("Bearer {SECRET}"));
    // It needs a session like the rest.
    let r = send(
        &c,
        req("GET", &format!("{BASE}/"), None)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
}

async fn setup_short() -> (Ctx, String) {
    let (addr, _log) = fake_controller().await;
    let c = ctx_http(
        addr,
        shoes_admin::http::controller_client_with(SHORT_TIMEOUT),
    )
    .await;
    let t = login(&c).await;
    (c, t)
}

#[tokio::test]
async fn hung_controller_is_504() {
    let (c, t) = setup_short().await;
    let r = req("GET", &format!("{BASE}/hang"), Some(&t))
        .body(Body::empty())
        .unwrap();
    let r = tokio::time::timeout(Duration::from_secs(5), send(&c, r))
        .await
        .expect("answered once the timeout passed");
    assert_eq!(r.status(), StatusCode::GATEWAY_TIMEOUT);
    assert_eq!(
        text(r).await,
        r#"{"message":"shoes controller did not answer in time"}"#
    );
}

/// The timeout covers the response headers only: a stream that pauses for
/// longer than it once its headers are in is not cut.
#[tokio::test]
async fn timeout_does_not_cut_a_streaming_body() {
    let (c, t) = setup_short().await;
    let r = req("GET", &format!("{BASE}/slow"), Some(&t))
        .body(Body::empty())
        .unwrap();
    let r = send(&c, r).await;
    assert_eq!(r.status(), StatusCode::OK);
    let body = tokio::time::timeout(Duration::from_secs(5), text(r))
        .await
        .expect("body in time");
    assert_eq!(body, "one\ntwo\n");
}

#[tokio::test]
async fn requires_session() {
    let (c, log, _t) = setup().await;
    let r = req("GET", &format!("{BASE}/version"), None)
        .body(Body::empty())
        .unwrap();
    let r = send(&c, r).await;
    assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(text(r).await, r#"{"message":"Not signed in"}"#);
    assert!(log.lock().unwrap().is_empty());
}

#[tokio::test]
async fn ndjson_stream_is_not_buffered() {
    use http_body_util::BodyExt;
    let (c, _log, t) = setup().await;
    let r = req("GET", &format!("{BASE}/logs?level=info"), Some(&t))
        .body(Body::empty())
        .unwrap();
    let r = send(&c, r).await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.headers()["content-type"], "application/x-ndjson");
    let mut body = r.into_body();
    let frame = tokio::time::timeout(Duration::from_secs(5), body.frame())
        .await
        .expect("first line arrives while the stream stays open")
        .unwrap()
        .unwrap();
    assert_eq!(
        frame.into_data().unwrap(),
        Bytes::from_static(b"{\"type\":\"info\",\"payload\":\"hi\"}\n")
    );
}

#[tokio::test]
async fn unknown_api_paths_are_json_404() {
    let (c, log, t) = setup().await;
    let cases = [
        ("GET", "/abc123/api/v1/nope"),
        ("HEAD", "/abc123/api/v1/nope"),
        ("POST", "/abc123/api/v1/nope"),
        ("GET", "/abc123/api"),
    ];
    for (method, uri) in cases {
        for token in [None, Some(t.as_str())] {
            let r = send(&c, req(method, uri, token).body(Body::empty()).unwrap()).await;
            assert_eq!(r.status(), StatusCode::NOT_FOUND, "{method} {uri}");
            assert_eq!(
                r.headers()["content-type"],
                "application/json",
                "{method} {uri}"
            );
            if method != "HEAD" {
                assert_eq!(
                    text(r).await,
                    r#"{"message":"Not found"}"#,
                    "{method} {uri}"
                );
            }
        }
    }
    assert!(log.lock().unwrap().is_empty());
    // App routes still get the SPA.
    let r = send(
        &c,
        req("GET", "/abc123/settings", None)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(text(r).await, "<html></html>");
}

async fn dead_addr() -> SocketAddr {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    l.local_addr().unwrap()
}

#[tokio::test]
async fn unreachable_controller_502() {
    let c = ctx_with(false, dead_addr().await).await;
    let t = login(&c).await;
    let r = req("GET", &format!("{BASE}/version"), Some(&t))
        .body(Body::empty())
        .unwrap();
    let r = send(&c, r).await;
    assert_eq!(r.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(
        text(r).await,
        r#"{"message":"shoes controller unreachable"}"#
    );
}

/// Serve the panel on a real socket (WebSocket upgrades need one).
async fn serve(c: &Ctx) -> SocketAddr {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = c.app.clone();
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap()
    });
    addr
}

fn ws_request(
    panel: SocketAddr,
    token: &str,
) -> tokio_tungstenite::tungstenite::handshake::client::Request {
    ws_request_to(panel, token, "/traffic?interval=1000&token=leak")
}

fn ws_request_to(
    panel: SocketAddr,
    token: &str,
    path: &str,
) -> tokio_tungstenite::tungstenite::handshake::client::Request {
    let mut r = format!("ws://{panel}{BASE}{path}")
        .into_client_request()
        .unwrap();
    r.headers_mut().insert(
        "cookie",
        format!("shoes_admin_session={token}").parse().unwrap(),
    );
    r
}

async fn next_text(
    ws: &mut tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
) -> Message {
    tokio::time::timeout(Duration::from_secs(5), ws.next())
        .await
        .expect("frame in time")
        .expect("stream open")
        .expect("frame ok")
}

#[tokio::test]
async fn websocket_frames_relayed() {
    let (c, log, t) = setup().await;
    let panel = serve(&c).await;
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_request(panel, &t))
        .await
        .unwrap();
    assert_eq!(
        next_text(&mut ws).await,
        Message::Text(r#"{"up":1,"down":2}"#.into())
    );
    assert_eq!(
        next_text(&mut ws).await,
        Message::Text(r#"{"up":3,"down":4}"#.into())
    );
    ws.close(None).await.unwrap();

    let seen = log.lock().unwrap().clone();
    assert_eq!(seen[0].method, "GET");
    assert_eq!(seen[0].path_and_query, "/traffic?interval=1000");
    let h = &seen[0].headers;
    assert_eq!(h["authorization"], format!("Bearer {SECRET}"));
    for k in ["origin", "cookie"] {
        assert!(h.get(k).is_none(), "{k} leaked on upgrade: {h:?}");
    }
}

#[tokio::test]
async fn websocket_requires_session() {
    let (c, log, _t) = setup().await;
    let panel = serve(&c).await;
    let err = tokio_tungstenite::connect_async(ws_request(panel, "bogus"))
        .await
        .unwrap_err();
    match err {
        tokio_tungstenite::tungstenite::Error::Http(r) => assert_eq!(r.status(), 401),
        other => panic!("unexpected {other:?}"),
    }
    assert!(log.lock().unwrap().is_empty());
}

#[tokio::test]
async fn websocket_cross_origin_refused() {
    let (c, log, t) = setup().await;
    let panel = serve(&c).await;
    let mut r = ws_request(panel, &t);
    r.headers_mut()
        .insert("origin", "https://evil.example".parse().unwrap());
    let err = tokio_tungstenite::connect_async(r).await.unwrap_err();
    match err {
        tokio_tungstenite::tungstenite::Error::Http(r) => assert_eq!(r.status(), 403),
        other => panic!("unexpected {other:?}"),
    }
    assert!(log.lock().unwrap().is_empty());
}

/// The upstream is dialled before the browser upgrade completes, so a down
/// controller is a failed handshake (the client backs off), not a 101 that
/// closes at once.
#[tokio::test]
async fn websocket_unreachable_is_502_not_an_upgrade() {
    let c = ctx_with(false, dead_addr().await).await;
    let t = login(&c).await;
    let panel = serve(&c).await;
    let err = tokio_tungstenite::connect_async(ws_request(panel, &t))
        .await
        .unwrap_err();
    match err {
        tokio_tungstenite::tungstenite::Error::Http(r) => {
            assert_eq!(r.status(), 502);
            assert_eq!(
                r.body().as_deref(),
                Some(&br#"{"message":"shoes controller unreachable"}"#[..])
            );
        }
        other => panic!("expected an HTTP 502, got {other:?}"),
    }
}

#[tokio::test]
async fn browser_close_ends_upstream() {
    let (c, log, t) = setup().await;
    let panel = serve(&c).await;
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_request(panel, &t))
        .await
        .unwrap();
    next_text(&mut ws).await;
    ws.send(Message::Text("hello".into())).await.unwrap();
    ws.close(None).await.unwrap();
    // The relay ends and answers the close; the stream then finishes.
    let rest = tokio::time::timeout(Duration::from_secs(5), async {
        while let Some(m) = ws.next().await {
            if m.is_err() {
                break;
            }
        }
    })
    .await;
    assert!(rest.is_ok(), "browser socket never finished closing");
    // Upstream got the text frame, then the close.
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        let methods: Vec<String> = log
            .lock()
            .unwrap()
            .iter()
            .map(|s| s.method.clone())
            .collect();
        if methods.last().map(String::as_str) == Some("CLOSED") {
            assert_eq!(methods, ["GET", "TEXT", "CLOSED"]);
            assert_eq!(log.lock().unwrap()[1].body, Bytes::from_static(b"hello"));
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "upstream not closed: {methods:?}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Open streams re-check their session this often in the tests below.
const RECHECK: Duration = Duration::from_millis(100);

async fn setup_recheck() -> (Ctx, Log, String) {
    let (addr, log) = fake_controller().await;
    let c = ctx_opts(false, addr, RECHECK).await;
    let t = login(&c).await;
    (c, log, t)
}

async fn logout(c: &Ctx, token: &str) {
    let r = post(LOGOUT, "{}").cookie(token).send(&c.app).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn websocket_closes_1008_when_the_session_ends() {
    let (c, log, t) = setup_recheck().await;
    let panel = serve(&c).await;
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_request(panel, &t))
        .await
        .unwrap();
    next_text(&mut ws).await;
    next_text(&mut ws).await;
    // Still open across several re-checks while the session is live.
    assert!(
        tokio::time::timeout(RECHECK * 3, ws.next()).await.is_err(),
        "relay ended with a live session"
    );
    logout(&c, &t).await;
    match next_text(&mut ws).await {
        Message::Close(Some(f)) => {
            assert_eq!(f.code, CloseCode::Policy);
            assert_eq!(f.reason.as_str(), "session ended");
        }
        other => panic!("expected close 1008, got {other:?}"),
    }
    // The upstream socket is closed too.
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while log.lock().unwrap().last().map(|s| s.method.as_str()) != Some("CLOSED") {
        assert!(std::time::Instant::now() < deadline, "upstream not closed");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// A token's stream ends once the token is revoked (spec 30).
#[tokio::test]
async fn websocket_closes_when_its_token_is_revoked() {
    let (c, _log, _t) = setup_recheck().await;
    let (token, row) = shoes_admin::tokens::create(&c.db, "ci", Scope::Read, 0)
        .await
        .unwrap()
        .unwrap();
    let panel = serve(&c).await;
    let mut r = format!("ws://{panel}{BASE}/traffic?interval=1000")
        .into_client_request()
        .unwrap();
    r.headers_mut()
        .insert("authorization", format!("Bearer {token}").parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(r).await.unwrap();
    next_text(&mut ws).await;
    next_text(&mut ws).await;
    assert!(
        tokio::time::timeout(RECHECK * 3, ws.next()).await.is_err(),
        "relay ended with a live token"
    );
    shoes_admin::tokens::revoke(&c.db, row.id).await.unwrap();
    match next_text(&mut ws).await {
        Message::Close(Some(f)) => assert_eq!(f.code, CloseCode::Policy),
        other => panic!("expected close 1008, got {other:?}"),
    }
}

#[tokio::test]
async fn ndjson_stream_ends_when_the_session_ends() {
    use http_body_util::BodyExt;
    let (c, _log, t) = setup_recheck().await;
    let r = req("GET", &format!("{BASE}/logs?level=info"), Some(&t))
        .body(Body::empty())
        .unwrap();
    let r = send(&c, r).await;
    assert_eq!(r.status(), StatusCode::OK);
    let mut body = r.into_body();
    let first = tokio::time::timeout(Duration::from_secs(5), body.frame())
        .await
        .expect("first line in time");
    assert!(first.is_some_and(|f| f.is_ok()));
    assert!(
        tokio::time::timeout(RECHECK * 3, body.frame())
            .await
            .is_err(),
        "stream ended with a live session"
    );
    logout(&c, &t).await;
    let end = tokio::time::timeout(Duration::from_secs(5), body.frame())
        .await
        .expect("stream ends after logout");
    assert!(end.is_none(), "expected end of body, got {end:?}");
}

/// Frames from `ws` until a close frame (returned) or the stream ends (`None`).
async fn close_frame(
    ws: &mut tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
) -> Option<Option<tokio_tungstenite::tungstenite::protocol::CloseFrame>> {
    tokio::time::timeout(Duration::from_secs(5), async {
        while let Some(Ok(m)) = ws.next().await {
            if let Message::Close(f) = m {
                return Some(f);
            }
        }
        None
    })
    .await
    .expect("close in time")
}

#[tokio::test]
async fn upstream_dropping_closes_the_browser_with_1011() {
    let (c, _log, t) = setup().await;
    let panel = serve(&c).await;
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_request_to(panel, &t, "/drop"))
        .await
        .unwrap();
    assert_eq!(next_text(&mut ws).await, Message::Text("last".into()));
    let f = close_frame(&mut ws)
        .await
        .expect("a close frame")
        .expect("with a code");
    assert_eq!(f.code, CloseCode::Error);
    assert_eq!(f.reason.as_str(), "shoes controller stream failed");
}

#[tokio::test]
async fn upstream_close_is_passed_on_as_is() {
    let (c, _log, t) = setup().await;
    let panel = serve(&c).await;
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_request_to(panel, &t, "/bye"))
        .await
        .unwrap();
    let f = close_frame(&mut ws)
        .await
        .expect("a close frame")
        .expect("with a code");
    assert_eq!(f.code, CloseCode::Normal);
    assert_eq!(f.reason.as_str(), "bye");
}

#[tokio::test]
async fn browser_close_is_echoed_with_its_code_and_reason() {
    use tokio_tungstenite::tungstenite::protocol::CloseFrame;
    let (c, _log, t) = setup().await;
    let panel = serve(&c).await;
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_request(panel, &t))
        .await
        .unwrap();
    next_text(&mut ws).await;
    ws.close(Some(CloseFrame {
        code: CloseCode::Away,
        reason: "tab closed".into(),
    }))
    .await
    .unwrap();
    let f = close_frame(&mut ws)
        .await
        .expect("a close frame")
        .expect("with a code");
    assert_eq!(f.code, CloseCode::Away);
    assert_eq!(f.reason.as_str(), "tab closed");
}

#[tokio::test]
async fn relay_pings_both_sides() {
    let (addr, log) = fake_controller().await;
    let c = ctx_http(
        addr,
        shoes_admin::http::controller_client().with_ws_keepalive(Duration::from_millis(100)),
    )
    .await;
    let t = login(&c).await;
    let panel = serve(&c).await;
    let (mut ws, _) = tokio_tungstenite::connect_async(ws_request(panel, &t))
        .await
        .unwrap();
    // The browser side: a ping after the two traffic frames.
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match ws.next().await {
                Some(Ok(Message::Ping(_))) => break,
                Some(Ok(_)) => {}
                other => panic!("stream ended before a ping: {other:?}"),
            }
        }
    })
    .await
    .expect("a ping in time");
    // The controller side.
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while !log.lock().unwrap().iter().any(|s| s.method == "PING") {
        assert!(
            std::time::Instant::now() < deadline,
            "upstream never pinged"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    ws.close(None).await.unwrap();
}
