//! `ANY /api/v1/hosts/local/controller/{*path}`: the shoes controller proxy.
//!
//! The browser talks to the sidecar with its session cookie; the sidecar talks
//! to shoes with `Authorization: Bearer <controller_secret>`. Nothing else from
//! the browser crosses over: shoes refuses any `Origin` outside its
//! `cors_origins`, and the cookie and any client token must never reach it.

use std::future::Future;
use std::net::SocketAddr;
use std::time::Duration;

use axum::body::HttpBody as _;
use axum::body::{Body, Bytes};
use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::extract::ws::{self, CloseFrame, WebSocket, WebSocketUpgrade};
use axum::extract::{OriginalUri, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use http_body_util::{BodyExt, LengthLimitError, Limited};
use hyper::body::Incoming;
use hyper_util::client::legacy::Client;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::rt::TokioExecutor;
use serde::de::DeserializeOwned;
use tokio_tungstenite::tungstenite;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use super::{Actor, AppState, Need, auth};
use crate::accounts;
use crate::db::Db;
use crate::error::ApiError;

/// Shared HTTP client for the controller, with the proxy's timing.
#[derive(Clone)]
pub struct HttpClient {
    client: Client<HttpConnector, Body>,
    response_timeout: Duration,
    ws_keepalive: Duration,
}

impl HttpClient {
    /// Ping both sides of a WebSocket relay this often (tests shorten it).
    pub fn with_ws_keepalive(mut self, every: Duration) -> Self {
        self.ws_keepalive = every;
        self
    }
}

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a REST request waits for the controller's response headers.
/// The body is not timed: /logs, /connections and /traffic stream for as
/// long as the browser keeps them open.
pub const RESPONSE_TIMEOUT: Duration = Duration::from_secs(30);
const TIMED_OUT: &str = "shoes controller did not answer in time";
/// Same cap shoes' controller applies to request bodies.
const MAX_BODY: usize = 64 * 1024;
const UNREACHABLE: &str = "shoes controller unreachable";
/// How long to wait for a close handshake before dropping the sockets.
const CLOSE_GRACE: Duration = Duration::from_secs(2);
/// WebSocket close code for a relay ended by sign-out / expiry (policy violation).
const SESSION_ENDED_CODE: u16 = 1008;
const SESSION_ENDED: &str = "session ended";
/// Close code for a relay whose controller side failed (internal error).
const UPSTREAM_FAILED_CODE: u16 = 1011;
const UPSTREAM_FAILED: &str = "shoes controller stream failed";
/// How often an open relay pings the browser and the controller, so idle
/// streams survive NAT and proxy idle timeouts and a dead peer surfaces as a
/// failed write.
pub const WS_KEEPALIVE: Duration = Duration::from_secs(30);

/// Build the controller client: 5 s to connect, [`RESPONSE_TIMEOUT`] for
/// the response headers, and no overall timeout so streaming responses can
/// stay open.
pub fn controller_client() -> HttpClient {
    controller_client_with(RESPONSE_TIMEOUT)
}

/// [`controller_client`] with another response-header timeout (tests).
pub fn controller_client_with(response_timeout: Duration) -> HttpClient {
    let mut connector = HttpConnector::new();
    connector.set_connect_timeout(Some(CONNECT_TIMEOUT));
    HttpClient {
        client: Client::builder(TokioExecutor::new()).build(connector),
        response_timeout,
        ws_keepalive: WS_KEEPALIVE,
    }
}

fn json_error(status: StatusCode, message: &str) -> Response {
    (
        status,
        axum::Json(serde_json::json!({ "message": message })),
    )
        .into_response()
}

fn bearer(secret: &str) -> Result<HeaderValue, ApiError> {
    HeaderValue::from_str(&format!("Bearer {secret}"))
        .map_err(|_| ApiError::Internal(anyhow::anyhow!("controller secret is not a header value")))
}

/// Form-style percent-decoding (`+` is a space), for comparing query keys.
fn percent_decode(s: &str) -> Vec<u8> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = match b.get(i + 1..i + 3) {
            Some(&[h, l]) if b[i] == b'%' && h.is_ascii_hexdigit() && l.is_ascii_hexdigit() => {
                std::str::from_utf8(&[h, l])
                    .ok()
                    .and_then(|h| u8::from_str_radix(h, 16).ok())
            }
            _ => None,
        };
        match hex {
            Some(v) => {
                out.push(v);
                i += 3;
                continue;
            }
            None if b[i] == b'+' => out.push(b' '),
            None => out.push(b[i]),
        }
        i += 1;
    }
    out
}

/// The query minus every `token` parameter (however its key is encoded); the
/// rest is kept byte for byte, in order.
fn strip_token(query: Option<&str>) -> String {
    let kept: Vec<&str> = query
        .unwrap_or("")
        .split('&')
        .filter(|kv| !kv.is_empty())
        .filter(|kv| percent_decode(kv.split('=').next().unwrap_or("")) != b"token")
        .collect();
    if kept.is_empty() {
        String::new()
    } else {
        format!("?{}", kept.join("&"))
    }
}

/// `/<path>?<query>` to send upstream, from the browser's full URI. The path
/// stays percent-encoded exactly as the browser sent it.
fn upstream_target(state: &AppState, uri: &Uri) -> Option<String> {
    let prefix = format!(
        "/{}/api/v1/hosts/local/controller/",
        state.config.panel_path
    );
    let rest = uri.path().strip_prefix(&prefix)?;
    Some(format!("/{rest}{}", strip_token(uri.query())))
}

fn is_upgrade(headers: &HeaderMap) -> bool {
    headers
        .get(header::UPGRADE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
}

/// Resolves once the caller is gone: a session signed out, its password
/// changed or expired; a token revoked. Checks every `every`. A failed
/// lookup keeps the stream and checks again next time. Lazy: nothing runs
/// until polled.
async fn actor_ended(db: Db, actor: Actor, every: Duration) {
    let start = tokio::time::Instant::now() + every;
    let mut tick = tokio::time::interval_at(start, every);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        let gone = match &actor {
            Actor::Session(s) => {
                matches!(
                    accounts::session_account(&db, &s.raw_token, accounts::now_secs()).await,
                    Ok(None)
                )
            }
            Actor::Token(t) => matches!(crate::tokens::exists(&db, t.id).await, Ok(false)),
        };
        if gone {
            return;
        }
    }
}

pub async fn controller(
    actor: Actor,
    State(state): State<AppState>,
    OriginalUri(original): OriginalUri,
    ws: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
    req: Request,
) -> Response {
    let Some(target) = upstream_target(&state, &original) else {
        return ApiError::NotFound.into_response();
    };
    // A read token may look (GET, HEAD, the streams) but not steer.
    let reads = matches!(*req.method(), Method::GET | Method::HEAD);
    if let Err(e) = actor.require(if reads { Need::Read } else { Need::Write }) {
        return e.into_response();
    }
    let ended = actor_ended(state.db.clone(), actor, state.session_recheck);
    match ws {
        Ok(ws) => websocket(state, target, ws, &original, req.headers(), ended).await,
        // A malformed upgrade gets axum's rejection, not a REST forward.
        Err(rejection) if is_upgrade(req.headers()) => rejection.into_response(),
        Err(_) => rest(state, target, req, ended)
            .await
            .unwrap_or_else(IntoResponse::into_response),
    }
}

async fn rest(
    state: AppState,
    target: String,
    req: Request,
    ended: impl Future<Output = ()> + Send + 'static,
) -> Result<Response, ApiError> {
    let (parts, body) = req.into_parts();
    let body = match Limited::new(body, MAX_BODY).collect().await {
        Ok(c) => c.to_bytes(),
        Err(e) if e.downcast_ref::<LengthLimitError>().is_some() => {
            return Ok(json_error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Request body too large",
            ));
        }
        Err(_) => return Err(ApiError::BadRequest("Invalid request body".into())),
    };

    let mut out = axum::http::Request::builder()
        .method(parts.method)
        .uri(format!("http://{}{target}", state.config.controller_addr));
    // Allow-list: only these client headers cross over. hyper sets Host from
    // the URI and Content-Length from the body.
    for name in [header::CONTENT_TYPE, header::ACCEPT] {
        if let Some(v) = parts.headers.get(&name) {
            out = out.header(name, v);
        }
    }
    let out = out
        .header(
            header::AUTHORIZATION,
            bearer(&state.config.controller_secret)?,
        )
        .body(Body::from(body))
        .map_err(|e| ApiError::Internal(e.into()))?;

    // Only the wait for the response headers is timed (a hung controller
    // would otherwise hold the request forever); the body streams freely.
    let upstream =
        match tokio::time::timeout(state.http.response_timeout, state.http.client.request(out))
            .await
        {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => return Err(ApiError::Upstream(UNREACHABLE.into())),
            Err(_) => return Err(ApiError::GatewayTimeout(TIMED_OUT.into())),
        };
    // Status, Content-Type and the body as a stream; every other upstream
    // header (hop-by-hop, Set-Cookie, …) is dropped.
    let (up, up_body) = upstream.into_parts();
    // A body of unknown length (NDJSON /logs, /connections…) can stay open
    // indefinitely; it ends once the session does. Sized bodies pass as is.
    let body = if up_body.size_hint().exact().is_some() {
        Body::new(up_body)
    } else {
        Body::from_stream(up_body.into_data_stream().take_until(ended))
    };
    let mut res = Response::new(body);
    *res.status_mut() = up.status;
    if let Some(ct) = up.headers.get(header::CONTENT_TYPE) {
        res.headers_mut().insert(header::CONTENT_TYPE, ct.clone());
    }
    Ok(res)
}

async fn websocket(
    state: AppState,
    target: String,
    ws: WebSocketUpgrade,
    uri: &Uri,
    headers: &HeaderMap,
    ended: impl Future<Output = ()> + Send + 'static,
) -> Response {
    // Cross-site WebSocket hijacking: SameSite=Strict already keeps the cookie
    // off cross-site handshakes; refuse a foreign Origin as well.
    if let Some(origin) = headers.get(header::ORIGIN) {
        // HTTP/2 carries the host as :authority (in the URI), not Host.
        let host = uri
            .authority()
            .map(|a| a.as_str())
            .or_else(|| headers.get(header::HOST).and_then(|v| v.to_str().ok()));
        if !origin
            .to_str()
            .is_ok_and(|o| auth::origin_matches_host(o, host))
        {
            return ApiError::Forbidden("Cross-origin request refused".into()).into_response();
        }
    }
    let bearer = match bearer(&state.config.controller_secret) {
        Ok(b) => b,
        Err(e) => return e.into_response(),
    };
    let url = format!("ws://{}{target}", state.config.controller_addr);
    // Dial first: a down controller fails the browser's handshake with a 502
    // (so its reconnect backoff grows) instead of a 101 that closes at once.
    let upstream = match dial(&url, bearer).await {
        Ok(u) => u,
        Err(reason) => return json_error(StatusCode::BAD_GATEWAY, reason),
    };
    let every = state.http.ws_keepalive;
    ws.on_upgrade(move |browser| relay(browser, upstream, ended, every))
}

type Upstream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// Dial the controller's stream with only the handshake headers tungstenite
/// generates plus the Bearer token (no Origin, no cookie).
async fn dial(url: &str, bearer: HeaderValue) -> Result<Upstream, &'static str> {
    let mut req = url.into_client_request().map_err(|_| UNREACHABLE)?;
    req.headers_mut().insert(header::AUTHORIZATION, bearer);
    match tokio::time::timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(req)).await {
        Ok(Ok((s, _))) => Ok(s),
        Ok(Err(tungstenite::Error::Http(_))) => Err("shoes controller refused the stream"),
        _ => Err(UNREACHABLE),
    }
}

// axum's and tungstenite's `Utf8Bytes` wrap the same `Bytes` (axum 0.8 uses
// tungstenite 0.29, as tokio-tungstenite does here). Going through `Bytes`
// hands the buffer over without copying; `try_from` still scans it for UTF-8
// (it can't fail, the text was valid on the other side). Only tungstenite's
// unsafe `from_bytes_unchecked` would skip the scan, and axum has no such
// constructor.

fn text_up(t: ws::Utf8Bytes) -> tungstenite::Utf8Bytes {
    tungstenite::Utf8Bytes::try_from(Bytes::from(t)).unwrap_or_default()
}

fn text_down(t: tungstenite::Utf8Bytes) -> ws::Utf8Bytes {
    ws::Utf8Bytes::try_from(Bytes::from(t)).unwrap_or_default()
}

/// A browser frame for the controller; `None` for a pong, since each side
/// answers pings itself (the relay's keepalive pongs stay with the relay).
fn to_upstream(m: ws::Message) -> Option<tungstenite::Message> {
    use tungstenite::protocol::CloseFrame as TFrame;
    Some(match m {
        ws::Message::Text(t) => tungstenite::Message::Text(text_up(t)),
        ws::Message::Binary(b) => tungstenite::Message::Binary(b),
        ws::Message::Ping(b) => tungstenite::Message::Ping(b),
        ws::Message::Pong(_) => return None,
        ws::Message::Close(f) => tungstenite::Message::Close(f.map(|f| TFrame {
            code: f.code.into(),
            reason: text_up(f.reason),
        })),
    })
}

/// A controller frame for the browser; `None` for pongs and raw frames.
fn to_browser(m: tungstenite::Message) -> Option<ws::Message> {
    Some(match m {
        tungstenite::Message::Text(t) => ws::Message::Text(text_down(t)),
        tungstenite::Message::Binary(b) => ws::Message::Binary(b),
        tungstenite::Message::Ping(b) => ws::Message::Ping(b),
        tungstenite::Message::Pong(_) | tungstenite::Message::Frame(_) => return None,
        tungstenite::Message::Close(f) => ws::Message::Close(f.map(|f| CloseFrame {
            code: f.code.into(),
            reason: text_down(f.reason),
        })),
    })
}

/// A keepalive interval whose first tick is one period away.
fn keepalive(every: Duration) -> tokio::time::Interval {
    let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tick
}

/// Why a relay ended.
enum End {
    /// The browser closed, went away, or failed.
    Browser,
    /// The controller closed with a close frame (already passed on).
    UpstreamClosed,
    /// The controller's side ended without a close frame, or failed.
    UpstreamFailed,
    /// The session is gone.
    Session,
}

/// Relay frames both ways until either side closes or errors, or the session
/// ends, then close what is still open. A browser's close is passed on to the
/// controller and answered with the same code and reason (tungstenite echoes
/// it). The browser gets close 1008 "session ended" when the session ends,
/// and 1011 when the controller's side fails or ends without a close frame.
/// Both sides are pinged every `every`. Runs inside the upgrade task and
/// spawns nothing, so both sockets are dropped when it returns.
async fn relay(
    browser: WebSocket,
    upstream: Upstream,
    ended: impl Future<Output = ()>,
    every: Duration,
) {
    let (mut b_tx, mut b_rx) = browser.split();
    let (mut u_tx, mut u_rx) = upstream.split();

    // Each direction owns the sink it writes to, and pings that side.
    let browser_to_upstream = async {
        let mut ping = keepalive(every);
        loop {
            tokio::select! {
                m = b_rx.next() => {
                    let Some(Ok(m)) = m else { return End::Browser };
                    let close = matches!(m, ws::Message::Close(_));
                    if let Some(m) = to_upstream(m)
                        && u_tx.send(m).await.is_err()
                    {
                        return End::UpstreamFailed;
                    }
                    if close {
                        return End::Browser;
                    }
                }
                _ = ping.tick() => {
                    if u_tx.send(tungstenite::Message::Ping(Bytes::new())).await.is_err() {
                        return End::UpstreamFailed;
                    }
                }
            }
        }
    };
    let upstream_to_browser = async {
        let mut ping = keepalive(every);
        loop {
            tokio::select! {
                m = u_rx.next() => {
                    let Some(Ok(m)) = m else { return End::UpstreamFailed };
                    let close = m.is_close();
                    if let Some(m) = to_browser(m)
                        && b_tx.send(m).await.is_err()
                    {
                        return End::Browser;
                    }
                    if close {
                        return End::UpstreamClosed;
                    }
                }
                _ = ping.tick() => {
                    if b_tx.send(ws::Message::Ping(Bytes::new())).await.is_err() {
                        return End::Browser;
                    }
                }
            }
        }
    };
    let end = tokio::select! {
        e = browser_to_upstream => e,
        e = upstream_to_browser => e,
        _ = ended => End::Session,
    };
    let close_browser = match end {
        End::Session => Some((SESSION_ENDED_CODE, SESSION_ENDED)),
        End::UpstreamFailed => Some((UPSTREAM_FAILED_CODE, UPSTREAM_FAILED)),
        End::Browser | End::UpstreamClosed => None,
    };
    if let Some((code, reason)) = close_browser {
        let frame = CloseFrame {
            code,
            reason: reason.into(),
        };
        let _ = tokio::time::timeout(CLOSE_GRACE, b_tx.send(ws::Message::Close(Some(frame)))).await;
    }
    // Close whichever side is still open (a no-op error on the closed one).
    let _ = tokio::time::timeout(CLOSE_GRACE, async {
        let _ = u_tx.close().await;
        let _ = b_tx.close().await;
    })
    .await;
}

/// What a hub-side caller may read from one controller answer: shoes' own cap
/// on `/connections`.
const CONTROLLER_JSON_LIMIT: usize = 32 << 20;

/// The controller, for what the hub itself asks of it (an MCP tool, the
/// cut-off); the browser's requests go through [`controller`].
#[derive(Clone)]
pub struct Controller {
    pub http: HttpClient,
    pub addr: SocketAddr,
    pub secret: String,
}

impl Controller {
    async fn send(
        &self,
        method: Method,
        path: &str,
        body: Body,
    ) -> Result<Response<Incoming>, ApiError> {
        let req = axum::http::Request::builder()
            .method(method)
            .uri(format!("http://{}{path}", self.addr))
            .header(header::ACCEPT, "application/json")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::AUTHORIZATION, bearer(&self.secret)?)
            .body(body)
            .map_err(|e| ApiError::Internal(e.into()))?;
        let sent = self.http.client.request(req);
        let res = match tokio::time::timeout(self.http.response_timeout, sent).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => return Err(ApiError::Upstream(UNREACHABLE.into())),
            Err(_) => return Err(ApiError::GatewayTimeout(TIMED_OUT.into())),
        };
        if !res.status().is_success() {
            return Err(ApiError::Upstream(format!(
                "The controller answered {}",
                res.status()
            )));
        }
        Ok(res)
    }

    /// `GET <path>`, as JSON.
    pub async fn get_json<T: DeserializeOwned>(&self, path: &str) -> Result<T, ApiError> {
        let res = self.send(Method::GET, path, Body::empty()).await?;
        let body = Limited::new(res.into_body(), CONTROLLER_JSON_LIMIT);
        let bytes = tokio::time::timeout(self.http.response_timeout, body.collect())
            .await
            .map_err(|_| ApiError::GatewayTimeout(TIMED_OUT.into()))?
            .map_err(|_| ApiError::Upstream("The controller's answer was too large".into()))?
            .to_bytes();
        serde_json::from_slice(&bytes).map_err(|_| {
            ApiError::Upstream("The controller's answer wasn't what the hub expects".into())
        })
    }

    /// `DELETE <path>`.
    pub async fn delete(&self, path: &str) -> Result<(), ApiError> {
        self.send(Method::DELETE, path, Body::empty())
            .await
            .map(drop)
    }

    /// `PATCH <path>` with JSON.
    pub async fn patch(&self, path: &str, body: &serde_json::Value) -> Result<(), ApiError> {
        self.send(Method::PATCH, path, Body::from(body.to_string()))
            .await
            .map(drop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_stripped_and_the_rest_kept_verbatim() {
        assert_eq!(strip_token(None), "");
        assert_eq!(strip_token(Some("token=x")), "");
        assert_eq!(
            strip_token(Some("a=1&token=x&b=%2F+c&%74oken=y&tok%65n&")),
            "?a=1&b=%2F+c"
        );
        assert_eq!(
            strip_token(Some("tokens=1&level=debug")),
            "?tokens=1&level=debug"
        );
    }

    #[test]
    fn text_frames_cross_without_a_copy() {
        let t = ws::Utf8Bytes::from(String::from("{\"up\":1}"));
        let ptr = t.as_str().as_ptr();
        let up = text_up(t);
        assert_eq!(up.as_str(), "{\"up\":1}");
        assert_eq!(up.as_str().as_ptr(), ptr);
        let down = text_down(up);
        assert_eq!(down.as_str(), "{\"up\":1}");
        assert_eq!(down.as_str().as_ptr(), ptr);
    }

    #[test]
    fn pongs_are_not_relayed() {
        assert!(to_upstream(ws::Message::Pong(Bytes::new())).is_none());
        assert!(to_browser(tungstenite::Message::Pong(Bytes::new())).is_none());
        assert!(to_upstream(ws::Message::Ping(Bytes::new())).is_some());
    }

    #[test]
    fn decode_handles_bad_escapes() {
        assert_eq!(percent_decode("%7"), b"%7");
        assert_eq!(percent_decode("%zz+%41"), b"%zz A");
        assert_eq!(percent_decode("%+f"), b"% f");
    }
}
